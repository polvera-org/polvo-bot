// The local launcher: every process polvo starts on this host, as the app or as a run user. The
// only code that imports node:child_process (lint rule `polvo/no-spawn`). On macOS `runAs` is
// always null and none of the wrappers below run.
//
// How a spec maps here:
// - `as: host`, or `run` with no run user: the app's own user, no wrapper.
// - `as: run` with a run user: `setpriv … -- python3 NO_USERNS -- [prlimit …] [choom -n 800] argv`.
// - `limits`: prlimit, inside the drop. `oomVictim`: choom, innermost, only with a run user.
// - `folders`, `network`: checked for shape, not enforced. File modes and one uid per space are
//   the wall for files; deploy/workspace/polvo.nft gives each pool uid the three proxies and
//   nothing else, whatever the spec says.
// - `exec` with a run user holds that user (holds.ts) until the tree is gone; `spawn` never
//   holds: it is the run the engine's guard counts.
import type {
  ExecOutcome,
  ExecSpec,
  LaunchHandle,
  LaunchIdentity,
  LaunchSpec,
  Launcher,
  LauncherCapabilities,
  ReapResult,
} from "../launcher.js";
import { LauncherError } from "../launcher.js";
import { checkLaunchSpec } from "../launch-spec.js";
import { eventQueue } from "../queue.js";
import { runBounded } from "./exec.js";
import { holdRunUser } from "./holds.js";
import {
  LOCAL_BINS,
  RUN_OOM_SCORE,
  dropPrivileges,
  withOomScore,
  withProcessLimits,
  type LocalBins,
} from "./privileges.js";
import { startProcess, type SpawnFn } from "./process.js";
import { stopOrphanProcess } from "./reap.js";
import { sweepUid, uidBusy } from "./sweep.js";

export interface LocalLauncher extends Launcher {
  /** Who earns the capabilities: called on every `capabilities()`. Set once, by the host. */
  prove(proof: () => Pick<LauncherCapabilities, "isolation" | "computer">): void;
}

export interface LocalLauncherOptions {
  /** Tests: stand-ins for the util-linux binaries. */
  bins?: Partial<LocalBins>;
  /** Tests: a spawn that returns a ChildProcess-shaped emitter. */
  spawnFn?: SpawnFn;
}

const NOT_CHECKED = "Isolation has not been checked on this server yet.";

/** The command line a spec starts: argv, wrapped as the local launcher does for a run user. */
function commandOf(spec: LaunchSpec | ExecSpec, bins: LocalBins): { bin: string; args: string[] } {
  const [bin, ...args] = spec.argv as string[];
  const runAs = spec.as.kind === "run" ? spec.as.runAs : null;
  const scored = withOomScore(bin!, args, spec.oomVictim && runAs ? RUN_OOM_SCORE : null, bins.choom);
  const limited = withProcessLimits(scored.bin, scored.args, spec.limits ?? null, bins.prlimit);
  return dropPrivileges(limited.bin, limited.args, runAs, bins.setpriv, {
    allowUserNamespace: spec.local?.userNamespace ?? false,
    pythonBin: bins.python,
  });
}

/** The run user of an identity `sweep` may signal; throws for anything else. */
function sweepable(as: LaunchIdentity) {
  if (as.kind !== "run") throw new LauncherError("invalid_spec", "sweep refuses the host identity");
  if (!as.runAs)
    throw new LauncherError("invalid_spec", "sweep refuses a run identity with no run user: that is the app's own user");
  return as.runAs;
}

