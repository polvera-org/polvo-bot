// The static folders seam (#621), over a real socket: a plugin provides a fixture folder through
// the kernel's `staticFolderKey`, and `/api/static/<id>/…` serves it. Raw paths go out as written
// (`http.request` with a `path`, which resolves no `..` and decodes nothing), so the traversal
// cases reach the server the way an attacker would send them.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { definePlugin, staticFolderKey } from "@polvo/kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PUBLIC_URL, SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const SECRET = "outside-the-folder-secret";
const HOST = new URL(PUBLIC_URL).host;

/** `<base>/site` is served; `<base>/secret.txt` and `<base>/outside/` sit beside it. */
function fixture(): { base: string; site: string } {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-static-")));
  const site = path.join(base, "site");
  const put = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
    writeFileSync(path.join(base, rel), text);
  };
  put("secret.txt", SECRET);
  put("outside/secret.txt", SECRET);
  put("outside/index.html", SECRET);
  put("site/index.html", "<!doctype html><title>Home</title>");
  put("site/css/site.css", "body{color:red}");
  put("site/js/app.js", "console.log(1)");
  put("site/img/logo.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>");
  put("site/docs/index.html", "<!doctype html><title>Docs</title>");
  put("site/data.weird", "bytes");
  put("site/.env", SECRET);
  mkdirSync(path.join(site, "empty"));
  symlinkSync(path.join(base, "secret.txt"), path.join(site, "out-link.txt"));
  symlinkSync("../secret.txt", path.join(site, "rel-link.txt"));
  symlinkSync(path.join(base, "outside"), path.join(site, "out-dir"));
  symlinkSync(path.join(site, "css", "site.css"), path.join(site, "in-link.css"));
  return { base, site };
}

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

