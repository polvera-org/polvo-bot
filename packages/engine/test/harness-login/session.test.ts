// The harness sign-in session over a fake CLI: a node script that speaks a line protocol (LINK,
// PROMPT, TOKEN, ERROR) instead of a terminal app, so the lifecycle is tested without Claude.
// The Claude recipe's reader is tested in the plugin and, end to end, in the API. Tokens and codes
// are fake. Nothing here runs as another uid (`loginAs: null`); the container suites do.
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { Disposable } from "@polvo/kernel";
import { execCapture } from "@polvo/kernel/harness";
import { createFakeLauncher, createMemoryLogger } from "@polvo/kernel/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { EgressPolicy } from "../../src/egress/index.js";
import {
  HarnessLoginError,
  createHarnessLogin,
  type HarnessLogin,
  type HarnessLoginOptions,
  type HarnessLoginRecipe,
  type LoginOwner,
  type LoginView,
} from "../../src/harness-login/index.js";

const STATE = "FAKEstate123";
const TOKEN = "tok-FAKE-0123456789";
const GOOD = `goodcode#${STATE}`;

const FAKE_CLI = String.raw`
const fs = require("node:fs");
const mode = process.env.FAKE_MODE || "ok";
// Written whole, then renamed: a reader never sees an empty or half-written file.
fs.writeFileSync(process.env.PIDFILE + ".tmp", String(process.pid));
fs.renameSync(process.env.PIDFILE + ".tmp", process.env.PIDFILE);
fs.writeFileSync(process.env.HOME + "/marker", "x");
if (mode === "ignore-term") process.on("SIGTERM", () => {});
if (mode === "crash") process.exit(3);
const keep = setInterval(() => {}, 1000);
if (mode !== "silent") {
  process.stdout.write("LINK https://signin.example/authorize?state=${STATE}\n");
  process.stdout.write("PROMPT\n");
}
let typed = "";
process.stdin.on("data", (b) => {
  for (const ch of b.toString("utf8")) {
    if (ch !== "\r") { typed += ch; continue; }
    if (mode === "hang-after-code") return;
    if (typed === "${GOOD}") {
      process.stdout.write("TOKEN ${TOKEN}\n");
      setTimeout(() => { clearInterval(keep); process.exit(0); }, 200);
    } else process.stdout.write("ERROR refused\n");
    typed = "";
  }
});
`;

/** The test recipe: the fake CLI's line protocol, checked as strictly as the real one. */
function recipe(scratch: string, env: Record<string, string> = {}): HarnessLoginRecipe {
  return {
    id: "fake",
    name: "Fake CLI",
    hosts: ["signin.example", "api.example"],
    command: ({ bin, home, proxyUrl }) => ({
      bin: process.execPath,
      args: [bin],
      env: {
        HOME: home,
        PIDFILE: path.join(scratch, "pid"),
        ...(proxyUrl ? { HTTPS_PROXY: proxyUrl } : {}),
        ...env,
      },
    }),
    reader() {
      let text = "";
      return {
        push(chunk): LoginView {
          text += chunk;
          const link = /^LINK (https:\/\/signin\.example\/\S+state=(\w+))$/m.exec(text);
          const token = /^TOKEN (\S+)$/m.exec(text);
          return {
            link: link ? { url: link[1]!, state: link[2]! } : null,
            awaitingCode: /^PROMPT$/m.test(text),
            token: token ? token[1]! : null,
            failure: /^ERROR/m.test(text) ? "The fake CLI refused that code." : null,
          };
        },
      };
    },
    checkCode: (raw, state) => {
      const code = raw.trim();
      if (!/^[a-z]+#\w+$/.test(code)) return { ok: false, message: "Paste the whole code." };
      if (!code.endsWith(`#${state}`))
        return { ok: false, message: "That code belongs to another sign-in." };
      return { ok: true, code };
    },
    keystrokes: (code) => [code, "\r"],
  };
}

const OWNER: LoginOwner = { spaceId: "space-a", userId: "user-a" };
const OTHER: LoginOwner = { spaceId: "space-b", userId: "user-b" };

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Polls on node:timers/promises, which the fake clock of the timer tests leaves real.
async function until(ok: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error("timed out");
    await delay(20);
  }
}

/**
 * The session's timers on a fake clock (the child, the files and the polling stay real): a time
 * limit fires when the test moves the clock, never because a loaded machine was slow to start
 * the fake CLI.
 */
const fakeClock = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

/**
 * `settled` under the fake clock: the launcher's stop polls on setTimeout until the child's group
 * is gone, so the clock is moved, a little at a time, while the test waits.
 */
