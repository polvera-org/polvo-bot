// Review N2: a process that outlives its run (a `setsid` child escapes the harness's process group)
// must not carry a credential across to an autonomous run, or the other way round. The guard counts
// every run of a space from `enter` to `release`; when the count drops to zero it sweeps the space's
// run user, and a claim that would mix the two kinds in time needs that sweep to have confirmed an
// empty user. These tests never signal a process they did not start: the "run user's processes"
// are a fake process table, and on Linux the real `setsid` process in it is one the test spawned.
import { execFile, execFileSync, spawnSync, type ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { addRunUserHold } from "@polvo/kernel/harness";
import { createFakeLauncher, withRunUser } from "@polvo/kernel/testing";

import { killUidProcesses, stopUidProcesses } from "../../src/sandbox/index.js";
import {
  AUTONOMY_UNSWEPT,
  AUTONOMY_YIELDS,
  SPACE_BUSY_REFUSED,
  createRunEnvGuard,
  credentialRefusedUnswept,
  refusedMessage,
  sweepableUid,
  type AutonomyDecision,
  type SpaceUserSweep,
} from "../../src/runs/autonomy.js";

const ENGINE_UID = process.getuid?.() ?? 1000;
const POOL = { first: 61000, last: 61099 };
const S1 = { uid: 61001, gid: 61001 };
const S2 = { uid: 61002, gid: 61002 };

const GRANT = { modelProxy: { url: "http://127.0.0.1:4423", token: "polvo-run-not-a-real-token" } };
const NO_GRANT = { modelProxy: null };
const ON: AutonomyDecision = { on: true, reason: null };
const NOT_ASKED: AutonomyDecision = { on: false, reason: null };
const UNSWEPT: AutonomyDecision = { on: false, reason: AUTONOMY_UNSWEPT };

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};
const waitGone = async (pid: number, ms: number): Promise<boolean> => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return !alive(pid);
};

/**
 * A fake process table: the pids the test says belong to each uid. `stop` signals only those, and
 * only pids this test spawned (`spawned`), never anything else.
 */
function processTable(
  o: { fail?: boolean | "throw"; until?: () => Promise<void> | undefined } = {},
) {
  const table = new Map<number, Set<number>>();
  const spawned = new Set<number>();
  const calls: number[] = [];
  const add = (uid: number, pid: number, real: boolean) => {
    if (real) spawned.add(pid);
    const pids = table.get(uid) ?? new Set<number>();
    pids.add(pid);
    table.set(uid, pids);
  };
  const left = (uid: number) =>
    [...(table.get(uid) ?? [])].filter((p) => (spawned.has(p) ? alive(p) : true));
  const sweep: SpaceUserSweep = {
    engineUid: ENGINE_UID,
    pool: POOL,
    async stop(uid) {
      calls.push(uid);
      // A sweep in progress: it ends when the test says, however slow the machine.
      await o.until?.();
      if (o.fail === "throw") throw new Error("setpriv: not permitted");
      if (o.fail) return false;
      for (const pid of table.get(uid) ?? []) {
        if (!spawned.has(pid)) continue;
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          /* gone */
        }
      }
      for (const pid of table.get(uid) ?? [])
        if (spawned.has(pid) && !(await waitGone(pid, 1000))) process.kill(pid, "SIGKILL");
      for (const pid of [...(table.get(uid) ?? [])]) {
        // A fake pid (not spawned here) is never signalled, so it stays "left".
        if (spawned.has(pid) && (await waitGone(pid, 1000))) table.get(uid)!.delete(pid);
      }
      return left(uid).length === 0;
    },
  };
  return { table, sweep, calls, add, left };
}

/** A promise the test resolves. */
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((r) => (open = r));
  return { promise, open };
}

/** A `setsid` process the test starts and owns; its parent shell exits at once, like an escape. */
const hasSetsid =
  process.platform === "linux" && spawnSync("sh", ["-c", "command -v setsid"]).status === 0;
