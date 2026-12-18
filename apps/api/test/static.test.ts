import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { registerStatic } from "../src/static.js";

let dir: string;
let app: FastifyInstance;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "polvo-static-"));
  writeFileSync(path.join(dir, "index.html"), "<!doctype html>");
  writeFileSync(path.join(dir, "version.json"), '{"build":"abc"}');
  writeFileSync(path.join(dir, "sw.js"), "// worker");
  writeFileSync(path.join(dir, "manifest.webmanifest"), "{}");
  mkdirSync(path.join(dir, "assets"));
  writeFileSync(path.join(dir, "assets", "index-abc.js"), "// bundle");
  app = Fastify();
  await registerStatic(app, dir);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const cacheOf = async (url: string) =>
  (await app.inject({ method: "GET", url })).headers["cache-control"];

describe("the web app's cache headers", () => {
  it("never stores version.json, so an open app always learns which build is out", async () => {
    expect(await cacheOf("/version.json")).toBe("no-store");
  });

  it("always checks the page, the service worker and the manifest", async () => {
    expect(await cacheOf("/index.html")).toBe("no-cache");
    expect(await cacheOf("/chat/abc")).toBe("no-cache");
    expect(await cacheOf("/sw.js")).toBe("no-cache");
    expect(await cacheOf("/manifest.webmanifest")).toBe("no-cache");
  });

  it("keeps hashed assets forever", async () => {
    expect(await cacheOf("/assets/index-abc.js")).toBe("public, max-age=31536000, immutable");
  });
});

describe("the history fallback", () => {
  const get = (url: string) => app.inject({ method: "GET", url });

  it("answers the app shell for a Files route whose file name has an extension", async () => {
    for (const url of [
      "/folders/space/page.html",
      "/folders/space/docs/report.pdf",
      "/folders/00000000-0000-4000-8000-000000000001/src/index.ts",
      "/folders/00000000-0000-4000-8000-000000000001/a/b.c.d?line=3",
    ]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(200);
      expect(res.body, url).toBe("<!doctype html>");
      expect(res.headers["cache-control"], url).toBe("no-cache");
    }
  });

  it("answers the app shell for a chat's change to a file whose name has an extension (#813)", async () => {
    const thread = "00000000-0000-4000-8000-000000000002";
    for (const url of [
      `/folders/chat/${thread}/changes/-/src/lib/date.ts`,
      `/folders/chat/${thread}/changes/00000000-0000-4000-8000-000000000001/docs/notes.v2.md`,
      `/folders/chat/${thread}/changes/-/.github/workflows/ci.yml?pane=p_a00000a`,
    ]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(200);
      expect(res.body, url).toBe("<!doctype html>");
      expect(res.headers["cache-control"], url).toBe("no-cache");
    }
  });

  it("keeps a missing asset or file a 404, outside the Files routes", async () => {
    for (const url of ["/assets/missing-123.js", "/missing.png", "/folders.html", "/foldersx/a.js"]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(404);
      expect(res.json(), url).toMatchObject({ error: { code: "not_found" } });
    }
  });

  it("keeps API routes a 404, dotted or not", async () => {
    for (const url of ["/api/nope", "/api/folders/space/page.html", "/health"]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(404);
    }
  });

  it("answers the app shell for a page route without an extension", async () => {
    expect((await get("/folders/space")).body).toBe("<!doctype html>");
  });
});
