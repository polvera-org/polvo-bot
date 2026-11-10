// Contract: first run, sign-in and sign-out, as the web app's own client (`apps/web/src/api/auth.ts`)
// calls them, against the composed server (real Postgres, fake harness). Every answer is parsed
// with the shared schema the screens rely on.
import { meResult, setupResult, setupStatusSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, removeDir, startStack, tempDir, throwawayDb } from "../e2e/support/stack.js";
import type { Stack } from "../e2e/support/stack.js";
import { loadWebClient } from "./support/web.js";
import type { Browser, WebClient, WebState } from "./support/web.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const OWNER = { name: "Ana", email: "ana@test.invalid", password: "correct horse battery" };

describe.skipIf(!reachable)("contract: first run and sign-in", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;
  let web: WebClient;
  let state: WebState;
  let browser: Browser;
  let restore: () => void;

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    stack = await startStack({ dbUrl: db.url, dataDir });
    ({ web, state, browser, restore } = await loadWebClient(stack.urls.api));
  });
  afterAll(async () => {
    restore?.();
    await stack?.stop();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  it("getMe: nobody is signed in on a fresh install (null, not an error)", async () => {
    expect(await web.getMe()).toBeNull();
  });

  it("getSetupStatus: a fresh install needs setup, lists programs and starters; recheck looks again", async () => {
    const status = setupStatusSchema.parse(await web.getSetupStatus());
    expect(status.needed).toBe(true);
    // Loopback in development: no setup code.
    expect(status.tokenRequired).toBe(false);
    expect(status.harnesses).toEqual([expect.objectContaining({ id: "claude", installed: true, ready: true })]);
    expect(status.starters.length).toBeGreaterThan(0);
    for (const s of status.starters) expect(s.firstMessage.length).toBeGreaterThan(0);
    const again = setupStatusSchema.parse(await web.getSetupStatus({ recheck: true }));
    expect(again.needed).toBe(true);
    expect(browser.log).toContain("GET /api/setup");
  });

  it("runSetup: creates the owner, the first space, the main agent and its team with their threads, and signs in", async () => {
    const status = setupStatusSchema.parse(await web.getSetupStatus());
    const lead = status.lead!;
    expect(lead.firstMessage).toMatch(/^Hi\b/);
    const team = status.starters.slice(0, 2).map((s) => s.id);
    const res = setupResult.parse(
      await web.runSetup({
        ...OWNER,
        spaceName: "Ana's company",
        lead: { name: "Mara", avatarSeed: "mara-1", traits: ["plain", "quick", "gets-on"] },
        team,
      }),
    );
    expect(res.user.email).toBe(OWNER.email);
    // The browser's time zone went along and is the first space's.
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(browser.bodies.find((b) => b.path === "/api/setup")?.body).toMatchObject({ timeZone: browserZone });
    expect((await web.listSpaces())[0]).toMatchObject({ id: res.spaceId, timeZone: browserZone });
    expect(res.agentId).not.toBeNull();
    // Signed in by the same answer: the cookie works at once.
    expect(meResult.shape.user.parse(await web.getMe())).toMatchObject({ email: OWNER.email });
    // What `useCompleteSetup` does next: pin the space, find the main agent's thread, say hi.
    state.setActiveSpaceId(res.spaceId);
    const threads = await web.listThreads();
    expect(threads).toHaveLength(3);
    expect(threads[0]!.agentId).toBe(res.agentId);
    const thread = threads.find((t) => t.agentId === res.agentId);
    expect(thread).toBeDefined();
    const sent = await web.sendThreadMessage(thread!.id, lead.firstMessage.replace(/^Hi\b/, "Hi Mara"));
    expect(sent.run).not.toBeNull();
  });

  it("after setup, /welcome is closed: setup says not needed and a second setup is refused", async () => {
    const status = setupStatusSchema.parse(await web.getSetupStatus());
    expect(status).toMatchObject({ needed: false, harnesses: [], starters: [] });
    const err = await web.runSetup({ ...OWNER, spaceName: "Again" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(web.ApiError);
    expect(err).toMatchObject({ status: 409, code: "conflict" });
    expect(web.errorMessage(err, "x")).toMatch(/set up already/i);
  });

  it("signOut: the cookie is gone; a space call then answers 401 and the app hears it as signed out", async () => {
    const heard: string[] = [];
    const off = web.addApiErrorListener((err, path) => {
      if (web.isSignedOutError(err, path)) heard.push(path);
    });
    await web.signOut();
    expect(await web.getMe()).toBeNull();
    const err = await web.listThreads().catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 401, code: "unauthenticated" });
    // `/me` answering 401 is an answer; `/threads` answering 401 is a lost sign-in.
    expect(heard).toEqual(["/threads"]);
    off();
  });

  it("signIn: a wrong password is one plain answer; the right one signs in for the app", async () => {
    const wrong = await web.signIn({ email: OWNER.email, password: "nope nope nope" }).catch((e: unknown) => e);
    expect(wrong).toMatchObject({ status: 401, code: "unauthenticated", message: "That email and password don't match." });
    const unknown = await web.signIn({ email: "who@test.invalid", password: OWNER.password }).catch((e: unknown) => e);
    expect(unknown).toMatchObject({ status: 401, message: "That email and password don't match." });
    const ok = meResult.parse(await web.signIn({ email: OWNER.email, password: OWNER.password }));
    expect(ok.user.email).toBe(OWNER.email);
    expect((await web.getMe())?.email).toBe(OWNER.email);
    expect((await web.listThreads()).length).toBeGreaterThan(0);
  });

  it("there is no sign-up: the only way in is setup", async () => {
    const res = await fetch(`${stack.urls.api}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: browser.origin },
      body: JSON.stringify({ name: "X", email: "x@test.invalid", password: "long enough pass" }),
    });
    expect(res.status).toBe(403);
  });

  it("a state change from another site is refused (CSRF), and the app says so in plain words", async () => {
    browser.origin = "http://evil.test.invalid";
    try {
      const err = await web.markThreadRead((await web.listThreads())[0]!.id).catch((e: unknown) => e);
      expect(err).toMatchObject({ status: 403, code: "csrf_forbidden" });
      expect(web.errorMessage(err, "x")).toMatch(/refused a request from this page/);
    } finally {
      browser.origin = new URL("http://localhost:4410").origin;
    }
  });
});
