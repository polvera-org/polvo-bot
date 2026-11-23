import { request } from "node:http";

import { testSpace } from "@polvo/kernel/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPagesServer, SECURITY_HEADERS, type DeployResult, type PagesServer } from "../src/index.js";
import { createTestPages, type TestPages } from "../src/testing.js";
import { loopbackReachable } from "../../../vitest.shared.js";
import { checkoutWithSite, removeDir, siteFiles } from "./helpers.js";

const LOOPBACK = await loopbackReachable();
const space = testSpace();
let pages: TestPages;
let server: PagesServer;
let base: string;
let v1: DeployResult;
let v2: DeployResult;
const checkouts: string[] = [];

const get = (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, { redirect: "manual", ...init });
function rawStatus(path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: new URL(base).port, path, method: "GET" }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}
const signedIn = { headers: { cookie: "session=ok" } };

async function deploy(marker: string) {
  const dir = await checkoutWithSite(siteFiles(marker));
  checkouts.push(dir);
  return pages.service.deploy(space, { name: "site", source: { kind: "directory", base: dir, dir: ".polvo/out/site" } });
}

async function publish(version: number) {
  const asked = await pages.service.describePublish(space, { name: "site", version });
  if ("blocked" in asked) throw new Error(asked.blocked);
  await pages.service.publish(space, asked.binding);
}

/** Follows the live entry redirect and returns the `/_v/...` prefix. */
async function enter(): Promise<string> {
  const r = await get(`/${space.slug}/site/`, signedIn);
  expect(r.status).toBe(302);
  const loc = r.headers.get("location")!;
  expect(loc).toMatch(new RegExp(`^/_v/[0-9]+\\.[A-Za-z0-9_-]{43}/${space.slug}/site/$`));
  return loc;
}

beforeAll(async () => {
  if (!LOOPBACK) return;
  pages = await createTestPages({ spaces: [space] });
  server = createPagesServer({ service: pages.service, verifySession: (req) => Promise.resolve(req.headers.cookie === "session=ok"), appUrl: "http://127.0.0.1:4410" });
  const port = await server.listen(0);
  base = `http://127.0.0.1:${port}`;
  v1 = await deploy("v1");
  v2 = await deploy("v2");
  await publish(1);
});
afterAll(async () => {
  await server?.close();
  for (const d of checkouts) await removeDir(d);
  await pages?.cleanup();
});

describe.skipIf(!LOOPBACK)("pages listener", () => {
  it("needs the owner's session at the live entry", async () => {
    const r = await get(`/${space.slug}/site/`);
    expect(r.status).toBe(401);
    expect(r.headers.get("content-security-policy")).toBe(SECURITY_HEADERS["content-security-policy"]);
    expect(await r.text()).toContain("Sign in");
  });

  it("serves the live version under the token prefix with the sandbox headers", async () => {
    const prefix = await enter();
    const page = await get(prefix);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      if (k !== "cache-control") expect(page.headers.get(k)).toBe(v);
    }
    expect(page.headers.get("cache-control")).toMatch(/^private/);
    expect(page.headers.get("access-control-allow-origin")).toBe("*");
    expect(await page.text()).toContain("Hello v1");

    const css = await get(`${prefix}assets/site-abc123.css`);
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(await css.text()).toContain("v1");
    const png = await get(`${prefix}assets/dot.png`);
    expect(png.headers.get("content-type")).toBe("image/png");
    const head = await get(`${prefix}about/`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("switches versions atomically: every response is one whole version", async () => {
    const prefix = await enter();
    const seen: { status: number; body: string }[] = [];
    let flips = 0;
    const flipping = (async () => {
      for (let i = 0; i < 20; i++) {
        await publish(i % 2 === 0 ? 2 : 1);
        flips++;
      }
    })();
    while (flips < 20) {
      const r = await get(prefix);
      seen.push({ status: r.status, body: await r.text() });
    }
    await flipping;
    expect(seen.length).toBeGreaterThan(0);
    const whole = [siteFiles("v1")["index.html"], siteFiles("v2")["index.html"]];
    // On failure, say what was answered: the status and the start of the body.
    const odd = seen.filter((x) => x.status !== 200 || !whole.includes(x.body)).map((x) => ({ status: x.status, body: x.body.slice(0, 300) }));
    expect(odd).toEqual([]);
  });

  it("refuses a forged or foreign token and sends the browser back to the entry", async () => {
    const prefix = await enter();
    const forged = prefix.replace(/\.([A-Za-z0-9_-])/, (_m, c: string) => `.${c === "A" ? "B" : "A"}`);
    const r = await get(forged);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(`/${space.slug}/site/`);
  });

  it("serves previews of a version that is not live, and nothing for a bad token", async () => {
    const token = v2.previewUrl.split("/_p/")[1]!;
    const r = await get(`/_p/${token}`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("Hello v2");
    expect((await get(`/_p/${"0".repeat(80)}/`)).status).toBe(410);
    expect((await get(`/_p/nope/`)).status).toBe(404);
    expect(v1.previewUrl).not.toBe(v2.previewUrl);
  });

  it("handles folders, missing files, traversal and methods", async () => {
    const prefix = await enter();
    const dir = await get(`${prefix}about`);
    expect(dir.status).toBe(301);
    expect(dir.headers.get("location")).toBe(`${prefix}about/`);
    const missing = await get(`${prefix}nope.html`);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain("Not found");
    // Raw request paths: fetch would normalise dot segments before they reach the server.
    for (const evil of [`${prefix}..%2f..%2f..%2fetc%2fpasswd`, `${prefix}%2e%2e/x`, `${prefix}../../x`, `${prefix}.hidden`, `${prefix}a%00b`, `${prefix}a%5cb`]) {
      expect(await rawStatus(evil), evil).toBe(404);
    }
    expect((await get(prefix, { method: "POST" })).status).toBe(405);
    expect((await get(`/unknown-space/site/`, signedIn)).status).toBe(404);
  });

  it("stops serving when the page is unpublished", async () => {
    const prefix = await enter();
    await pages.service.unpublish(space, "site");
    expect((await get(prefix)).status).toBe(404);
    expect((await get(`/${space.slug}/site/`, signedIn)).status).toBe(404);
    await publish(1);
  });
});