export function createLocalLauncher(o: LocalLauncherOptions = {}): LocalLauncher {
  const bins: LocalBins = { ...LOCAL_BINS, ...o.bins };
  const spawnFn = o.spawnFn;
  let proof: (() => Pick<LauncherCapabilities, "isolation" | "computer">) | null = null;

  function spawn(spec: LaunchSpec): LaunchHandle {
    checkLaunchSpec(spec, "spawn");
    const out = eventQueue<Uint8Array>();
    const proc = startProcess({
      cmd: commandOf(spec, bins),
      cwd: spec.cwd,
      env: { ...spec.env },
      stdin: spec.stdin ?? "end",
      ...(spec.input !== undefined ? { input: spec.input } : {}),
      merge: spec.stderr === "merge",
      ...(spawnFn ? { spawnFn } : {}),
      // Without `merge` stderr goes to the exit's tail only, never into stdout.
      onData: (chunk, stream) => {
        if (stream === "stdout") out.put(chunk);
      },
    });
    const exit = proc.exit.then((r) => {
      out.close();
      return { ...r, unavailable: false };
    });
    const stdin = proc.stdin;
    return {
      stdout: out.iterable,
      write(data) {
        if (stdin?.writable) stdin.write(data);
      },
      end() {
        if (stdin?.writable) stdin.end();
      },
      cancel: (graceMs) => proc.cancel(graceMs),
      cancelled: () => proc.cancelled(),
      exit,
      started: proc.pid !== undefined,
      orphan: proc.pid !== undefined ? { pid: proc.pid, command: spec.argv[0]! } : null,
    };
  }

  async function exec(spec: ExecSpec): Promise<ExecOutcome> {
    checkLaunchSpec(spec, "exec");
    const cmd = commandOf(spec, bins);
    const release = await holdRunUser(spec.as.kind === "run" ? spec.as.runAs : null);
    try {
      return await runBounded(cmd, spec, spawnFn);
    } finally {
      release();
    }
  }

  return {
    spawn,
    // An async wrapper so that a malformed spec rejects instead of throwing.
    exec: (spec) => Promise.resolve().then(() => exec(spec)),
    // Through the drop and process.ts directly: no hold, no `exec` (a hold would wait for itself).
    sweep: (as, so) =>
      Promise.resolve().then(() =>
        sweepUid(sweepable(as), so.graceMs, { bins, ...(spawnFn ? { spawnFn } : {}) }),
      ),
    reap(orphan): Promise<ReapResult> {
      if (orphan.pid === undefined || !orphan.command) return Promise.resolve("mismatch");
      return stopOrphanProcess({
        pid: orphan.pid,
        command: orphan.command,
        since: orphan.since,
        graceMs: orphan.graceMs,
      });
    },
    capabilities(): LauncherCapabilities {
      const notChecked = { ok: false, reason: NOT_CHECKED };
      const p = proof ? proof() : { isolation: notChecked, computer: notChecked };
      return { backend: "local", isolation: p.isolation, computer: p.computer };
    },
    prove(fn) {
      proof = fn;
    },
  };
}

/**
 * True while any process runs as `uid`, asked as that uid. Not on `Launcher`: for tests and
 * diagnostics of the local launcher only (see `uidBusy`).
 */
export const localUidBusy = (uid: number, o: LocalLauncherOptions = {}): Promise<boolean> =>
  uidBusy(uid, { bins: { ...LOCAL_BINS, ...o.bins }, ...(o.spawnFn ? { spawnFn: o.spawnFn } : {}) });

export { addRunUserHold, holdRunUser, withRunUser, type RunUserHold } from "./holds.js";
export {
  CHOOM_BIN,
  NO_USERNS,
  PRLIMIT_BIN,
  PYTHON_BIN,
  RUN_OOM_SCORE,
  SETPRIV_BIN,
  dropPrivileges,
  withOomScore,
  withProcessLimits,
} from "./privileges.js";
export {
  nodeSpawn,
  spawnHarness,
  type ProcExit,
  type SpawnFn,
  type SpawnHarnessOptions,
  type SpawnedHarness,
} from "./process.js";
export {
  inspectProcess,
  parseElapsed,
  stopOrphanProcess,
  type OrphanProcessResult,
  type ProcessInfo,
} from "./reap.js";
export { BUSY_SCRIPT, KILL_SCRIPT, STOP_SCRIPT } from "./sweep.js";
