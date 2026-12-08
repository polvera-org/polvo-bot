// The gate for "Work without asking" (workspace container design 9.3, W11). It fails closed:
// every condition must be shown true in this process, and each no comes with its reason.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import type { EngineConfig } from "../../src/core/context.js";
import { ISOLATION_CHECK_IDS, isolationProof, type IsolationReport } from "../../src/isolation/index.js";
import { RUN_PROCESS_LIMITS } from "../../src/runs/limits.js";
import {
  AUTONOMY_YIELDS,
  allUnder,
  approvalsAskGate,
  autonomyUnsupported,
  carriesRawCredential,
  createRunEnvGuard,
  credentialRefused,
  decideAutonomy,
  decideRunAutonomy,
  harnessAutonomyRefusal,
  hostAutonomy,
  ownLoginNotice,
  ownLoginOff,
  ownLoginWarning,
  type AutonomyDecision,
  type AutonomyInput,
} from "../../src/runs/autonomy.js";

const root = mkdtempSync(path.join(tmpdir(), "polvo-autonomy-"));
const outside = mkdtempSync(path.join(tmpdir(), "polvo-autonomy-out-"));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});
const dir = (...p: string[]) => {
  const d = path.join(root, ...p);
  mkdirSync(d, { recursive: true });
  return d;
};
const folders = [dir("checkouts", "abc", "s1"), dir("agent-home", "abc"), dir("runs", "r1")];

const report = (over: Partial<IsolationReport> = {}): IsolationReport => ({
  status: "passed",
  ran: true,
  ranAt: "2026-11-20T00:00:00.000Z",
  passed: true,
  probeUid: 61000,
  reason: null,
  lines: ISOLATION_CHECK_IDS.map((id) => ({ id, name: id, ok: true, reason: "ok" })),
  ...over,
});
const selfTest = (r: IsolationReport | null) => (r ? { report: () => r } : null);

type HostConfig = Pick<EngineConfig, "isolation" | "workspaceContainer">;
/** The host the gate says yes on: users isolation, in the workspace container. */
const HOST: HostConfig = { isolation: "users", workspaceContainer: true };
/** The launcher's `isolation` capability, as the host proves it from its config and self-test. */
const proven = (host: Partial<HostConfig> = {}, r: IsolationReport | null = report()) =>
  isolationProof({ ...HOST, ...host }, selfTest(r)).isolation;

const CLAUDE = { name: "Claude Code", capabilities: { autonomy: true } };
const CURSOR = { name: "Cursor", capabilities: { autonomy: false } };

/** Everything holds: the one input for which the gate says yes. */
const ok = (): AutonomyInput => ({
  config: { autonomyOff: false, dataDir: root },
  isolation: proven(),
  agentSetting: true,
  harness: CLAUDE,
  profile: "standard",
  permission: "edit",
  runAs: { uid: 61000, gid: 61000 },
  engineUid: 999,
  folders,
  modelProxy: true,
});

