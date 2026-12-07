// Contract: first run, sign-in and sign-out, as the web app's own client (`apps/web/src/api/auth.ts`)
// calls them, against the composed server (real Postgres, fake harness). Every answer is parsed
// with the shared schema the screens rely on.
import { Writable } from "node:stream";

import { meResult, setupResult, setupStatusSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, removeDir, startStack, tempDir, throwawayDb } from "../e2e/support/stack.js";
import type { Stack } from "../e2e/support/stack.js";
import { loadWebClient } from "./support/web.js";
import type { Browser, WebClient, WebState } from "./support/web.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const OWNER = { name: "Ana", email: "ana@test.invalid", password: "correct horse battery" };
const NEW_PASSWORD = "staple battery horse";

describe.skipIf(!reachable)("contract: first run and sign-in", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;
  let web: WebClient;
  let state: WebState;
  let browser: Browser;
  let restore: () => void;
  /** Every log line the server wrote, at its most talkative. */
  const logLines: string[] = [];

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    const logs = new Writable({
      write(chunk: Buffer, _enc, done) {
        logLines.push(chunk.toString("utf8"));
        done();
      },
    });
    stack = await startStack({ dbUrl: db.url, dataDir, logDestination: logs, logLevel: "trace" });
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

  // ── Change password (Settings › Your account) ─────────────────────────────

  /**
   * A request from another device: its own cookie (or none), past the web client's
   * cookie jar, which `loadWebClient` puts on every request to the server.
   */
  const call = (method: string, url: string, o: { cookie?: string; body?: unknown; origin?: string } = {}) =>
    browser.rawFetch(`${browser.base}${url}`, {
      method,
      headers: {
        origin: o.origin ?? browser.origin,
        ...(o.cookie ? { cookie: o.cookie } : {}),
        ...(o.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
    });
  /**
   * Signs in from a new device: its session cookie, or null when the password is refused. Every
   * call counts against sign-in's 10 tries a minute from this address, with the tests above.
   */
  async function device(password: string): Promise<string | null> {
    const res = await call("POST", "/api/auth/sign-in", { body: { email: OWNER.email, password } });
    if (res.status !== 200) return null;
    return res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0]!)
      .join("; ");
  }
  const signsIn = async (password: string): Promise<boolean> => (await device(password)) !== null;

  it("changePassword: a wrong current password is refused in plain words, and nothing changes", async () => {
    const err = await web.changePassword({ currentPassword: "not the password", newPassword: NEW_PASSWORD }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 403, code: "forbidden", details: { reason: "password" } });
    expect(web.errorMessage(err, "x")).toBe("That password isn't right.");
    expect(await web.getMe()).toMatchObject({ email: OWNER.email });
    expect(await signsIn(OWNER.password)).toBe(true);
    expect(await signsIn(NEW_PASSWORD)).toBe(false);
  });

  it("changePassword: a new password under 8 or over 128 characters is refused, and nothing changes", async () => {
    const err = await web.changePassword({ currentPassword: OWNER.password, newPassword: "short12" }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 400, code: "validation_error" });
    // Over BetterAuth's limit: the request's fault (400), never a server error to retry.
    const long = await web.changePassword({ currentPassword: OWNER.password, newPassword: "y".repeat(129) }).catch((e: unknown) => e);
    expect(long).toMatchObject({ status: 400, code: "validation_error" });
    // One sign-in for both: each counts against sign-in's 10 tries a minute from this address.
    expect(await signsIn(OWNER.password)).toBe(true);
  });

  it("changePassword: refused without a session, and from another site (CSRF)", async () => {
    const body = { currentPassword: OWNER.password, newPassword: NEW_PASSWORD };
    const anon = await call("POST", "/api/account/password", { body });
    expect(anon.status).toBe(401);
    expect(await anon.json()).toMatchObject({ error: { code: "unauthenticated" } });
    const forged = await call("POST", "/api/account/password", {
      body,
      cookie: browser.cookieHeader,
      origin: "https://evil.example",
    });
    expect(forged.status).toBe(403);
    expect(await forged.json()).toMatchObject({ error: { code: "csrf_forbidden" } });
  });

  it("BetterAuth's own change-password route is closed: the limited route is the only way", async () => {
    const res = await call("POST", "/api/auth/change-password", {
      cookie: browser.cookieHeader,
      body: { currentPassword: OWNER.password, newPassword: NEW_PASSWORD, revokeOtherSessions: false },
    });
    expect(res.status).toBe(404);
  });

  it("changePassword: the right current password changes it; other devices are signed out, this one stays", async () => {
    const phone = (await device(OWNER.password))!;
    expect((await call("GET", "/api/me", { cookie: phone })).status).toBe(200);
    const before = browser.cookieHeader;

    await web.changePassword({ currentPassword: OWNER.password, newPassword: NEW_PASSWORD });

    // This device: still signed in, on the fresh cookie the answer set.
    expect(browser.cookieHeader).not.toBe(before);
    expect(await web.getMe()).toMatchObject({ email: OWNER.email });
    expect((await web.listThreads()).length).toBeGreaterThan(0);
    // The other device: signed out.
    expect((await call("GET", "/api/me", { cookie: phone })).status).toBe(401);
    // The old password no longer signs in; the new one does.
    expect(await signsIn(OWNER.password)).toBe(false);
    expect(await signsIn(NEW_PASSWORD)).toBe(true);
  });

  it("changePassword: repeated wrong tries from one address are answered rate_limited with retry-after", async () => {
    const wrong = () =>
      call("POST", "/api/account/password", {
        cookie: browser.cookieHeader,
        body: { currentPassword: "not the password", newPassword: "whatever long" },
      });
    let res = await wrong();
    for (let i = 0; i < 12 && res.status !== 429; i++) res = await wrong();
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await res.json()).toMatchObject({ error: { code: "rate_limited" } });
  });

  it("no password, old or new, reaches a log line", () => {
    const log = logLines.join("");
    expect(log).toContain("password changed, other sessions signed out");
    for (const secret of [OWNER.password, NEW_PASSWORD, "not the password", "short12", "whatever long"])
      expect(log, secret).not.toContain(secret);
  });
});
