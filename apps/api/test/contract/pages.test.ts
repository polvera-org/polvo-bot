// Contract: Pages. The composed server (fake harness, throwaway Postgres, random ports), called
// with the paths, methods and bodies `apps/web/src/api/pages.ts` sends; every response parsed with
// the shared schema the web client expects. One test per client function, in the order an owner
// goes through them. The page is made through the real `page_deploy` tool path (a scripted run).
import {
  approvalSchema,
  pageGetResponseSchema,
  pageListResponseSchema,
  pagePreviewResponseSchema,
  pagePublishResponseSchema,
  pageUnpublishResponseSchema,
} from "@polvo/shared";
import { addMember } from "@polvo/db";
import { createTestUser, deleteRows } from "@polvo/db/testing";
import { fakeScripts } from "@polvo/kernel/testing";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  Client,
  ORIGIN,
  SKIP_MESSAGE,
  dbReachable,
  finished,
  removeDir,
  send,
  setupOwner,
  startStack,
  tempDir,
  threadOf,
  throwawayDb,
  until,
} from "../e2e/support/stack.js";
import type { Res, Stack } from "../e2e/support/stack.js";

const SITE_BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../packages/site-kit/bin/polvo-site.mjs");

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const site = (word: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${word}</title></head><body><h1>${word} page body</h1></body></html>`;

const approvalList = z.object({ items: z.array(approvalSchema) });
const errorBody = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

describe.skipIf(!reachable)("contract: pages", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;
  let c: Client;
  let pixelId: string;
  let thread: string;
  let ownerId: string;
  let spaceId: string;

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    stack = await startStack({ dbUrl: db.url, dataDir });
    c = new Client(stack.urls.api);
    const s = await setupOwner(c, "core/pixel");
    pixelId = s.agentId!;
    ownerId = s.userId;
    spaceId = s.spaceId;
    thread = await threadOf(c, pixelId);
  });
  afterAll(async () => {
    await stack?.stop();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  /** What the owner's agent does: build the site, then `page_deploy` it. */
  const agentDeploys = async (word: string) => {
    stack.fake.script([
      { writeFile: { path: ".polvo/out/site/index.html", content: site(word) } },
      { callTool: { name: "page_deploy", input: { name: "hello", title: "Hello" } } },
      ...fakeScripts.reply("Deployed."),
    ]);
    const { runId } = await send(c, thread, `Build the ${word} page`);
    expect((await finished(c, runId)).status).toBe("succeeded");
    return runId;
  };

  // The web client's functions, as plain calls.
  const listPages = async () => {
    const r = await c.get("/api/pages");
    expect(r.status, r.text).toBe(200);
    return pageListResponseSchema.parse(r.json).pages;
  };
  const getPage = async (name: string) => {
    const r = await c.get(`/api/pages/${name}`);
    expect(r.status, r.text).toBe(200);
    return pageGetResponseSchema.parse(r.json);
  };
  const requestPublish = (name: string, version?: number) =>
    c.post(`/api/pages/${name}/publish`, version === undefined ? {} : { version });
  const completePublish = (name: string, approvalId: string, version?: number) =>
    c.post(`/api/pages/${name}/publish`, version === undefined ? { approvalId } : { approvalId, version });
  const listApprovals = async (status: string) => {
    const r = await c.get(`/api/approvals?status=${status}`);
    expect(r.status, r.text).toBe(200);
    return approvalList.parse(r.json).items;
  };
  const decide = (id: string, decision: "approve" | "deny") => c.post(`/api/approvals/${id}/decision`, { decision });

  /** The hand-off's answer for a page it will not open: an HTML 404 that says so, never cached, no redirect. */
  const notPublished = (r: Res, what: string) => {
    expect(r.status, what).toBe(404);
    expect(r.headers.get("content-type"), what).toMatch(/^text\/html/);
    expect(r.headers.get("cache-control"), what).toBe("private, no-store");
    expect(r.headers.get("location"), what).toBeNull();
    expect(r.text, what).toContain("This page is not published.");
  };

  /** `answerPublish` as the web does it: decide, then finish; a refusal because the host got there first is fine. */
  const publish = async (name: string, version: number) => {
    const asked = await requestPublish(name, version);
    expect(asked.status, asked.text).toBe(202);
    const body = pagePublishResponseSchema.parse(asked.json);
    if (body.status !== "needs_approval") throw new Error("expected an approval");
    expect((await decide(body.approvalId, "approve")).status).toBe(200);
    const done = await completePublish(name, body.approvalId, version);
    expect([200, 403, 409], done.text).toContain(done.status);
    // The host finishes an approved publish by itself, so the route can lose the race: wait for live.
    await until(async () => (await getPage(name)).page.liveVersion === version, `${name} v${version} live`);
    return body.approvalId;
  };

  it("requires a session", async () => {
    const anon = new Client(stack.urls.api);
    const r = await anon.get("/api/pages");
    expect(r.status).toBe(401);
    expect(errorBody.safeParse(r.json).success).toBe(true);
  });

  it("listPages: empty, then a page the agent made, with who made it", async () => {
    expect(await listPages()).toEqual([]);
    await agentDeploys("First");
    const pages = await listPages();
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ name: "hello", title: "Hello", status: "draft", liveUrl: null, liveVersion: null, latestVersion: 1, target: "local" });
    expect(pages[0]!.madeBy).toEqual({ agentId: pixelId, threadId: thread });
  });

  it("getPage: versions newest first, each with its maker; a missing page is 404 in the error shape", async () => {
    const { page, deployments } = await getPage("hello");
    expect(page.name).toBe("hello");
    expect(deployments).toHaveLength(1);
    expect(deployments[0]).toMatchObject({ version: 1, live: false, publishedAt: null });
    expect(deployments[0]!.madeBy).toEqual({ agentId: pixelId, threadId: thread });
    expect(deployments[0]).not.toHaveProperty("runId");
    const gone = await c.get("/api/pages/nope-page");
    expect(gone.status).toBe(404);
    expect(errorBody.parse(gone.json).error.code).toBe("not_found");
  });

  it("issuePreview: a link on the pages listener that opens without a session", async () => {
    const r = await c.post("/api/pages/hello/deployments/1/preview");
    expect(r.status, r.text).toBe(200);
    const p = pagePreviewResponseSchema.parse(r.json);
    expect(p.previewUrl).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${stack.pagesPort}/_p/`));
    const res = await fetch(p.previewUrl);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("First page body");
    // The version now says when its link ends.
    expect((await getPage("hello")).deployments[0]!.previewExpiresAt).not.toBeNull();
    // A new link replaces the old one.
    const again = pagePreviewResponseSchema.parse((await c.post("/api/pages/hello/deployments/1/preview")).json);
    expect(again.previewUrl).not.toBe(p.previewUrl);
    expect((await fetch(p.previewUrl)).status).toBe(410);
    expect((await fetch(again.previewUrl)).status).toBe(200);
    const none = await c.post("/api/pages/hello/deployments/9/preview");
    expect(none.status).toBe(404);
  });

  it("requestPublish -> approval -> decide -> completePublish: waiting for OK, then live; links need the session", async () => {
    const asked = await requestPublish("hello", 1);
    expect(asked.status).toBe(202);
    const body = pagePublishResponseSchema.parse(asked.json);
    expect(body.status).toBe("needs_approval");
    if (body.status !== "needs_approval") return;

    // Waiting: the approval is listed as a page_publish with the lines the screen reads.
    const pending = (await listApprovals("pending")).filter((a) => a.kind === "page_publish");
    expect(pending.map((a) => a.id)).toContain(body.approvalId);
    const mine = pending.find((a) => a.id === body.approvalId)!;
    expect(mine.details.find((d) => d.label === "Page")?.value).toBe("Hello (hello)");
    expect(mine.details.find((d) => d.label === "Version")?.value).toMatch(/^1/);
    // The address the owner is asked to approve is the real one (the redactor must not mask it).
    expect(mine.details.find((d) => d.label === "Address")?.value).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${stack.pagesPort}/`));
    expect(mine.summary).not.toContain("[redacted]");
    expect((await getPage("hello")).page.status).toBe("draft");

    // Asking again while one is open is the owner's second tap: it must not break anything.
    expect((await decide(body.approvalId, "approve")).status).toBe(200);
    expect((await decide(body.approvalId, "approve")).status).toBe(409);
    const done = await completePublish("hello", body.approvalId, 1);
    expect([200, 403, 409], done.text).toContain(done.status);

    const live = await until(async () => {
      const g = await getPage("hello");
      return g.page.status === "live" ? g : null;
    }, "the page to be live");
    expect(live.page).toMatchObject({ liveVersion: 1, latestVersion: 1 });
    expect(live.deployments[0]).toMatchObject({ live: true });
    expect(live.deployments[0]!.publishedAt).not.toBeNull();
    const url = live.page.liveUrl!;
    expect(url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${stack.pagesPort}/`));

    // The pages listener: no session hands off to the app (another origin here); with it a
    // redirect to a signed address, then the page.
    const handOff = await fetch(url, { redirect: "manual" });
    expect(handOff.status).toBe(302);
    expect(handOff.headers.get("location")).toBe(`${ORIGIN}/api/pages/open${new URL(url).pathname}`);
    const entry = await fetch(url, { redirect: "manual", headers: { cookie: c.cookie } });
    expect(entry.status).toBe(302);
    const signed = new URL(entry.headers.get("location")!, url);
    expect(signed.pathname).toContain("/_v/");
    const html = await fetch(signed, { redirect: "manual" });
    expect(html.status).toBe(200);
    expect(await html.text()).toContain("First page body");
  });

  it("open (the sign-in hand-off): signed in, the app sends the browser back to the listener with a token it accepts", async () => {
    const live = (await getPage("hello")).page.liveUrl!;
    const pagesOrigin = new URL(live).origin;
    const slug = new URL(live).pathname.split("/")[1]!;
    const open = (path: string, client: Client = c) => client.get(`/api/pages/open/${path}`);

    // Signed in: 302 to the pages listener's /_v/ address, path and query kept, never cached.
    const r = await open(`${slug}/hello/?tab=2`);
    expect(r.status, r.text).toBe(302);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    const to = new URL(r.headers.get("location")!);
    expect(to.origin).toBe(pagesOrigin);
    expect(`${to.pathname}${to.search}`).toMatch(new RegExp(`^/_v/[0-9]+\\.[A-Za-z0-9_-]{43}/${slug}/hello/\\?tab=2$`));
    const html = await fetch(to, { redirect: "manual" });
    expect(html.status).toBe(200);
    expect(await html.text()).toContain("First page body");

    // A deeper path (no trailing slash on the page) keeps its rest.
    const deep = await open(`${slug}/hello/about/team.html?x=a%20b`);
    expect(deep.status).toBe(302);
    expect(new URL(deep.headers.get("location")!).pathname).toMatch(new RegExp(`/${slug}/hello/about/team\\.html$`));
    expect(new URL(deep.headers.get("location")!).search).toBe("?x=a%20b");
    const bare = await open(`${slug}/hello`);
    expect(new URL(bare.headers.get("location")!).pathname).toMatch(new RegExp(`/${slug}/hello/$`));

    // The redirect only ever goes to the pages address, whatever the path or Host says.
    for (const path of [`${slug}/hello/https:/evil.example/`, `${slug}/hello/@evil.example`]) {
      const x = await open(path);
      expect(x.status, path).toBe(302);
      expect(new URL(x.headers.get("location")!).origin, path).toBe(pagesOrigin);
    }
    const hosted = await c.call("GET", `/api/pages/open/${slug}/hello/`, undefined, { "x-forwarded-host": "evil.example" });
    expect(new URL(hosted.headers.get("location")!).origin).toBe(pagesOrigin);

    // Unknown space, unknown page, or an unusable path: the listener's HTML "not published" page
    // (a browser tab lands here), never cached, no redirect.
    for (const path of [`nope-space/hello/`, `${slug}/nope-page/`, `${slug}/`, `${slug}/hello//evil.example/`, `${slug}/hello/.git/config`]) {
      notPublished(await open(path), path);
    }

    // Signed in but not a member of the page's space: the same 404, no token. Back as a member:
    // the 302 to the listener's /_v/ address.
    expect(await deleteRows(null, "space_members", { space_id: spaceId, user_id: ownerId })).toBe(1);
    try {
      notPublished(await open(`${slug}/hello/`), "not a member");
    } finally {
      await addMember({ spaceId, userId: ownerId, role: "owner" });
    }
    const member = await open(`${slug}/hello/`);
    expect(member.status, member.text).toBe(302);
    const back = new URL(member.headers.get("location")!);
    expect(back.origin).toBe(pagesOrigin);
    expect(back.pathname).toMatch(new RegExp(`^/_v/[0-9]+\\.[A-Za-z0-9_-]{43}/${slug}/hello/$`));

    // Signed in as someone who is not a member of the page's space: the same 404 as a missing page.
    const other = new Client(stack.urls.api);
    const otherId = await createTestUser({ name: "Not a member", email: "stranger@test.invalid" });
    const authCtx = await stack.composed.auth.$context;
    await authCtx.internalAdapter.linkAccount({
      userId: otherId,
      providerId: "credential",
      accountId: otherId,
      password: await authCtx.password.hash("correct horse battery"),
    });
    const signed = await other.post("/api/auth/sign-in", { email: "stranger@test.invalid", password: "correct horse battery" });
    expect(signed.status, signed.text).toBe(200);
    const foreign = await open(`${slug}/hello/`, other);
    notPublished(foreign, "another user's session");
    expect(foreign.text).toBe((await open(`${slug}/nope-page/`, other)).text);
    // The listener itself, given that session's cookie (as on the app's own host): 404, not the page.
    const direct = await fetch(live, { redirect: "manual", headers: { cookie: other.cookie } });
    expect(direct.status).toBe(404);
    expect((await fetch(live, { redirect: "manual", headers: { cookie: c.cookie } })).status).toBe(302);

    // Signed out: to the web app's door (sign-in), not a 401 body.
    const anon = await open(`${slug}/hello/`, new Client(stack.urls.api));
    expect(anon.status).toBe(302);
    expect(anon.headers.get("location")).toBe("/");
    expect(anon.headers.get("cache-control")).toBe("private, no-store");
  });

  it("publishing the version that is already live is refused in words", async () => {
    const r = await requestPublish("hello", 1);
    expect(r.status).toBe(409);
    expect(errorBody.parse(r.json).error.message).toMatch(/already live/);
  });

  it("a second version, publish it, then roll back to the first", async () => {
    await agentDeploys("Second");
    const g = await getPage("hello");
    expect(g.deployments.map((d) => d.version)).toEqual([2, 1]);
    expect(g.deployments[0]!.madeBy?.agentId).toBe(pixelId);
    expect(g.page).toMatchObject({ liveVersion: 1, latestVersion: 2 });

    await publish("hello", 2);
    const two = await getPage("hello");
    expect(two.page.liveVersion).toBe(2);
    const entry = await fetch(two.page.liveUrl!, { redirect: "manual", headers: { cookie: c.cookie } });
    const body = await fetch(new URL(entry.headers.get("location")!, two.page.liveUrl!));
    expect(await body.text()).toContain("Second page body");

    // Roll back = publish an older version; the approval says "Restore".
    const asked = pagePublishResponseSchema.parse((await requestPublish("hello", 1)).json);
    if (asked.status !== "needs_approval") throw new Error("expected an approval");
    const approval = (await listApprovals("pending")).find((a) => a.id === asked.approvalId)!;
    expect(approval.action).toBe("Restore page version");
    expect((await decide(asked.approvalId, "approve")).status).toBe(200);
    const done = await completePublish("hello", asked.approvalId, 1);
    expect([200, 403, 409]).toContain(done.status);
    const back = await until(async () => {
      const x = await getPage("hello");
      return x.page.liveVersion === 1 ? x : null;
    }, "the rollback");
    expect(back.deployments.find((d) => d.version === 2)!.live).toBe(false);
    expect(back.deployments.map((d) => d.version)).toEqual([2, 1]);
  });

  it("a declined publish: nothing goes live, and the decision is listed as denied", async () => {
    const asked = pagePublishResponseSchema.parse((await requestPublish("hello", 2)).json);
    if (asked.status !== "needs_approval") throw new Error("expected an approval");
    expect((await decide(asked.approvalId, "deny")).status).toBe(200);
    const denied = (await listApprovals("denied")).filter((a) => a.kind === "page_publish");
    expect(denied.map((a) => a.id)).toContain(asked.approvalId);
    expect(denied.find((a) => a.id === asked.approvalId)!.decidedAt).not.toBeNull();
    expect((await getPage("hello")).page.liveVersion).toBe(1);
    // Completing a declined approval does not publish.
    const late = await completePublish("hello", asked.approvalId, 2);
    expect(late.status).toBeGreaterThanOrEqual(400);
    expect((await getPage("hello")).page.liveVersion).toBe(1);
  });

  it("an agent's own publish request shows up the same way: a page_publish approval the page screen can answer", async () => {
    stack.fake.script([
      { callTool: { name: "page_publish", input: { name: "hello", version: 2 } } },
      ...fakeScripts.reply("Asked."),
    ]);
    const { runId } = await send(c, thread, "Publish version 2");
    const mine = await until(
      async () => (await listApprovals("pending")).find((a) => a.kind === "page_publish" && a.runId === runId),
      "the agent's publish approval",
    );
    expect(mine.details.find((d) => d.label === "Page")?.value).toBe("Hello (hello)");
    expect(mine.details.find((d) => d.label === "Version")?.value).toMatch(/^2/);
    expect((await decide(mine.id, "deny")).status).toBe(200);
    expect((await finished(c, runId)).status).toBe("succeeded");
    expect((await getPage("hello")).page.liveVersion).toBe(1);
  });

  it("an agent's request approved on the page screen (answerPublish): live, whichever side finishes it", async () => {
    stack.fake.script([
      { callTool: { name: "page_publish", input: { name: "hello", version: 2 } } },
      ...fakeScripts.reply("Asked."),
    ]);
    const { runId } = await send(c, thread, "Publish version 2 please");
    const mine = await until(
      async () => (await listApprovals("pending")).find((a) => a.kind === "page_publish" && a.runId === runId),
      "the agent's publish approval",
    );
    expect((await decide(mine.id, "approve")).status).toBe(200);
    const done = await completePublish("hello", mine.id, 2);
    expect([200, 403, 409], done.text).toContain(done.status);
    await until(async () => (await getPage("hello")).page.liveVersion === 2, "version 2 live");
    expect((await finished(c, runId)).status).toBe("succeeded");
  });

  it("unpublishPage: the address stops working, every version stays", async () => {
    const before = (await getPage("hello")).page.liveUrl!;
    const r = await c.post("/api/pages/hello/unpublish");
    expect(r.status, r.text).toBe(200);
    const { page } = pageUnpublishResponseSchema.parse(r.json);
    expect(page).toMatchObject({ status: "unpublished", liveUrl: null, liveVersion: null });
    const g = await getPage("hello");
    expect(g.deployments).toHaveLength(2);
    expect(g.deployments.every((d) => !d.live)).toBe(true);
    const entry = await fetch(before, { redirect: "manual", headers: { cookie: c.cookie } });
    expect(entry.status).toBe(404);
    // The app's hand-off says the same.
    notPublished(await c.get(`/api/pages/open${new URL(before).pathname}`), "unpublished");
    // And it can go live again.
    await publish("hello", 2);
    expect((await getPage("hello")).page.liveVersion).toBe(2);
  });

  it("what an agent builds with polvo-site (new, build, package) is accepted by the upload route and opens", async () => {
    const dir = tempDir("polvo-contract-site-");
    try {
      const run = (...args: string[]) => execFileSync(process.execPath, [SITE_BIN, ...args], { cwd: dir, stdio: "pipe", encoding: "utf8" });
      run("new", "--name", "kit-site", "--title", "Kit Site");
      run("build");
      const packed = JSON.parse(run("package").trim().split("\n").pop()!) as { file: string; files: number };
      const res = await fetch(new URL("/api/pages/kit-site/deployments?title=Kit%20Site", c.base), {
        method: "POST",
        headers: { origin: ORIGIN, cookie: c.cookie, "x-space-id": c.space!, "content-type": "application/gzip" },
        body: readFileSync(packed.file),
      });
      expect(res.status, await res.clone().text()).toBe(201);
      const got = await getPage("kit-site");
      expect(got.deployments[0]).toMatchObject({ version: 1, fileCount: packed.files });
      const preview = pagePreviewResponseSchema.parse((await c.post("/api/pages/kit-site/deployments/1/preview")).json);
      const html = await fetch(preview.previewUrl);
      expect(html.status).toBe(200);
      expect(await html.text()).toContain("Kit Site");
      expect((await c.call("DELETE", "/api/pages/kit-site")).status).toBe(204);
    } finally {
      removeDir(dir);
    }
  });

  it("deletePage: 204, then gone from the list and the detail", async () => {
    const before = (await getPage("hello")).page.liveUrl!;
    const r = await c.call("DELETE", "/api/pages/hello");
    expect(r.status).toBe(204);
    expect(await listPages()).toEqual([]);
    expect((await c.get("/api/pages/hello")).status).toBe(404);
    expect((await fetch(before, { redirect: "manual", headers: { cookie: c.cookie } })).status).toBe(404);
    expect((await c.call("DELETE", "/api/pages/hello")).status).toBe(404);
  });
});
