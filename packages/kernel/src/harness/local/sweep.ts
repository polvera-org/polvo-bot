// `sweep`: every process of a run user stopped, as that user (R-08, review N2), and whether one is
// left. The scripts are fixed text; every value reaches them as an argument. Moved from the
// engine's sandbox/slot-scripts.ts and slot-procs.ts, which use them until they go through
// `Launcher.sweep`.
import type { RunAs } from "../../points/harness.js";
import type { SpawnFn } from "./process.js";
import { runBounded } from "./exec.js";
import { dropPrivileges, type LocalBins } from "./privileges.js";

/** The PATH of the scripts: the system folders only. */
const SWEEP_PATH = "/usr/local/bin:/usr/bin:/bin";

/**
 * `left <uid>`: whether a process of that uid other than this shell is left (zombies aside), from
 * /proc, as that uid. The API cannot see other uids' processes on the homelab
 * (ProtectProc=invisible), but a uid sees its own. Builtins only, so the scan forks nothing that
 * would count itself. A status file that vanishes mid-scan is skipped.
 */
const LEFT_FN = [
  "left() {",
  '  for f in /proc/[0-9]*/status; do',
  '    p=${f#/proc/}; p=${p%/status}; [ "$p" = "$$" ] && continue',
  "    z=",
  "    while read -r k a b c d; do",
  "      case $k in",
  '        State:) [ "$a" = Z ] && z=1 ;;',
  '        Uid:) [ -z "$z" ] && { [ "$a" = "$1" ] || [ "$b" = "$1" ] || [ "$c" = "$1" ] || [ "$d" = "$1" ]; } && return 0; break ;;',
  "      esac",
  '    done 2>/dev/null < "$f"',
  "  done",
  "  return 1",
  "}",
  // No /proc to read: nothing can be told, which must never read as "none left".
  "[ -r /proc/self/status ] || exit 3",
].join("\n");
/**
 * Kills every process of the slot's uid, as that uid (R-08), then checks that none is left.
 * `kill -9 -1` reaches every process the caller may signal except itself, so a double fork or
 * `setsid` does not escape it. Its exit status cannot say whether anything was left: the kernel
 * answers success while any other process exists in the PID namespace, signalled or not (found
 * while fixing foundation review M1), so `left` asks /proc. Argument: the uid.
 */
export const KILL_SCRIPT = `${LEFT_FN}
i=0
while [ $i -lt 20 ]; do
  kill -9 -1 2>/dev/null
  left "$1" || exit 0
  i=$((i+1)); sleep 0.1
done
exit 1`;
/**
 * The same, gently first (review N2: a space's run user once its last run has ended): SIGTERM to
 * every process of the uid, up to `$2` tenths of a second for them to go, then KILL_SCRIPT's loop.
 * The grace loop only ever ends early, never the script: SIGKILL is always sent at least once. A
 * process its own uid cannot see (not dumpable, under ProtectProc=invisible) would otherwise
 * ignore SIGTERM, read as "nothing left" and survive a sweep reported as confirmed (re-check 3 M1).
 * Arguments: the uid, the grace in tenths of a second.
 */
export const STOP_SCRIPT = `${LEFT_FN}
kill -15 -1 2>/dev/null
i=0
while [ $i -lt "$2" ]; do
  left "$1" || break
  i=$((i+1)); sleep 0.1
done
i=0
while [ $i -lt 20 ]; do
  kill -9 -1 2>/dev/null
  left "$1" || exit 0
  i=$((i+1)); sleep 0.1
done
exit 1`;
/**
 * Whether any process of the uid is left, asked as that uid (LEFT_FN). A word on stdout, because
 * setpriv failing also exits non-zero, and that must not read as "nothing is left".
 */
export const BUSY_SCRIPT = `${LEFT_FN}
if left "$1"; then echo busy; else echo free; fi`;

/** As root or as the app's own uid, `kill -1` would reach the app itself. */
export function refuseOwnUid(uid: number): void {
  if (!Number.isInteger(uid) || uid <= 0 || uid === process.getuid?.())
    throw new Error("refusing to signal as uid 0 or the API's own uid");
}

/** `script` as `runAs`, through the privilege drop and nothing else: no hold, no `exec`. */
function asUid(
  runAs: RunAs,
  script: string,
  args: string[],
  timeoutMs: number,
  o: { bins: LocalBins; spawnFn?: SpawnFn },
) {
  const cmd = dropPrivileges("/bin/sh", ["-c", script, ...args], runAs, o.bins.setpriv, {
    pythonBin: o.bins.python,
  });
  return runBounded(
    cmd,
    {
      label: `sweep:${runAs.uid}`,
      argv: [cmd.bin, ...cmd.args],
      env: { PATH: SWEEP_PATH },
      cwd: "/",
      as: { kind: "run", runAs },
      timeoutMs,
      killGraceMs: 0,
      stderr: "merge",
      maxOutputBytes: 16 * 1024,
      overflow: "tail",
    },
    o.spawnFn,
  );
}

/**
 * Stops every process of `runAs.uid`, as that uid: with `graceMs` 0 KILL_SCRIPT, else STOP_SCRIPT
 * (SIGTERM, `graceMs` for them to go, then SIGKILL until none is left). True only when none is.
 * Throws for uid 0 and the app's own uid.
 */
export async function sweepUid(
  runAs: RunAs,
  graceMs: number,
  o: { bins: LocalBins; spawnFn?: SpawnFn },
): Promise<boolean> {
  refuseOwnUid(runAs.uid);
  const uid = String(runAs.uid);
  const r =
    graceMs <= 0
      ? await asUid(runAs, KILL_SCRIPT, ["polvo-kill", uid], 30_000, o)
      : await asUid(
          runAs,
          STOP_SCRIPT,
          ["polvo-stop", uid, String(Math.max(0, Math.min(600, Math.ceil(graceMs / 100))))],
          graceMs + 30_000,
          o,
        );
  return r.code === 0;
}

/**
 * True while any process runs as `uid`, asked as that uid (BUSY_SCRIPT), so it holds where the
 * app cannot see other uids' processes (the homelab unit's ProtectProc=invisible). Rejects when
 * it cannot tell: setpriv refused, or the answer was not one of the two words. Diagnostics and
 * tests only: under hidepid a non-dumpable process is hidden even from its own uid, so `false` is
 * no proof (re-check R2). To clear a uid, `sweep`; its signal reaches such a process.
 */
export async function uidBusy(
  uid: number,
  o: { bins: LocalBins; spawnFn?: SpawnFn },
): Promise<boolean> {
  refuseOwnUid(uid);
  const r = await asUid({ uid, gid: uid }, BUSY_SCRIPT, ["polvo-busy", String(uid)], 30_000, o);
  const word = Buffer.from(r.stdout).toString("utf8").trim();
  if (r.code === 0 && word === "busy") return true;
  if (r.code === 0 && word === "free") return false;
  throw new Error(
    `could not tell whether uid ${uid} runs a process: ${word.slice(0, 160) || `exit ${r.code}`}`,
  );
}