async function settledOnClock(l: HarnessLogin): Promise<void> {
  let done = false;
  const settled = l.settled("fake").then(() => {
    done = true;
  });
  while (!done) {
    await vi.advanceTimersByTimeAsync(20);
    await delay(5);
  }
  await settled;
}

describe("harness sign-in sessions", () => {
  let scratch: string;
  let cli: string;
  let homeRoot: string;
  let login: HarnessLogin | null = null;
  let log = createMemoryLogger();
  let grants: { token: string; policy: EgressPolicy; disposed: boolean }[] = [];
  let revoked: string[] = [];

  const egress = {
    grant(token: string, policy: EgressPolicy): Disposable {
      const g = { token, policy, disposed: false };
      grants.push(g);
      return { dispose: () => void (g.disposed = true) };
    },
    revoke: (token: string) => void revoked.push(token),
    proxyUrl: (token: string) => `http://polvo:${token}@127.0.0.1:4422`,
  };

  function make(
    over: Partial<HarnessLoginOptions> = {},
    env: Record<string, string> = {},
  ): HarnessLogin {
    log = createMemoryLogger();
    login = createHarnessLogin({
      recipes: [recipe(scratch, env)],
      unavailable: null,
      loginAs: null,
      homeRoot,
      binPath: () => cli,
      egress,
      log,
      // Long: a loaded machine can take seconds to start the fake CLI. The link limit has its
      // own test.
      linkTimeoutMs: 60_000,
      ...over,
    });
    return login;
  }
  const pidFile = () => path.join(scratch, "pid");
  const pid = () => Number(readFileSync(pidFile(), "utf8"));
  /** This test's child, alive: the pid file is removed first, so a past test's pid never counts. */
  const childStarted = async () => {
    await until(() => existsSync(pidFile()) && pid() > 0 && alive(pid()));
    return pid();
  };
  const waiting = async (l: HarnessLogin) => {
    await until(async () => (await l.status("fake", OWNER))!.session?.state === "waiting");
    return (await l.status("fake", OWNER))!.session!;
  };
  const logged = () => JSON.stringify(log.entries);

  beforeAll(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "polvo-login-test-"));
    cli = path.join(scratch, "fake-cli.cjs");
    writeFileSync(cli, FAKE_CLI);
    chmodSync(cli, 0o755);
    homeRoot = path.join(scratch, "homes");
  });
  beforeEach(() => rmSync(pidFile(), { force: true }));
  afterEach(async () => {
    vi.useRealTimers();
    await login?.close();
    login = null;
    grants = [];
    revoked = [];
  });
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  it("start, link, code, token: saved once, then the child is gone and its HOME removed", async () => {
    const l = make();
    const saved: string[] = [];
    const started = await l.start("fake", OWNER, (t) => Promise.resolve(void saved.push(t)));
    expect(started).toMatchObject({
      available: true,
      installed: true,
      session: { state: "starting", url: null },
    });
    const s = await waiting(l);
    expect(s.url).toBe(`https://signin.example/authorize?state=${STATE}`);
    expect(readdirSync(homeRoot)).toHaveLength(1);
    const child = pid();

    const sent = await l.submit("fake", OWNER, s.id, `  ${GOOD}\n`);
    // The fake answers at once: on a fast machine the token is already saved by the time submit returns.
    expect(sent!.session!.url).toBeNull();
    expect(["checking", "signed_in"]).toContain(sent!.session!.state);
    await l.settled("fake");
    expect((await l.status("fake", OWNER))!.session).toMatchObject({
      state: "signed_in",
      error: null,
      url: null,
    });
    expect(saved).toEqual([TOKEN]);
    expect(alive(child)).toBe(false);
    expect(readdirSync(homeRoot)).toEqual([]);
    // The proxy grant: network off, the recipe's hosts only, ended with the sign-in.
    expect(grants).toHaveLength(1);
    expect(grants[0]!.policy).toMatchObject({
      network: "off",
      allow: ["signin.example", "api.example"],
    });
    expect(grants[0]!.disposed).toBe(true);
    expect(revoked).toEqual([grants[0]!.token]);
  });

  it("the terminal starts through the launcher: as the sign-in user, its HOME its one folder, the proxy its one endpoint", async () => {
    const launcher = createFakeLauncher();
    const loginAs = { uid: 61001, gid: 61001 };
    const stopped: number[] = [];
    const l = make({
      launcher,
      loginAs,
      stopUid: (uid) => {
        stopped.push(uid);
        return Promise.resolve(true);
      },
      ops: {
        chown: () => Promise.resolve(),
        // The HOME is emptied as this test's own user: there is no uid 61001 here.
        exec: (bin, args, opts) => execCapture(bin, args, { ...opts, runAs: null }),
      },
    });
    await l.start("fake", OWNER, () => Promise.resolve());
    const s = await waiting(l);
    const home = path.join(homeRoot, readdirSync(homeRoot)[0]!);
    await l.submit("fake", OWNER, s.id, GOOD);
    await l.settled("fake");
    expect((await l.status("fake", OWNER))!.session!.state).toBe("signed_in");
    expect(launcher.spawns()).toHaveLength(1);
    const { env, ...spec } = launcher.spawns()[0]!;
    expect(spec).toEqual({
      label: "sign-in:fake",
      argv: [process.execPath, cli],
      cwd: "/",
      as: { kind: "run", runAs: loginAs },
      folders: [{ path: home, mode: "rw" }],
      network: { kind: "endpoints", endpoints: [{ port: 4422 }] },
      stdin: "open",
      stderr: "merge",
    });
    expect(env.HOME).toBe(home);
    // The uid is cleared before the terminal starts and after it ended.
    expect(stopped.length).toBeGreaterThanOrEqual(2);
    expect(new Set(stopped)).toEqual(new Set([loginAs.uid]));
    expect(readdirSync(homeRoot)).toEqual([]);
  });

  it("a terminal that cannot start fails the sign-in with the recipe's words, and leaves nothing", async () => {
    const l = make({
      launcher: createFakeLauncher({
        spawn: (spec) => createFakeLauncher().spawn({ ...spec, argv: [path.join(scratch, "missing-terminal")] }),
      }),
    });
    await l.start("fake", OWNER, () => Promise.resolve());
    await l.settled("fake");
    expect((await l.status("fake", OWNER))!.session).toMatchObject({
      state: "failed",
      error: "Fake CLI could not start its sign-in on this server.",
    });
    expect(logged()).toContain("the sign-in command did not start");
    expect(readdirSync(homeRoot)).toEqual([]);
  });

  it("never logs the token, the code or the grant", async () => {
    const l = make();
    const s0 = await l.start("fake", OWNER, () => Promise.resolve());
    const s = await waiting(l);
    expect(s.id).toBe(s0!.session!.id);
    await l.submit("fake", OWNER, s.id, GOOD);
    await l.settled("fake");
    const all = logged();
    expect(all).toContain("harness sign-in ended");
    for (const secret of [TOKEN, "goodcode", STATE, grants[0]!.token])
      expect(all).not.toContain(secret);
  });

  it("a code the CLI refuses fails the sign-in with the recipe's message; nothing is saved", async () => {
    const l = make();
    let saves = 0;
    await l.start("fake", OWNER, () => Promise.resolve(void saves++));
    const s = await waiting(l);
    await l.submit("fake", OWNER, s.id, `wrongcode#${STATE}`);
    await l.settled("fake");
    expect((await l.status("fake", OWNER))!.session).toMatchObject({
      state: "failed",
      error: "The fake CLI refused that code.",
    });
    expect(saves).toBe(0);
    expect(readdirSync(homeRoot)).toEqual([]);
  });

  it("a malformed code is refused before the CLI sees it, and the sign-in keeps waiting", async () => {
    const l = make();
    await l.start("fake", OWNER, () => Promise.resolve());
    const s = await waiting(l);
    for (const [bad, msg] of [
      ["no hash", "Paste the whole code."],
      ["othercode#OTHERstate", "That code belongs to another sign-in."],
    ] as const) {
      const err = await l.submit("fake", OWNER, s.id, bad).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HarnessLoginError);
      expect(err).toMatchObject({ code: "bad_code", message: msg });
    }
    expect((await l.status("fake", OWNER))!.session!.state).toBe("waiting");
  });

  it("cancel kills the child and removes the HOME, even a child that ignores SIGTERM", async () => {
    const l = make({}, { FAKE_MODE: "ignore-term" });
    await l.start("fake", OWNER, () => Promise.resolve());
    const s = await waiting(l);
    const child = pid();
    expect(existsSync(path.join(homeRoot, readdirSync(homeRoot)[0]!, "marker"))).toBe(true);
    const r = await l.cancel("fake", OWNER, s.id);
    expect(r!.session).toMatchObject({ state: "cancelled", url: null });
    await l.settled("fake");
    expect(alive(child)).toBe(false);
    expect(readdirSync(homeRoot)).toEqual([]);
  });

  it("one sign-in at a time: the same owner gets the running one, someone else is told to wait", async () => {
    const l = make();
    const a = await l.start("fake", OWNER, () => Promise.resolve());
    const again = await l.start("fake", OWNER, () => Promise.resolve());
    expect(again!.session!.id).toBe(a!.session!.id);
    const err = await l.start("fake", OTHER, () => Promise.resolve()).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "busy" });
    const theirs = await l.status("fake", OTHER);
    expect(theirs).toMatchObject({ available: false, session: null });
    expect(theirs!.reason).toMatch(/Someone else is signing Fake CLI in/);
    // Nor can they send a code or cancel it.
    for (const call of [
      () => l.submit("fake", OTHER, a!.session!.id, GOOD),
      () => l.cancel("fake", OTHER, a!.session!.id),
    ])
      expect(await call().catch((e: unknown) => e)).toMatchObject({ code: "no_session" });
    expect(
      await l.submit("fake", OWNER, "not-the-id", GOOD).catch((e: unknown) => e),
    ).toMatchObject({
      code: "no_session",
    });
  });

  it("a new sign-in can start once the last one ended", async () => {
    const l = make();
    const a = await l.start("fake", OWNER, () => Promise.resolve());
    await waiting(l);
    await l.cancel("fake", OWNER, a!.session!.id);
    const b = await l.start("fake", OTHER, () => Promise.resolve());
    expect(b!.session!.id).not.toBe(a!.session!.id);
    expect((await l.status("fake", OWNER))!.session).toBeNull();
  });

  it("no link in time: fails, and the child is reaped", async () => {
    fakeClock();
    const l = make({ linkTimeoutMs: 300 }, { FAKE_MODE: "silent" });
    await l.start("fake", OWNER, () => Promise.resolve());
    const child = await childStarted();
    expect((await l.status("fake", OWNER))!.session).toMatchObject({ state: "starting" });
    await vi.advanceTimersByTimeAsync(300);
    await settledOnClock(l);
    expect((await l.status("fake", OWNER))!.session).toMatchObject({ state: "failed" });
    expect((await l.status("fake", OWNER))!.session!.error).toMatch(
      /did not show a sign-in link in time/,
    );
    expect(alive(child)).toBe(false);
    expect(readdirSync(homeRoot)).toEqual([]);
  });

  it("the whole sign-in has a time limit", async () => {
    fakeClock();
    const l = make({ timeoutMs: 400 });
    await l.start("fake", OWNER, () => Promise.resolve());
    await waiting(l);
    await vi.advanceTimersByTimeAsync(400);
    await settledOnClock(l);
    expect((await l.status("fake", OWNER))!.session).toMatchObject({ state: "expired", url: null });
  });

  it("no answer after the code: fails in time", async () => {
    const l = make({ finishTimeoutMs: 300 }, { FAKE_MODE: "hang-after-code" });
    await l.start("fake", OWNER, () => Promise.resolve());
    const s = await waiting(l);
    await l.submit("fake", OWNER, s.id, GOOD);
    await l.settled("fake");
    expect((await l.status("fake", OWNER))!.session).toMatchObject({ state: "failed" });
  });

  it("a CLI that dies fails the sign-in", async () => {
    const l = make({}, { FAKE_MODE: "crash" });
    await l.start("fake", OWNER, () => Promise.resolve());
    await l.settled("fake");
    expect((await l.status("fake", OWNER))!.session!.error).toMatch(
      /Fake CLI stopped before the sign-in finished/,
    );
    expect(readdirSync(homeRoot)).toEqual([]);
  });

  it("a token the store refuses fails the sign-in, and the token is not logged", async () => {
    const l = make();
    await l.start("fake", OWNER, () => Promise.reject(new Error(`could not store ${TOKEN}`)));
    const s = await waiting(l);
    await l.submit("fake", OWNER, s.id, GOOD);
    await l.settled("fake");
    expect((await l.status("fake", OWNER))!.session!.error).toMatch(/could not save the token/);
    expect(logged()).not.toContain(TOKEN);
  });

  it("not offered here: status says why, start refuses", async () => {
    const l = make({ unavailable: "Not here." });
    expect(await l.status("fake", OWNER)).toMatchObject({
      available: false,
      reason: "Not here.",
      session: null,
    });
    expect(
      await l.start("fake", OWNER, () => Promise.resolve()).catch((e: unknown) => e),
    ).toMatchObject({
      code: "unavailable",
    });
  });

  it("no CLI installed: status says so, start refuses", async () => {
    const l = make({ binPath: () => path.join(scratch, "missing") });
    expect(await l.status("fake", OWNER)).toMatchObject({ installed: false });
    expect(
      await l.start("fake", OWNER, () => Promise.resolve()).catch((e: unknown) => e),
    ).toMatchObject({
      code: "not_installed",
    });
  });

  it("null for a plugin with no recipe", async () => {
    const l = make();
    expect(await l.status("other", OWNER)).toBeNull();
    expect(await l.start("other", OWNER, () => Promise.resolve())).toBeNull();
  });
});