const started: number[] = [];
function startEscaped(): number {
  const out = execFileSync("sh", ["-c", "setsid sleep 300 >/dev/null 2>&1 </dev/null & echo $!"], {
    encoding: "utf8",
  });
  const pid = Number(out.trim());
  if (!Number.isInteger(pid) || pid <= 1) throw new Error(`no pid: ${out}`);
  started.push(pid);
  return pid;
}
afterEach(() => {
  // Only what this file started, and only if it is still there.
  for (const pid of started.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* gone */
    }
  }
});

describe("the sweep of a space's run user (review N2)", () => {
  it.skipIf(!hasSetsid)(
    "a setsid-detached process of the run user is gone after the last run ends",
    async () => {
      const t = processTable();
      const g = createRunEnvGuard({ sweep: t.sweep });
      await g.enter("s1", "r1", S1);
      expect(g.claim("s1", "r1", { ...GRANT, runAs: S1 }, ON)).toEqual({ ok: true, autonomy: ON });
      const pid = startEscaped();
      t.add(S1.uid, pid, true);
      expect(alive(pid)).toBe(true);
      g.release("s1", "r1");
      await g.settled("s1");
      expect(await waitGone(pid, 3000)).toBe(true);
      // The boot sweep at `enter` and the sweep at the end: the space's own uid, nothing else.
      expect(t.calls).toEqual([S1.uid, S1.uid]);
    },
  );

  it("the last run ending sweeps (fake process table)", async () => {
    const t = processTable();
    const g = createRunEnvGuard({ sweep: t.sweep });
    await g.enter("s1", "r1", S1);
    g.claim("s1", "r1", { ...GRANT, runAs: S1 }, ON);
    t.table.set(S1.uid, new Set([424242]));
    // A fake pid is never signalled: it is "left", so the sweep cannot confirm an empty user.
    g.release("s1", "r1");
    await g.settled("s1");
    expect(t.left(S1.uid)).toEqual([424242]);
    await g.enter("s1", "r2", S1);
    expect(g.claim("s1", "r2", { ...GRANT, runAs: S1 }, ON)).toEqual({
      ok: true,
      autonomy: UNSWEPT,
    });
  });

  it.skipIf(!hasSetsid)(
    "with two runs in a space, the first ending does not stop the second's processes",
    async () => {
      const t = processTable();
      const g = createRunEnvGuard({ sweep: t.sweep });
      await g.enter("s1", "r1", S1);
      await g.enter("s1", "r2", S1);
      g.claim("s1", "r1", { ...GRANT, runAs: S1 }, NOT_ASKED);
      g.claim("s1", "r2", { ...GRANT, runAs: S1 }, NOT_ASKED);
      const pid = startEscaped();
      t.add(S1.uid, pid, true);
      const before = t.calls.length;
      g.release("s1", "r1");
      await g.settled("s1");
      expect(t.calls.length).toBe(before);
      expect(alive(pid)).toBe(true);
      g.release("s1", "r2");
      await g.settled("s1");
      expect(await waitGone(pid, 3000)).toBe(true);
      expect(t.calls.slice(before)).toEqual([S1.uid]);
    },
  );

  it("with two runs in a space, the first ending sweeps nothing (any platform)", async () => {
    const t = processTable();
    const g = createRunEnvGuard({ sweep: t.sweep });
    await g.enter("s1", "r1", S1);
    await g.enter("s1", "r2", S1);
    const before = t.calls.length;
    g.release("s1", "r1");
    await g.settled("s1");
    expect(t.calls.length).toBe(before);
    g.release("s1", "r2");
    await g.settled("s1");
    expect(t.calls.slice(before)).toEqual([S1.uid]);
  });

  it("another space's uid and the engine's own uid are never swept", async () => {
    expect(sweepableUid(S1.uid, { engineUid: ENGINE_UID, pool: POOL })).toBe(true);
    for (const uid of [0, -1, 1.5, ENGINE_UID, POOL.first - 1, POOL.last + 1])
      expect(sweepableUid(uid, { engineUid: ENGINE_UID, pool: POOL })).toBe(false);
    expect(sweepableUid(S1.uid, { engineUid: ENGINE_UID, pool: POOL }, new Set([S1.uid]))).toBe(
      false,
    );
    expect(sweepableUid(S1.uid, { engineUid: null, pool: POOL })).toBe(false);
    expect(sweepableUid(S1.uid, { engineUid: ENGINE_UID, pool: null })).toBe(false);
    expect(sweepableUid(S1.uid, null)).toBe(false);

    const t = processTable();
    const g = createRunEnvGuard({ sweep: t.sweep });
    // Two spaces: each one's end sweeps its own uid only.
    await g.enter("s1", "a", S1);
    await g.enter("s2", "b", S2);
    const before = t.calls.length;
    g.release("s1", "a");
    await g.settled("s1");
    expect(t.calls.slice(before)).toEqual([S1.uid]);
    g.release("s2", "b");
    await g.settled("s2");
    expect(t.calls.slice(before)).toEqual([S1.uid, S2.uid]);

    // A space whose run user is the engine's own, root, or outside the pool: never signalled.
    for (const [space, uid] of [
      ["engine", ENGINE_UID],
      ["root", 0],
      ["outside", 1234],
    ] as const) {
      const n = t.calls.length;
      await g.enter(space, "r", { uid, gid: uid });
      g.release(space, "r");
      await g.settled(space);
      expect(await g.sweepIdle(space, { uid, gid: uid })).toBe(false);
      expect(t.calls.length).toBe(n);
    }
    // A third space given s1's uid: s1's user is never swept for it.
    const n = t.calls.length;
    await g.enter("s3", "r", S1);
    g.release("s3", "r");
    await g.settled("s3");
    expect(t.calls.length).toBe(n);
    expect(t.calls).not.toContain(ENGINE_UID);
    expect(t.calls).not.toContain(0);
  });

  it("boot: sweepIdle sweeps each space's run user before any run, and then autonomy may hold", async () => {
    const t = processTable();
    const g = createRunEnvGuard({ sweep: t.sweep });
    expect(await g.sweepIdle("s1", S1)).toBe(true);
    expect(await g.sweepIdle("s2", S2)).toBe(true);
    expect(t.calls).toEqual([S1.uid, S2.uid]);
    // Confirmed empty: the first run's `enter` does not sweep again, and it may work without asking.
    await g.enter("s1", "r1", S1);
    expect(t.calls).toEqual([S1.uid, S2.uid]);
    expect(g.claim("s1", "r1", { ...GRANT, runAs: S1 }, ON)).toEqual({ ok: true, autonomy: ON });
    // Runs are active: no boot sweep under them.
    expect(await g.sweepIdle("s1", S1)).toBe(false);
    expect(t.calls).toEqual([S1.uid, S2.uid]);
  });

  it("a space never swept in this process is unknown: autonomy off, a credential run refused", () => {
    const g = createRunEnvGuard({ sweep: processTable().sweep });
    // Claimed without `enter` (nothing swept it): what ran before a restart is unknown.
    expect(g.claim("s1", "auto", { ...GRANT, runAs: S1 }, ON)).toEqual({
      ok: true,
      autonomy: UNSWEPT,
    });
    expect(g.claim("s1", "cursor", { ...NO_GRANT, runAs: S1 }, NOT_ASKED)).toEqual({
      ok: false,
      why: "unswept",
    });
  });

  it.each([
    ["answers false", true],
    ["throws", "throw"],
  ] as const)("a sweep that %s fails closed, in plain words", async (_name, fail) => {
    const t = processTable({ fail });
    const reasons: string[] = [];
    const g = createRunEnvGuard({
      sweep: t.sweep,
      onUnswept: (_s, uid) => reasons.push(String(uid)),
    });
    await g.enter("s1", "auto", S1);
    // The sweep at `enter` failed: this autonomous run asks as usual.
    expect(g.claim("s1", "auto", { ...GRANT, runAs: S1 }, ON)).toEqual({
      ok: true,
      autonomy: UNSWEPT,
    });
    expect(`Asks as usual: ${AUTONOMY_UNSWEPT}`).toBe(
      "Asks as usual: polvo has not confirmed that no process is left from an earlier run in this space, and such a process could hold a harness's sign-in or key. This run asks as usual; once every run in this space has ended, polvo stops what is left and the next one can work without asking.",
    );
    g.release("s1", "auto");
    await g.settled("s1");
    // Unknown since the restart, never confirmed: a credential run is refused, with why.
    await g.enter("s1", "cursor", S1);
    expect(g.claim("s1", "cursor", { ...NO_GRANT, runAs: S1 }, NOT_ASKED)).toEqual({
      ok: false,
      why: "unswept",
    });
    expect(refusedMessage("unswept", "Cursor")).toBe(credentialRefusedUnswept("Cursor"));
    expect(credentialRefusedUnswept("Cursor")).toBe(
      "Not started: this Cursor run would have its sign-in or key in its environment, and a run in this space worked without asking earlier. polvo has not confirmed that it left no process behind that could read it. Nothing was started. Send it again once every run in this space has ended.",
    );
    g.release("s1", "cursor");
    await g.settled("s1");
    expect(reasons.length).toBeGreaterThan(0);
    expect(reasons.every((r) => r === String(S1.uid))).toBe(true);
  });

  it("after an autonomous run, a credential run waits for a confirmed sweep; a failed one refuses it", async () => {
    let fail = false;
    const t = processTable();
    const g = createRunEnvGuard({
      sweep: { ...t.sweep, stop: (uid) => (fail ? Promise.resolve(false) : t.sweep.stop(uid)) },
    });
    await g.enter("s1", "auto", S1);
    expect(g.claim("s1", "auto", { ...GRANT, runAs: S1 }, ON)).toEqual({ ok: true, autonomy: ON });
    fail = true;
    g.release("s1", "auto");
    await g.settled("s1");
    // The sweep at `enter` is tried again for this run, and fails again: refused.
    await g.enter("s1", "cursor", S1);
    expect(g.claim("s1", "cursor", { ...NO_GRANT, runAs: S1 }, NOT_ASKED)).toEqual({
      ok: false,
      why: "unswept",
    });
    g.release("s1", "cursor");
    await g.settled("s1");
    // Once a sweep confirms the user empty, the credential run starts.
    fail = false;
    await g.enter("s1", "cursor-2", S1);
    expect(g.claim("s1", "cursor-2", { ...NO_GRANT, runAs: S1 }, NOT_ASKED)).toEqual({
      ok: true,
      autonomy: NOT_ASKED,
    });
  });

  // The own sign-ins (owner, 2026-11-26): a run whose only credential is an own sign-in (Codex,
  // Antigravity) is not looked at in the history either; every other credential still is.
  describe("own sign-ins since the last confirmed sweep", () => {
    const OWN: AutonomyDecision = { on: true, reason: null, ownLogin: true };
    const codex = { ...NO_GRANT, ownSignIn: true, runAs: S1 };
    const agy = { ...NO_GRANT, ownSignIn: true, runAs: S1 };
    const cursor = { ...NO_GRANT, runAs: S1 };

    it("delegation: Antigravity, Codex and a proxied Claude working without asking, side by side and one after another", async () => {
      const t = processTable();
      const g = createRunEnvGuard({ sweep: t.sweep });
      expect(await g.sweepIdle("s1", S1)).toBe(true);
      await g.enter("s1", "agy", S1);
      expect(g.claim("s1", "agy", agy, OWN)).toEqual({ ok: true, autonomy: OWN });
      // Its child on Codex, then Codex's own child on Claude, while the parents still work.
      await g.enter("s1", "codex", S1);
      expect(g.claim("s1", "codex", codex, OWN)).toEqual({ ok: true, autonomy: OWN });
      await g.enter("s1", "claude", S1);
      expect(g.claim("s1", "claude", { ...GRANT, runAs: S1 }, ON)).toEqual({ ok: true, autonomy: ON });
      // One ends beside the others (no sweep): its sign-in is no credential the next one waits on.
      g.release("s1", "codex");
      await g.enter("s1", "codex-2", S1);
      expect(g.claim("s1", "codex-2", codex, NOT_ASKED)).toEqual({ ok: true, autonomy: NOT_ASKED });
      g.release("s1", "agy");
      g.release("s1", "claude");
      await g.enter("s1", "auto", S1);
      expect(g.claim("s1", "auto", { ...GRANT, runAs: S1 }, ON)).toEqual({ ok: true, autonomy: ON });
      // Codex's run keeps the space from a sweep. A Cursor run still waits for one: runs worked
      // without asking since the last.
      g.release("s1", "auto");
      await g.enter("s1", "cursor", S1);
      expect(g.claim("s1", "cursor", cursor, NOT_ASKED)).toEqual({ ok: false, why: "unswept" });
    });

    it("an own-sign-in run that asks starts whatever ran before; one working without asking still needs a confirmed user", async () => {
      // Never swept in this process (a restart): anything may have run.
      const g = createRunEnvGuard({ sweep: processTable({ fail: true }).sweep });
      await g.enter("s1", "codex", S1);
      expect(g.claim("s1", "codex", codex, NOT_ASKED)).toEqual({ ok: true, autonomy: NOT_ASKED });
      await g.enter("s1", "agy", S1);
      expect(g.claim("s1", "agy", agy, OWN)).toEqual({ ok: true, autonomy: UNSWEPT });
      // Unswept, the protected credential is refused as before.
      await g.enter("s1", "cursor", S1);
      expect(g.claim("s1", "cursor", cursor, NOT_ASKED)).toEqual({ ok: false, why: "unswept" });
    });

    it("after an own-sign-in run working without asking, another credential waits for a confirmed sweep", async () => {
      let fail = false;
      const t = processTable();
      const g = createRunEnvGuard({
        sweep: { ...t.sweep, stop: (uid) => (fail ? Promise.resolve(false) : t.sweep.stop(uid)) },
      });
      await g.enter("s1", "codex", S1);
      expect(g.claim("s1", "codex", codex, OWN)).toEqual({ ok: true, autonomy: OWN });
      fail = true;
      g.release("s1", "codex");
      await g.settled("s1");
      await g.enter("s1", "cursor", S1);
      expect(g.claim("s1", "cursor", cursor, NOT_ASKED)).toEqual({ ok: false, why: "unswept" });
      g.release("s1", "cursor");
      await g.settled("s1");
      fail = false;
      await g.enter("s1", "cursor-2", S1);
      expect(g.claim("s1", "cursor-2", cursor, NOT_ASKED)).toEqual({ ok: true, autonomy: NOT_ASKED });
    });

    it("after another credential, an own-sign-in run working without asking waits for a confirmed sweep", async () => {
      const t = processTable();
      const g = createRunEnvGuard({ sweep: t.sweep });
      expect(await g.sweepIdle("s1", S1)).toBe(true);
      await g.enter("s1", "cursor", S1);
      expect(g.claim("s1", "cursor", cursor, NOT_ASKED)).toEqual({ ok: true, autonomy: NOT_ASKED });
      g.release("s1", "cursor");
      // A failed sweep after Cursor: its leftovers may be there, so the Codex run asks.
      t.add(S1.uid, 999_999, false);
      await g.settled("s1");
      await g.enter("s1", "c1", S1);
      expect(g.claim("s1", "c1", codex, OWN)).toEqual({ ok: true, autonomy: UNSWEPT });
    });
  });

  it("a credential run that ends beside another run leaves autonomy off until the space is swept", async () => {
    const t = processTable();
    const g = createRunEnvGuard({ sweep: t.sweep });
    await g.enter("s1", "cursor", S1);
    await g.enter("s1", "other", S1);
    g.claim("s1", "cursor", { ...NO_GRANT, runAs: S1 }, NOT_ASKED);
    g.claim("s1", "other", { ...GRANT, runAs: S1 }, NOT_ASKED);
    g.release("s1", "cursor");
    // What the credential run left may still be there: the other run kept the space from a sweep.
    await g.enter("s1", "auto", S1);
    expect(g.claim("s1", "auto", { ...GRANT, runAs: S1 }, ON)).toEqual({
      ok: true,
      autonomy: UNSWEPT,
    });
    g.release("s1", "other");
    g.release("s1", "auto");
    await g.settled("s1");
    await g.enter("s1", "auto-2", S1);
    expect(g.claim("s1", "auto-2", { ...GRANT, runAs: S1 }, ON)).toEqual({
      ok: true,
      autonomy: ON,
    });
    // And the reverse: an autonomous run that ends beside another run refuses a credential run.
    await g.enter("s1", "other-2", S1);
    g.claim("s1", "other-2", { ...GRANT, runAs: S1 }, NOT_ASKED);
    g.release("s1", "auto-2");
    await g.enter("s1", "cursor-2", S1);
    expect(g.claim("s1", "cursor-2", { ...NO_GRANT, runAs: S1 }, NOT_ASKED)).toEqual({
      ok: false,
      why: "unswept",
    });
    expect(AUTONOMY_YIELDS).not.toBe(AUTONOMY_UNSWEPT);
  });

  it("a run waits for a sweep in progress; a claim that never entered is refused while it runs", async () => {
    // Only the sweep after r1 is held: the one before r1 runs through.
    let sweeping: ReturnType<typeof gate> | null = null;
    const t = processTable({ until: () => sweeping?.promise });
    const g = createRunEnvGuard({ sweep: t.sweep });
    await g.enter("s1", "r1", S1);
    sweeping = gate();
    g.release("s1", "r1");
    // The sweep runs now. A claim from outside `enter` cannot be counted under it.
    expect(g.claim("s1", "x", { ...GRANT, runAs: S1 }, NOT_ASKED)).toEqual({
      ok: false,
      why: "busy",
    });
    expect(refusedMessage("busy", "Claude Code")).toBe(SPACE_BUSY_REFUSED);
    let entered = false;
    const entering = g.enter("s1", "r2", S1).then(() => {
      entered = true;
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(entered).toBe(false);
    sweeping.open();
    await entering;
    expect(entered).toBe(true);
    expect(g.claim("s1", "r2", { ...GRANT, runAs: S1 }, ON)).toEqual({ ok: true, autonomy: ON });
  });

  it("the runner's sweep is the launcher's: the space's uid as a run identity, with the run's grace", async () => {
    // As runs/runner.ts wires it, through a fake launcher whose sweep answers what the test says.
    let confirmed = false;
    const launcher = createFakeLauncher({ sweep: () => confirmed });
    const g = createRunEnvGuard({
      sweep: {
        stop: (uid) => stopUidProcesses(uid, { graceMs: 300 }, launcher),
        engineUid: ENGINE_UID,
        pool: POOL,
      },
    });
    await g.enter("s1", "r1", S1);
    g.claim("s1", "r1", { ...GRANT, runAs: S1 }, ON);
    g.release("s1", "r1");
    await g.settled("s1");
    expect(launcher.calls).toEqual([
      { kind: "sweep", as: { kind: "run", runAs: S1 }, graceMs: 300 },
      { kind: "sweep", as: { kind: "run", runAs: S1 }, graceMs: 300 },
    ]);
    // Not confirmed by the launcher: the next autonomous run asks as usual.
    await g.enter("s1", "r2", S1);
    expect(g.claim("s1", "r2", { ...GRANT, runAs: S1 }, ON)).toEqual({ ok: true, autonomy: UNSWEPT });
    g.release("s1", "r2");
    await g.settled("s1");
    confirmed = true;
    await g.enter("s1", "r3", S1);
    expect(g.claim("s1", "r3", { ...GRANT, runAs: S1 }, ON)).toEqual({ ok: true, autonomy: ON });
    // A slot or a deleted space's user: the same sweep with no grace.
    expect(await killUidProcesses(S2.uid, launcher)).toBe(true);
    expect(launcher.calls.at(-1)).toEqual({ kind: "sweep", as: { kind: "run", runAs: S2 }, graceMs: 0 });
  });

  it("without a run user (development), nothing is ever swept and the N1 rules stand", async () => {
    const t = processTable();
    const g = createRunEnvGuard({ sweep: t.sweep });
    await g.enter("s1", "auto", null);
    expect(g.claim("s1", "auto", GRANT, ON)).toEqual({ ok: true, autonomy: ON });
    expect(g.claim("s1", "cursor", NO_GRANT, NOT_ASKED)).toEqual({ ok: false, why: "autonomous" });
    g.release("s1", "auto");
    await g.settled("s1");
    await g.enter("s1", "cursor", null);
    expect(g.claim("s1", "cursor", NO_GRANT, NOT_ASKED)).toEqual({ ok: true, autonomy: NOT_ASKED });
    g.release("s1", "cursor");
    await g.settled("s1");
    expect(await g.sweepIdle("s1", null)).toBe(false);
    expect(t.calls).toEqual([]);
  });
});

// polvo's own tasks as the run user (a git call, a folder removed as the run user, a check, a
// probe) hold that user, so the sweep waits for them; they never change a claim.
describe("polvo's own tasks as the run user hold off the sweep (review N2)", () => {
  it("a helper task running as the space user is not stopped when the last run ends, and the sweep runs once it exits", async () => {
    const t = processTable();
    const g = createRunEnvGuard({ sweep: t.sweep });
    // As the runner registers it; every spawn site holds through `holdRunUser`/`withRunUser`.
    const drop = addRunUserHold((runAs) => g.hold(runAs));
    try {
      await g.enter("s1", "r1", S1);
      g.claim("s1", "r1", { ...GRANT, runAs: S1 }, NOT_ASKED);
      const before = t.calls.length;
      // A real process the test starts, held as the space's run user from before it spawns. It
      // runs until the test closes its stdin (not a timed sleep a loaded machine could outrun).
      let exited = false;
      let child!: ChildProcess;
      const running = gate();
      const helper = withRunUser(
        S1,
        () =>
          new Promise<void>((resolve, reject) => {
            child = execFile("/bin/cat", [], (err) =>
              err ? reject(new Error(err.message)) : resolve(),
            );
            running.open();
          }),
      ).then(() => {
        exited = true;
      });
      await running.promise;
      g.release("s1", "r1");
      await new Promise((r) => setTimeout(r, 50));
      // The last run ended while the helper ran: no sweep yet.
      expect(t.calls.length).toBe(before);
      expect(exited).toBe(false);
      child.stdin!.end();
      await helper;
      await g.settled("s1");
      // It exited on its own, and then the sweep ran, once.
      expect(t.calls.slice(before)).toEqual([S1.uid]);
    } finally {
      drop();
    }
  });

  it("a hold taken while a sweep runs waits for the sweep, so the sweep never stops it", async () => {
    // Only the sweep after r1 is held: the one before r1 runs through.
    let sweeping: ReturnType<typeof gate> | null = null;
    const t = processTable({ until: () => sweeping?.promise });
    const g = createRunEnvGuard({ sweep: t.sweep });
    await g.enter("s1", "r1", S1);
    sweeping = gate();
    g.release("s1", "r1");
    let held = false;
    const holding = g.hold(S1).then((release) => {
      held = true;
      return release;
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(held).toBe(false);
    sweeping.open();
    const release = await holding;
    expect(held).toBe(true);
    release();
    release();
  });

  it("a helper task does not block or downgrade an autonomous claim", async () => {
    const t = processTable();
    const g = createRunEnvGuard({ sweep: t.sweep, holdWaitMs: 20_000 });
    expect(await g.sweepIdle("s1", S1)).toBe(true);
    const release = await g.hold(S1);
    try {
      const started = Date.now();
      await g.enter("s1", "auto", S1);
      // Not held up to the hold wait (20 s); loose for a loaded machine.
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(g.claim("s1", "auto", { ...GRANT, runAs: S1 }, ON)).toEqual({
        ok: true,
        autonomy: ON,
      });
      // Nor a credential run's refusal or start: holds change no claim.
      g.release("s1", "auto");
    } finally {
      release();
    }
    await g.settled("s1");
    const g2 = createRunEnvGuard({ sweep: processTable().sweep });
    expect(await g2.sweepIdle("s1", S1)).toBe(true);
    const r2 = await g2.hold(S1);
    await g2.enter("s1", "cursor", S1);
    expect(g2.claim("s1", "cursor", { ...NO_GRANT, runAs: S1 }, NOT_ASKED)).toEqual({
      ok: true,
      autonomy: NOT_ASKED,
    });
    r2();
  });

  it("a run that starts while the due sweep waits on a helper waits for it, then the sweep", async () => {
    const t = processTable();
    const g = createRunEnvGuard({ sweep: t.sweep, holdWaitMs: 5_000 });
    await g.enter("s1", "r1", S1);
    const release = await g.hold(S1);
    g.release("s1", "r1");
    const before = t.calls.length;
    let entered = false;
    const entering = g.enter("s1", "r2", S1).then(() => {
      entered = true;
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(entered).toBe(false);
    expect(t.calls.length).toBe(before);
    release();
    await entering;
    expect(t.calls.slice(before)).toEqual([S1.uid]);
    expect(g.claim("s1", "r2", { ...GRANT, runAs: S1 }, ON)).toEqual({ ok: true, autonomy: ON });
  });

  it("a helper that outlasts the wait: the run starts without the sweep, and fails closed", async () => {
    const t = processTable();
    const g = createRunEnvGuard({ sweep: t.sweep, holdWaitMs: 50 });
    await g.enter("s1", "r1", S1);
    g.claim("s1", "r1", { ...GRANT, runAs: S1 }, ON);
    const release = await g.hold(S1);
    g.release("s1", "r1");
    const before = t.calls.length;
    await g.enter("s1", "r2", S1);
    expect(t.calls.length).toBe(before);
    expect(g.claim("s1", "r2", { ...GRANT, runAs: S1 }, ON)).toEqual({
      ok: true,
      autonomy: UNSWEPT,
    });
    release();
  });

  it("boot: the sweep comes before the first helper task, and never under one already holding", async () => {
    const t = processTable();
    const order: string[] = [];
    const g = createRunEnvGuard({
      sweep: {
        ...t.sweep,
        stop: async (uid) => {
          order.push("sweep");
          await new Promise((r) => setTimeout(r, 50));
          return t.sweep.stop(uid);
        },
      },
    });
    // The boot sweep starts; a task scheduled meanwhile waits for it.
    const boot = g.sweepIdle("s1", S1);
    const task = g.hold(S1).then((release) => {
      order.push("task");
      release();
    });
    expect(await boot).toBe(true);
    await task;
    expect(order).toEqual(["sweep", "task"]);

    // A space whose user is already held at boot: not swept under the task, swept after it.
    const release = await g.hold(S2);
    expect(await g.sweepIdle("s2", S2)).toBe(false);
    expect(order).toEqual(["sweep", "task"]);
    release();
    await g.settled("s2");
    expect(order).toEqual(["sweep", "task", "sweep"]);
  });
});