describe("the autonomy gate", () => {
  it("says yes only when every condition holds", async () => {
    expect(await decideAutonomy(ok())).toEqual({ on: true, reason: null });
  });

  it("the agent's setting off: no, and nothing to say", async () => {
    expect(await decideAutonomy({ ...ok(), agentSetting: false })).toEqual({ on: false, reason: null });
  });

  it("untrusted runs (GitHub review and fix) never, whatever else holds", async () => {
    const d = await decideAutonomy({ ...ok(), profile: "untrusted" });
    expect(d).toEqual({ on: false, reason: "An untrusted run never works without asking." });
  });

  it("Cursor never: its capability is off (D3, Claude only)", async () => {
    const d = await decideAutonomy({ ...ok(), harness: CURSOR });
    expect(d).toEqual({ on: false, reason: autonomyUnsupported("Cursor") });
    expect(d.reason).toMatch(/^Cursor cannot work without asking from this switch:/);
    // It names the plugin setting that does apply to a harness the gate cannot let through.
    expect(d.reason).toMatch(/Approvals setting, "auto" there/);
    // A harness that says nothing is a no as well.
    expect((await decideAutonomy({ ...ok(), harness: { name: "X", capabilities: {} } })).on).toBe(false);
  });

  it("the plugin's approvals at auto asks the gate only for a harness the gate can let through", () => {
    expect(approvalsAskGate({ approvals: "auto", capabilities: { autonomy: true } })).toBe(true);
    expect(approvalsAskGate({ approvals: "ask", capabilities: { autonomy: true } })).toBe(false);
    expect(approvalsAskGate({ capabilities: { autonomy: true } })).toBe(false);
    // Codex, Antigravity: no autonomy capability, so their adapter decides, never this gate.
    expect(approvalsAskGate({ approvals: "auto", capabilities: { autonomy: false } })).toBe(false);
    expect(approvalsAskGate({ approvals: "auto", capabilities: {} })).toBe(false);
  });

  it.each<[string, Partial<HostConfig & { autonomyOff: boolean }>, IsolationReport | null, RegExp]>([
    ["POLVO_AUTONOMY=off", { autonomyOff: true }, report(), /switched off on this server/],
    ["isolation none", { isolation: "none" }, report(), /without isolation/],
    ["outside the container", { workspaceContainer: false }, report(), /workspace container/],
    ["no container marker", { workspaceContainer: undefined }, report(), /workspace container/],
    ["self-test not run", {}, null, /self-test has not passed/],
    ["self-test failed", {}, report({ status: "failed", passed: false }), /self-test has not passed/],
    [
      "self-test missing a line",
      {},
      report({ lines: report().lines.filter((l) => l.id !== "egress-reachable") }),
      /self-test has not passed/,
    ],
  ])("the host cannot prove its walls (%s): no", async (_name, config, r, why) => {
    const { autonomyOff = false, ...host } = config;
    const d = await decideAutonomy({ ...ok(), config: { ...ok().config, autonomyOff }, isolation: proven(host, r) });
    expect(d.on).toBe(false);
    expect(d.reason).toMatch(why);
  });

  it("never as root, as the engine's own uid, or without a run user", async () => {
    for (const runAs of [null, { uid: 0, gid: 0 }, { uid: 61000, gid: 0 }, { uid: 0, gid: 61000 }])
      expect((await decideAutonomy({ ...ok(), runAs })).on).toBe(false);
    expect((await decideAutonomy({ ...ok(), engineUid: 61000 })).on).toBe(false);
    expect((await decideAutonomy({ ...ok(), engineUid: null })).on).toBe(false);
  });

  // The one exception to condition 7 (owner, 2026-11-26): a harness on the space's own sign-in.
  // No separate opt-in: `false` only means the sign-in in use is not this space's own.
  const CODEX_ON = { name: "Codex", capabilities: { autonomy: true }, ownLoginAutonomy: true };
  const CODEX_OFF = { name: "Codex", capabilities: { autonomy: true }, ownLoginAutonomy: false };

  it("own sign-in: yes without the grant, marked as the exception; with a grant, the plain yes", async () => {
    expect(await decideAutonomy({ ...ok(), harness: CODEX_ON, modelProxy: false })).toEqual({ on: true, reason: null, ownLogin: true });
    expect(await decideAutonomy({ ...ok(), harness: CODEX_ON })).toEqual({ on: true, reason: null });
  });

  it("another sign-in in use: no, and the reason says which sign-ins count, naming no setting", async () => {
    const d = await decideAutonomy({ ...ok(), harness: CODEX_OFF, modelProxy: false });
    expect(d).toEqual({ on: false, reason: ownLoginOff("Codex") });
    expect(d.reason).toBe(
      "Codex works without asking only on this space's own Codex sign-in or a key saved in its plugin settings, and neither is in use now. Its runs ask as usual.",
    );
    expect(d.reason).not.toMatch(/Work without asking on this sign-in/);
  });

  it("the run-log notice names the run's own sign-in first, then the space's other own sign-ins it reaches", () => {
    const AGY = { name: "Antigravity", ownLoginAutonomy: true };
    expect(ownLoginNotice("Codex")).toBe("Codex works without asking: it can read and copy this space's Codex sign-in.");
    expect(ownLoginNotice("Codex", [CODEX_ON, AGY, CLAUDE, CURSOR])).toBe(
      "Codex works without asking: it can read and copy this space's Codex sign-in, and this space's Antigravity sign-in too.",
    );
    // Only a harness on its own sign-in now counts: a developer's login, Claude and Cursor do not.
    expect(ownLoginNotice("Antigravity", [{ ...CODEX_OFF }, AGY])).toBe(
      "Antigravity works without asking: it can read and copy this space's Antigravity sign-in.",
    );
    expect(ownLoginNotice("Antigravity", [CODEX_ON, AGY, { name: "Grok", ownLoginAutonomy: true }])).toBe(
      "Antigravity works without asking: it can read and copy this space's Antigravity sign-in, and this space's Codex and Grok sign-ins too.",
    );
  });

  it("own sign-in: every other condition still holds", async () => {
    const own = { ...ok(), harness: CODEX_ON, modelProxy: false };
    expect((await decideAutonomy({ ...own, permission: "read" })).on).toBe(false);
    expect((await decideAutonomy({ ...own, profile: "untrusted" })).on).toBe(false);
    expect((await decideAutonomy({ ...own, runAs: null })).on).toBe(false);
    expect((await decideAutonomy({ ...own, runAs: { uid: 0, gid: 0 } })).on).toBe(false);
    expect((await decideAutonomy({ ...own, agentSetting: false })).on).toBe(false);
    expect((await decideAutonomy({ ...own, isolation: proven({ workspaceContainer: false }) })).on).toBe(false);
    expect((await decideAutonomy({ ...own, folders: [outside] })).on).toBe(false);
    // The capability is still required.
    expect((await decideAutonomy({ ...own, harness: { ...CODEX_ON, capabilities: {} } })).on).toBe(false);
  });

  it("whether a harness may ever: capability, then the sign-in in use", () => {
    expect(harnessAutonomyRefusal(CLAUDE)).toBeNull();
    expect(harnessAutonomyRefusal(CODEX_ON)).toBeNull();
    expect(harnessAutonomyRefusal(CODEX_OFF)).toBe(ownLoginOff("Codex"));
    expect(harnessAutonomyRefusal(CURSOR)).toBe(autonomyUnsupported("Cursor"));
    // approvals "auto" asks the gate as for Claude; on another sign-in the plugin decides alone.
    expect(approvalsAskGate({ approvals: "auto", ...CODEX_ON })).toBe(true);
    expect(approvalsAskGate({ approvals: "auto", ...CLAUDE })).toBe(true);
    expect(approvalsAskGate({ approvals: "auto", ...CODEX_OFF })).toBe(false);
  });

  it("the warning beside the agent's switch: only for a harness on its own sign-in, whatever is in use", () => {
    const text =
      "Codex works without asking: it can read and copy this space's Codex sign-in. polvo's sandbox and network rules are the only boundary.";
    expect(ownLoginWarning(CODEX_ON)).toBe(text);
    expect(ownLoginWarning(CODEX_OFF)).toBe(text);
    expect(ownLoginWarning(CLAUDE)).toBeNull();
    expect(ownLoginWarning(CURSOR)).toBeNull();
    // With the space's harnesses: the other own sign-ins it reaches.
    const AGY = { name: "Antigravity", ownLoginAutonomy: true };
    expect(ownLoginWarning(CODEX_ON, [CODEX_ON, AGY, CLAUDE, CURSOR])).toBe(
      "Codex works without asking: it can read and copy this space's Codex sign-in, and this space's Antigravity sign-in too. polvo's sandbox and network rules are the only boundary.",
    );
    expect(ownLoginWarning(CLAUDE, [CODEX_ON, AGY])).toBeNull();
  });

  it("without the run's model proxy grant: no, whatever else holds (M1)", async () => {
    expect(await decideAutonomy({ ...ok(), modelProxy: false })).toEqual({
      on: false,
      reason:
        "polvo's model proxy is not running for this run, so it asks as usual: without the proxy, the harness's sign-in would be in the run's environment.",
    });
  });

  it("a read-only run never", async () => {
    expect((await decideAutonomy({ ...ok(), permission: "read" })).on).toBe(false);
  });

  it("a folder outside POLVO_DATA_DIR, through a link or missing: no", async () => {
    const link = path.join(dir("checkouts", "abc"), "escape");
    symlinkSync(outside, link);
    for (const extra of [outside, link, path.join(root, "missing"), `${root}-sibling`]) {
      const d = await decideAutonomy({ ...ok(), folders: [...folders, extra] });
      expect(d).toEqual({ on: false, reason: "A folder of this run is outside polvo's data, so it asks as usual." });
    }
    expect((await decideAutonomy({ ...ok(), folders: [] })).on).toBe(false);
    expect(await allUnder(path.join(root, "missing-root"), folders)).toBe(false);
  });

  it("POLVO_DATA_DIR itself is not inside it: no", async () => {
    for (const extra of [root, path.join(root, "."), path.join(root, "runs", "..")]) {
      const d = await decideAutonomy({ ...ok(), folders: [...folders, extra] });
      expect(d).toEqual({ on: false, reason: "A folder of this run is outside polvo's data, so it asks as usual." });
    }
    expect(await allUnder(root, folders)).toBe(true);
  });
});