describe.skipIf(!reachable)("static folders over HTTP", () => {
  let w: World;
  let base: string;
  let port: number;
  let cookie: string;

  function send(method: string, rawPath: string, o: { cookie?: string | null } = {}): Promise<Answer> {
    const c = o.cookie === undefined ? cookie : o.cookie;
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          method,
          path: rawPath,
          agent: false,
          headers: { host: HOST, origin: new URL(PUBLIC_URL).origin, ...(c ? { cookie: c } : {}) },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (d: Buffer) => chunks.push(d));
          res.on("end", () =>
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }),
          );
        },
      );
      req.on("error", reject);
      req.end();
    });
  }

  beforeAll(async () => {
    const f = fixture();
    base = f.base;
    const publisher = definePlugin({
      manifest: {
        id: "static-publisher",
        name: "Static publisher",
        version: "1.0.0",
        apiVersion: 1,
        summary: "Serves a fixture folder.",
        description: "Provides a static folder through the kernel point.",
        provides: [],
        defaultEnabled: true,
      },
      load(host) {
        host.services.provide(staticFolderKey("site"), { root: f.site });
        host.services.provide(staticFolderKey("relative"), { root: "site" });
        host.services.provide(staticFolderKey("gone"), { root: path.join(f.base, "no-such-folder") });
      },
    });
    w = await startWorld({ plugins: [publisher] });
    ({ cookie } = await w.setup());
    await w.app.listen({ host: "127.0.0.1", port: 0 });
    port = (w.app.server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await w?.close();
    if (base) rmSync(base, { recursive: true, force: true });
  });

  it("serves the folder's index.html as HTML that runs no script and loads nothing from elsewhere", async () => {
    const r = await send("GET", "/api/static/site/");
    expect(r.status).toBe(200);
    expect(r.body).toBe("<!doctype html><title>Home</title>");
    expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["content-security-policy"]).toContain("script-src 'none'");
    expect(r.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(r.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(r.headers["cache-control"]).toBe("no-cache");
  });

  it("serves nested files with their type, and octet-stream for a type it does not know", async () => {
    const cases: [string, string, string][] = [
      ["/api/static/site/css/site.css", "text/css; charset=utf-8", "body{color:red}"],
      ["/api/static/site/js/app.js", "text/javascript; charset=utf-8", "console.log(1)"],
      ["/api/static/site/img/logo.svg", "image/svg+xml", "<svg xmlns='http://www.w3.org/2000/svg'/>"],
      ["/api/static/site/index.html?v=2", "text/html; charset=utf-8", "<!doctype html><title>Home</title>"],
      ["/api/static/site/data.weird", "application/octet-stream", "bytes"],
      ["/api/static/site/docs/", "text/html; charset=utf-8", "<!doctype html><title>Docs</title>"],
      ["/api/static/site/in-link.css", "text/css; charset=utf-8", "body{color:red}"],
    ];
    for (const [url, type, body] of cases) {
      const r = await send("GET", url);
      expect({ url, status: r.status, type: r.headers["content-type"], body: r.body }).toEqual({ url, status: 200, type, body });
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(r.headers["content-length"]).toBe(String(Buffer.byteLength(body)));
    }
  });

  it("sends a folder without its slash to the slash, so relative links resolve", async () => {
    const r = await send("GET", "/api/static/site/docs?x=1");
    expect(r.status).toBe(308);
    expect(r.headers.location).toBe("/api/static/site/docs/");
  });

  it("answers HEAD with the headers and no body", async () => {
    const r = await send("HEAD", "/api/static/site/css/site.css");
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("text/css; charset=utf-8");
    expect(r.headers["content-length"]).toBe(String(Buffer.byteLength("body{color:red}")));
    expect(r.body).toBe("");
  });

  it("answers 405 with Allow to any other method", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const r = await send(method, "/api/static/site/index.html");
      expect({ method, status: r.status }).toEqual({ method, status: 405 });
      expect(r.headers.allow).toBe("GET, HEAD");
      expect(JSON.parse(r.body)).toMatchObject({ error: { code: "method_not_allowed" } });
    }
  });

  it("answers a plain 404 for a missing file, a folder with no index.html, and a folder nobody provides", async () => {
    for (const url of [
      "/api/static/site/nope.html",
      "/api/static/site/empty/",
      "/api/static/site/css/site.css/x",
      "/api/static/other/",
      "/api/static/gone/",
      "/api/static/relative/index.html",
      "/api/static/BAD/index.html",
    ]) {
      const r = await send("GET", url);
      expect({ url, status: r.status }).toEqual({ url, status: 404 });
      expect(JSON.parse(r.body)).toEqual({ error: { code: "not_found", message: "Not found." } });
    }
  });

  it("never serves a byte from outside the folder over HTTP: dot segments, encoded, double-encoded, null bytes, backslashes, symlinks", async () => {
    for (const url of [
      "/api/static/site/../secret.txt",
      "/api/static/site/css/../../secret.txt",
      "/api/static/site/%2e%2e/secret.txt",
      "/api/static/site/%2E%2E/secret.txt",
      "/api/static/site/%2e%2e%2fsecret.txt",
      "/api/static/site/css/..%2f..%2fsecret.txt",
      "/api/static/site/%252e%252e/secret.txt",
      "/api/static/site/..%5csecret.txt",
      "/api/static/site/%5c..%5csecret.txt",
      "/api/static/site/index.html%00.css",
      "/api/static/site/%00",
      "/api/static/site/%",
      "/api/static/site/./index.html",
      "/api/static/site//index.html",
      "/api/static/site/.env",
      "/api/static/site/%2eenv",
      "/api/static/site/out-link.txt",
      "/api/static/site/rel-link.txt",
      "/api/static/site/out-dir/secret.txt",
      "/api/static/site/out-dir/",
      `/api/static/site/${encodeURIComponent(path.join(base, "secret.txt"))}`,
    ]) {
      const r = await send("GET", url);
      // 400: the guard's normal-form check refused it first; 404: the folder's own checks did.
      expect({ url, refused: [400, 404].includes(r.status) }).toEqual({ url, refused: true });
      expect(r.body).not.toContain(SECRET);
    }
  });

  it("serves nothing without a session", async () => {
    const r = await send("GET", "/api/static/site/index.html", { cookie: null });
    expect(r.status).toBe(401);
    expect(r.body).not.toContain("Home");
  });
});
