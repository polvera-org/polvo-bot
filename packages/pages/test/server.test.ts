import { randomBytes } from "node:crypto";
import { request } from "node:http";

import { testSpace } from "@polvo/kernel/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { APP_OPEN_PATH, createPagesServer, liveTokenPath, SECURITY_HEADERS, type DeployResult, type PagesServer } from "../src/index.js";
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
/** A signed-in user who is not a member of `space`. */
const stranger = { headers: { cookie: "session=stranger" } };
/** `session=ok` is a member of every space; `session=stranger` has a session and no spaces. */
const verifySession = (req: { headers: { cookie?: string } }, spaceId?: string) =>
  Promise.resolve(req.headers.cookie === "session=ok" || (req.headers.cookie === "session=stranger" && spaceId === undefined));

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
  server = createPagesServer({ service: pages.service, verifySession, appUrl: "http://127.0.0.1:4410" });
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

  it("refuses a signed-in user who is not a member of the page's space, as if the page were missing", async () => {
    const foreign = await get(`/${space.slug}/site/`, stranger);
    const missing = await get(`/${space.slug}/no-such-page/`, stranger);
    expect(foreign.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await foreign.text()).toBe(await missing.text());
    // Without any session, a missing page is the sign-in page too: nothing says which names exist.
    expect((await get(`/${space.slug}/no-such-page/`)).status).toBe(401);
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

describe.skipIf(!LOOPBACK)("sign-in hand-off when the pages host is not the app's", () => {
  const secret = randomBytes(32);
  let other: PagesServer;
  let otherBase: string;
  const at = (path: string, init: RequestInit = {}) => fetch(`${otherBase}${path}`, { redirect: "manual", ...init });

  beforeAll(async () => {
    if (!LOOPBACK) return;
    other = createPagesServer({
      service: pages.service,
      secret,
      verifySession,
      appUrl: "https://app.example/",
      pagesUrl: "https://pages.app.example",
    });
    otherBase = `http://127.0.0.1:${await other.listen(0)}`;
  });
  afterAll(async () => {
    await other?.close();
  });

  it("sends a browser without a session to the app's open route, path and query kept", async () => {
    const r = await at(`/${space.slug}/site/about/?tab=2&x=a%20b`);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(`https://app.example${APP_OPEN_PATH}/${space.slug}/site/about/?tab=2&x=a%20b`);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    const root = await at(`/${space.slug}/site`);
    expect(root.headers.get("location")).toBe(`https://app.example${APP_OPEN_PATH}/${space.slug}/site/`);
  });

  it("still lets a session through first: no bounce when the cookie arrives", async () => {
    const r = await at(`/${space.slug}/site/`, signedIn);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toMatch(new RegExp(`^/_v/[0-9]+\\.[A-Za-z0-9_-]{43}/${space.slug}/site/$`));
  });

  it("accepts the token the app mints with the same key (the round trip)", async () => {
    const found = (await pages.service.resolveLive(space.slug, "site"))!;
    const path = liveTokenPath(secret, { spaceId: found.space.id, pageId: found.pageId, slug: space.slug, name: "site", rest: [""], search: "?tab=2" });
    expect(path).toMatch(new RegExp(`^/_v/[0-9]+\\.[A-Za-z0-9_-]{43}/${space.slug}/site/\\?tab=2$`));
    const page = await at(path);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Hello v1");
    // A token made with another key is sent back to the entry.
    const foreign = liveTokenPath(randomBytes(32), { spaceId: found.space.id, pageId: found.pageId, slug: space.slug, name: "site", rest: [""], search: "" });
    expect((await at(foreign)).headers.get("location")).toBe(`/${space.slug}/site/`);
  });

  it("keeps the sign-in page on the app's own host (same origin) and without a pages address", async () => {
    const same = createPagesServer({ service: pages.service, verifySession: () => Promise.resolve(false), appUrl: "http://127.0.0.1:4410", pagesUrl: "http://127.0.0.1:4410" });
    const sameBase = `http://127.0.0.1:${await same.listen(0)}`;
    try {
      const r = await fetch(`${sameBase}/${space.slug}/site/`, { redirect: "manual" });
      expect(r.status).toBe(401);
      expect(await r.text()).toContain("Sign in");
    } finally {
      await same.close();
    }
    // The main listener of this file has an appUrl but no pagesUrl: the message, as before.
    expect((await get(`/${space.slug}/site/`)).status).toBe(401);
  });

  it("a page deleted and made again within the cache's few seconds: the fresh token still opens it (no redirect loop)", async () => {
    // Read once under a token, so the short cache holds the page as it is now.
    const before = (await pages.service.resolveLive(space.slug, "site"))!;
    const old = liveTokenPath(secret, { spaceId: before.space.id, pageId: before.pageId, slug: space.slug, name: "site", rest: [""], search: "" });
    expect((await at(old)).status).toBe(200);
    // Same name, new page id, inside the 5 s cache.
    await pages.service.remove(space, "site");
    await deploy("v3");
    await publish(1);
    const after = (await pages.service.resolveLive(space.slug, "site"))!;
    expect(after.pageId).not.toBe(before.pageId);
    const fresh = liveTokenPath(secret, { spaceId: after.space.id, pageId: after.pageId, slug: space.slug, name: "site", rest: [""], search: "" });
    const page = await at(fresh);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Hello v3");
    // The old page's token is now the stale one: back to the entry.
    expect((await at(old)).headers.get("location")).toBe(`/${space.slug}/site/`);
  });
});
