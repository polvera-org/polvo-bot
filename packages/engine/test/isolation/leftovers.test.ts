// What a run leaves behind, for real (#295, review N2): an agent that runs its tools in its own
// process (`crabagent acp --host-sandbox`) stops its command's process group on a cancel and its
// background programs when its session closes, but a program that called `setsid` escapes the
// group, and a crabagent killed with SIGKILL stops nothing. Under POLVO_ISOLATION=users the
// engine's guard sweeps the space's run user once its last run ends (runs/autonomy.ts, wired as
// runs/runner.ts wires it), and that sweep must reach such a process. Inside the workspace
// container only (support.ts).
import { currentLauncher } from "@polvo/kernel/harness";
import { afterAll, describe, expect, it } from "vitest";

import { createRunEnvGuard } from "../../src/runs/autonomy.js";
import { stopUidProcesses } from "../../src/sandbox/index.js";
import { IN_CONTAINER, LEFTOVER, shAs } from "./support.js";

/** True while `pid` exists: another uid's process answers EPERM, a gone one ESRCH. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * True once `pid` is gone. A process the sweep killed is an orphan the container's init reaps
 * (compose `init: true`); until then it is a zombie, which `kill(pid, 0)` still finds.
 */
async function gone(pid: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (alive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  return !alive(pid);
}

/**
 * As the run user: a program that leaves its session (`setsid`), then the agent that started it
 * killed with SIGKILL, as crabagent would be. Returns the program's pid.
 *
 * The agent is killed only once the program has its own session (field 6 of /proc/<pid>/stat is
 * its own pid): until `setsid` has run, the forked child is still in the agent's process group,
 * and the launcher's kill of that group when the agent ends (local/exec.ts) would take it too. A
 * real agent's leftover was started long before. At most 5 s; past it the shell exits 4 and the
 * checks below fail.
 */
async function leaveBehind(): Promise<number> {
  const r = await shAs(
    LEFTOVER,
    [
      'setsid sh -c "exec sleep 300" </dev/null >/dev/null 2>&1 &',
      'p=$!; i=0',
      'while read -r _ _ _ _ _ sid _ < "/proc/$p/stat" && [ "$sid" != "$p" ]; do',
      '  i=$((i + 1)); [ "$i" -lt 500 ] || exit 4; sleep 0.01',
      'done',
      'echo "$p"; kill -9 "$$"',
    ].join("\n"),
  );
  expect(r.ok).toBe(false);
  const pid = Number(r.stdout.trim());
  expect(Number.isInteger(pid) && pid > 1, r.stdout).toBe(true);
  return pid;
}

describe.skipIf(!IN_CONTAINER)("isolation: what a run leaves behind (#295)", () => {
  const pids: number[] = [];
  afterAll(async () => {
    // Whatever a failed test left: the uid is this file's alone (support.ts).
    if (pids.some(alive)) await stopUidProcesses(LEFTOVER.uid, { graceMs: 0 });
  });

  it("a setsid program outlives its agent's SIGKILL, and the space's sweep at the last run's end stops it", async () => {
    // As runs/runner.ts wires the guard under users isolation.
    const guard = createRunEnvGuard({
      sweep: {
        stop: (uid) => stopUidProcesses(uid, { graceMs: 300 }, currentLauncher()),
        engineUid: process.getuid!(),
        pool: { first: LEFTOVER.uid, last: LEFTOVER.uid },
      },
    });
    const grant = {
      modelProxy: { url: "http://127.0.0.1:4423", token: "polvo-run-not-a-real-token" },
    };
    await guard.enter("s1", "r1", LEFTOVER);
    expect(
      guard.claim("s1", "r1", { ...grant, runAs: LEFTOVER }, { on: false, reason: null }).ok,
    ).toBe(true);

    const pid = await leaveBehind();
    pids.push(pid);
    // The agent is gone; its program is not: nothing in the agent's process group reaches it.
    await new Promise((r) => setTimeout(r, 200));
    expect(alive(pid)).toBe(true);

    guard.release("s1", "r1");
    await guard.settled("s1");
    expect(await gone(pid, 5000)).toBe(true);
    // Confirmed empty: the next run that works without asking may.
    await guard.enter("s1", "r2", LEFTOVER);
    expect(
      guard.claim("s1", "r2", { ...grant, runAs: LEFTOVER }, { on: true, reason: null }),
    ).toEqual({
      ok: true,
      autonomy: { on: true, reason: null },
    });
    guard.release("s1", "r2");
    await guard.settled("s1");
  });
});