describe("the gate on a built request (decideRunAutonomy)", () => {
  const POOL = { uid: 61000, gid: 61000 };
  const GRANT = { url: "http://127.0.0.1:4422", token: "polvo-run-not-a-real-token" };
  const made: RunRequest[] = [];
  afterAll(() => made.forEach(removeRunDirs));
  /** A request whose folders are all inside its own data folder, with everything the gate wants. */
  const built = (over: Partial<RunRequest> = {}) => {
    const req = tempRunRequest({
      runAs: POOL,
      modelProxy: GRANT,
      processLimits: { ...RUN_PROCESS_LIMITS },
      ...over,
    });
    made.push(req);
    return req;
  };
  const decide = (req: RunRequest) =>
    decideRunAutonomy({
      ...ok(),
      config: { ...ok().config, dataDir: path.dirname(req.workdir) },
      req,
    });

  it("says yes with the grant, the limits and a run user", async () => {
    expect(await decide(built())).toEqual({ on: true, reason: null });
  });

  // The three ways a run ends up without the grant all reach the gate as a request without it:
  // POLVO_MODEL_PROXY=off, a proxy that could not bind at boot (`available()` false), and a grant
  // that failed. The runner leaves `modelProxy` out in each (runs/autonomy-wiring.test.ts).
  it.each<[string, Partial<RunRequest>]>([
    ["no modelProxy field", { modelProxy: undefined }],
    ["modelProxy null", { modelProxy: null }],
  ])("no model proxy grant (%s): no, with why", async (_name, over) => {
    const d = await decide(built(over));
    expect(d.on).toBe(false);
    expect(d.reason).toMatch(/^polvo's model proxy is not running for this run/);
  });

  it("no process limits: no", async () => {
    expect(await decide(built({ processLimits: null }))).toEqual({
      on: false,
      reason: "This run would have no per-run limits, so it asks as usual.",
    });
  });

  it("reads the profile, the permission, the run user and every folder from the request", async () => {
    expect((await decide(built({ profile: "untrusted" }))).reason).toBe(
      "An untrusted run never works without asking.",
    );
    expect((await decide(built({ permission: "read" }))).on).toBe(false);
    expect((await decide(built({ runAs: null }))).on).toBe(false);
    for (const out of [{ memoryDir: outside }, { knowledgeDir: outside }, { stateDir: outside }, { extraDirs: [outside] }])
      expect((await decide(built(out))).reason).toBe(
        "A folder of this run is outside polvo's data, so it asks as usual.",
      );
  });
});

describe("POLVO_AUTONOMY", () => {
  it("the host half alone: null only in the container with a passed self-test", () => {
    const config = { autonomyOff: false };
    expect(hostAutonomy(config, { isolation: proven() })).toBeNull();
    expect(hostAutonomy({ ...config, autonomyOff: true }, { isolation: proven() })).toMatch(/POLVO_AUTONOMY/);
    expect(hostAutonomy(config, { isolation: proven({}, null) })).toMatch(/polvo verify/);
    // A capability that is not ok and gives no reason still says no, with the self-test's sentence.
    expect(hostAutonomy(config, { isolation: { ok: false, reason: null } })).toMatch(/polvo verify/);
  });
});

// Review N1: every run of a space is the same user, so a run working without asking could read
// another run's environment. A run with a credential there and an autonomous run never overlap.
describe("one space at a time: credentials and work without asking (review N1)", () => {
  const GRANT = {
    modelProxy: { url: "http://127.0.0.1:4423", token: "polvo-run-not-a-real-token" },
  };
  const NO_GRANT = { modelProxy: null };
  const ON: AutonomyDecision = { on: true, reason: null };
  const NOT_ASKED: AutonomyDecision = { on: false, reason: null };
  const YIELDED: AutonomyDecision = { on: false, reason: AUTONOMY_YIELDS };

  it("credential proxy grants change nothing: a per-run polvo-cred token is not a credential (#394)", () => {
    const credentialProxy = { url: "http://127.0.0.1:4423" };
    const env = { OPENROUTER_API_KEY: `polvo-cred-${"a".repeat(64)}`, OPENROUTER_BASE_URL: "http://127.0.0.1:4423/cred/0123456789abcdef/v1" };
    // With the model proxy's grant, still no raw credential; without it, still one.
    expect(carriesRawCredential({ ...GRANT, credentialProxy, env } as Parameters<typeof carriesRawCredential>[0])).toBe(false);
    expect(carriesRawCredential({ ...NO_GRANT, credentialProxy, env } as Parameters<typeof carriesRawCredential>[0])).toBe(true);
  });

  it("a run carries a credential unless its request has a model proxy grant, whatever the harness", () => {
    expect(carriesRawCredential(GRANT)).toBe(false);
    // A harness polvo knows nothing about, a Cursor run with a stored key, a Claude run whose
    // grant failed: none has a grant, so each counts as carrying one.
    expect(carriesRawCredential({})).toBe(true);
    expect(carriesRawCredential(NO_GRANT)).toBe(true);
    expect(carriesRawCredential({ modelProxy: { url: "http://127.0.0.1:4423", token: "" } })).toBe(
      true,
    );
    const unknown = tempRunRequest({
      env: { PATH: "/usr/bin", SOME_TOOL_TOKEN: "not-a-real-key" },
    });
    try {
      expect(carriesRawCredential(unknown)).toBe(true);
    } finally {
      removeRunDirs(unknown);
    }
  });

  it("an autonomous run asks as usual while a run with a credential is active in its space", () => {
    const g = createRunEnvGuard();
    expect(g.claim("s1", "cursor", NO_GRANT, NOT_ASKED)).toEqual({ ok: true, autonomy: NOT_ASKED });
    expect(g.claim("s1", "auto", GRANT, ON)).toEqual({ ok: true, autonomy: YIELDED });
    expect(YIELDED.reason).toBe(
      "Another run in this space has its harness's sign-in or key in its environment, and a run that works without asking could read it. This run asks as usual; the next one can work without asking once that run ends.",
    );
    // Another space is not touched; once the credential run ends, the next run works without asking.
    expect(g.claim("s2", "auto-2", GRANT, ON)).toEqual({ ok: true, autonomy: ON });
    g.release("s1", "cursor");
    expect(g.claim("s1", "auto-3", GRANT, ON)).toEqual({ ok: true, autonomy: ON });
  });

  it("a run with a credential is refused while an autonomous run is active in its space", () => {
    const g = createRunEnvGuard();
    expect(g.claim("s1", "auto", GRANT, ON)).toEqual({ ok: true, autonomy: ON });
    expect(g.claim("s1", "cursor", NO_GRANT, NOT_ASKED)).toEqual({ ok: false, why: "autonomous" });
    // The gate never says yes without a grant; were it to, the run is still refused.
    expect(g.claim("s1", "odd", NO_GRANT, ON)).toEqual({ ok: false, why: "autonomous" });
    expect(credentialRefused("Cursor")).toBe(
      "Not started: this Cursor run would have its sign-in or key in its environment, and a run in this space is working without asking, which could read it. Nothing was started. Send it again once the run working without asking ends.",
    );
    // A refused run was never recorded: the autonomous run ending is all it takes.
    g.release("s1", "auto");
    expect(g.claim("s1", "cursor", NO_GRANT, NOT_ASKED)).toEqual({ ok: true, autonomy: NOT_ASKED });
  });

  it("a proxied run and an autonomous run work side by side", () => {
    const g = createRunEnvGuard();
    expect(g.claim("s1", "auto", GRANT, ON)).toEqual({ ok: true, autonomy: ON });
    expect(g.claim("s1", "claude", GRANT, NOT_ASKED)).toEqual({ ok: true, autonomy: NOT_ASKED });
    expect(g.claim("s1", "auto-2", GRANT, ON)).toEqual({ ok: true, autonomy: ON });
  });

  it("a run's second claim (the fresh-chat retry) replaces its first", () => {
    const g = createRunEnvGuard();
    expect(g.claim("s1", "r", GRANT, ON)).toEqual({ ok: true, autonomy: ON });
    // The retry lost its grant: it is the only run, so nothing refuses it, and it is not autonomous.
    expect(g.claim("s1", "r", NO_GRANT, NOT_ASKED)).toEqual({ ok: true, autonomy: NOT_ASKED });
    // Its own earlier autonomous claim is gone; its credential claim now holds.
    expect(g.claim("s1", "auto", GRANT, ON)).toEqual({ ok: true, autonomy: YIELDED });
    g.release("s1", "r");
    g.release("s1", "r");
    expect(g.claim("s1", "auto", GRANT, ON)).toEqual({ ok: true, autonomy: ON });
  });

  // The own sign-ins (owner, 2026-11-26): a run whose only credential is an own sign-in (Codex,
  // Antigravity: `ownSignIn`) is not kept apart from runs working without asking, whatever their
  // harness. Every other credential is, exactly as before.
  describe("own sign-ins (ownLoginAutonomy)", () => {
    const OWN: AutonomyDecision = { on: true, reason: null, ownLogin: true };
    /** A Codex or Antigravity run on this space's own sign-in or its saved key. */
    const OWN_REQ = { ...NO_GRANT, ownSignIn: true };
    type Req = Parameters<ReturnType<typeof createRunEnvGuard>["claim"]>[2];
    const kinds: Record<string, [Req, AutonomyDecision]> = {
      "proxied, asks": [GRANT, NOT_ASKED],
      "proxied, autonomous": [GRANT, ON],
      "own sign-in, asks": [OWN_REQ, NOT_ASKED],
      "own sign-in, autonomous": [OWN_REQ, OWN],
      "other credential": [NO_GRANT, NOT_ASKED],
    };
    const STARTS = "starts";
    const REFUSED = "refused";
    const ASKS = "asks as usual";
    // Starting run, active run beside it, what the starting run gets.
    const matrix: [string, string, string][] = [
      ["proxied, asks", "proxied, asks", STARTS],
      ["proxied, asks", "proxied, autonomous", STARTS],
      ["proxied, asks", "own sign-in, asks", STARTS],
      ["proxied, asks", "own sign-in, autonomous", STARTS],
      ["proxied, asks", "other credential", STARTS],
      ["proxied, autonomous", "proxied, asks", STARTS],
      ["proxied, autonomous", "proxied, autonomous", STARTS],
      ["proxied, autonomous", "own sign-in, asks", STARTS],
      ["proxied, autonomous", "own sign-in, autonomous", STARTS],
      ["proxied, autonomous", "other credential", ASKS],
      ["own sign-in, asks", "proxied, asks", STARTS],
      ["own sign-in, asks", "proxied, autonomous", STARTS],
      ["own sign-in, asks", "own sign-in, asks", STARTS],
      ["own sign-in, asks", "own sign-in, autonomous", STARTS],
      ["own sign-in, asks", "other credential", STARTS],
      ["own sign-in, autonomous", "proxied, asks", STARTS],
      ["own sign-in, autonomous", "proxied, autonomous", STARTS],
      ["own sign-in, autonomous", "own sign-in, asks", STARTS],
      ["own sign-in, autonomous", "own sign-in, autonomous", STARTS],
      ["own sign-in, autonomous", "other credential", ASKS],
      ["other credential", "proxied, asks", STARTS],
      ["other credential", "proxied, autonomous", REFUSED],
      ["other credential", "own sign-in, asks", STARTS],
      ["other credential", "own sign-in, autonomous", REFUSED],
      ["other credential", "other credential", STARTS],
    ];

    it.each(matrix)("%s, beside %s: %s", (starting, beside, want) => {
      const g = createRunEnvGuard();
      const [bReq, bGate] = kinds[beside]!;
      const [sReq, sGate] = kinds[starting]!;
      // The run beside keeps what it asked for: it is alone when it claims.
      expect(g.claim("s1", "beside", bReq, bGate)).toEqual({ ok: true, autonomy: bGate });
      const got = g.claim("s1", "starting", sReq, sGate);
      if (want === STARTS) expect(got).toEqual({ ok: true, autonomy: sGate });
      else if (want === ASKS) expect(got).toEqual({ ok: true, autonomy: YIELDED });
      else expect(got).toEqual({ ok: false, why: "autonomous" });
    });

    // Delegation: the parent still works while its child starts. The live case was an Antigravity
    // parent working without asking and a Codex child, refused.
    const harnesses: Record<string, [Req, AutonomyDecision]> = {
      Antigravity: [OWN_REQ, OWN],
      Codex: [OWN_REQ, OWN],
      "Claude Code (proxied)": [GRANT, ON],
    };
    const pairs = Object.keys(harnesses).flatMap((a) =>
      Object.keys(harnesses)
        .filter((b) => b !== a)
        .flatMap((b) => [[a, b, true] as const, [a, b, false] as const]),
    );
    it.each(pairs)("delegation: a %s parent working without asking, a %s child (autonomous: %s) starts as asked", (a, b, auto) => {
      const g = createRunEnvGuard();
      const [pReq, pGate] = harnesses[a]!;
      const [cReq, cGate] = harnesses[b]!;
      const childGate = auto ? cGate : NOT_ASKED;
      expect(g.claim("s1", "parent", pReq, pGate)).toEqual({ ok: true, autonomy: pGate });
      expect(g.claim("s1", "child", cReq, childGate)).toEqual({ ok: true, autonomy: childGate });
      // And the parent's next run beside the child (the reply after the child's answer).
      g.release("s1", "parent");
      expect(g.claim("s1", "parent-2", pReq, pGate)).toEqual({ ok: true, autonomy: pGate });
    });

    it("every other credential stays apart: a raw Claude key, a Cursor key, Codex on a developer's login", () => {
      const others = {
        claudeRaw: NO_GRANT,
        cursor: { ...NO_GRANT },
        codexDevLogin: { ...NO_GRANT, ownSignIn: false },
      };
      for (const [name, req] of Object.entries(others)) {
        const g = createRunEnvGuard();
        expect(g.claim("s1", "agy", OWN_REQ, OWN)).toEqual({ ok: true, autonomy: OWN });
        expect(g.claim("s1", name, req, NOT_ASKED)).toEqual({ ok: false, why: "autonomous" });
        g.release("s1", "agy");
        expect(g.claim("s1", name, req, NOT_ASKED)).toEqual({ ok: true, autonomy: NOT_ASKED });
        // Now it holds that credential: an own-sign-in run gives way to it, as a proxied one does.
        expect(g.claim("s1", "codex", OWN_REQ, OWN)).toEqual({ ok: true, autonomy: YIELDED });
        expect(g.claim("s1", "auto", GRANT, ON)).toEqual({ ok: true, autonomy: YIELDED });
      }
    });

    it("having given way, an own-sign-in run is no credential: a run working without asking may start beside it", () => {
      const g = createRunEnvGuard();
      expect(g.claim("s1", "cursor", NO_GRANT, NOT_ASKED)).toEqual({ ok: true, autonomy: NOT_ASKED });
      expect(g.claim("s1", "codex", OWN_REQ, OWN)).toEqual({ ok: true, autonomy: YIELDED });
      g.release("s1", "cursor");
      expect(g.claim("s1", "auto", GRANT, ON)).toEqual({ ok: true, autonomy: ON });
    });

    it("the exception needs both the gate's own-sign-in yes and the harness's own sign-in", () => {
      const g = createRunEnvGuard();
      // A plain yes without a grant: the credential's win (it asks), own sign-in or not.
      expect(g.claim("s1", "odd", OWN_REQ, ON)).toEqual({ ok: true, autonomy: YIELDED });
      g.release("s1", "odd");
      // The gate's own-sign-in yes, but the harness's sign-in in use is not covered: it asks.
      expect(g.claim("s1", "anon", NO_GRANT, OWN)).toEqual({ ok: true, autonomy: YIELDED });
      // And it holds a guarded credential: a run working without asking yields to it.
      expect(g.claim("s1", "auto", GRANT, ON)).toEqual({ ok: true, autonomy: YIELDED });
    });
  });

  // Two runs start together: each builds its request (awaits in between, as the runner does), then
  // claims. Whatever the order, never both: the second either asks as usual or is refused.
  it.each([
    ["the autonomous run claims first", true],
    ["the credential run claims first", false],
  ])("two starts interleaved: %s", async (_name, autoFirst) => {
    const g = createRunEnvGuard();
    const tick = () => new Promise<void>((r) => setImmediate(r));
    const startAuto = async () => {
      await tick();
      if (!autoFirst) await tick();
      return g.claim("s1", "auto", GRANT, ON);
    };
    const startCursor = async () => {
      await tick();
      if (autoFirst) await tick();
      return g.claim("s1", "cursor", NO_GRANT, NOT_ASKED);
    };
    const [auto, cursor] = await Promise.all([startAuto(), startCursor()]);
    if (autoFirst) {
      expect(auto).toEqual({ ok: true, autonomy: ON });
      expect(cursor).toEqual({ ok: false, why: "autonomous" });
    } else {
      expect(cursor).toEqual({ ok: true, autonomy: NOT_ASKED });
      expect(auto).toEqual({ ok: true, autonomy: YIELDED });
    }
  });
});
