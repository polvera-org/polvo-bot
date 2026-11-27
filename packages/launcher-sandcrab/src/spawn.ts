// `spawn` of the Sandcrab launcher: the handle at once, the sandbox and the process behind it.
// Writes and a cancel that come before the process exists are kept and applied in order; the
// sandbox is destroyed before `exit` resolves.
import type { ProcessHandle, Sandbox, SpawnOptions } from "@sandcrab/sdk";

import type { LaunchExit, LaunchHandle } from "@polvo/kernel/harness";
import { DEFAULT_STDERR_CHARS, afterServerStop, exitOf, exitOfError } from "./map.js";

/** What a process a sweep or a cancel stopped before it started exits with. */
const STOPPED: LaunchExit = {
  code: null,
  signal: "SIGKILL",
  stderrTail: "",
  spawnError: null,
  unavailable: false,
};

/**
 * `serverStopped`: true once the server announced a stop (`shutdown`) after this spawn began; a
 * process it ended (a signal, or its cancel answered with an exit code) then exits as lost
 * (`afterServerStop`).
 */
export function spawnInSandbox(
  proc: SpawnOptions,
  ttlMs: number,
  create: () => Promise<Sandbox | null>,
  destroy: (sb: Sandbox) => Promise<void>,
  serverStopped: () => boolean = () => false,
): LaunchHandle {
  let handle: ProcessHandle | null = null;
  let cancelled = false;
  let cancelGrace: number | undefined;
  const pending: ((h: ProcessHandle) => void)[] = [];
  let resolveHandle!: (h: ProcessHandle | null) => void;
  const ready = new Promise<ProcessHandle | null>((r) => (resolveHandle = r));

  async function run(sb: Sandbox): Promise<LaunchExit> {
    const stop = sb.keepAlive(ttlMs);
    try {
      let h: ProcessHandle;
      try {
        h = sb.spawn(proc);
      } catch (err) {
        resolveHandle(null);
        return exitOfError(err);
      }
      handle = h;
      for (const op of pending.splice(0)) op(h);
      resolveHandle(h);
      const raw = await h.exit;
      const e = exitOf(raw, DEFAULT_STDERR_CHARS);
      // `raw.cancelled` with no cancel of ours: the server stopped the program (its shutdown).
      return serverStopped() ? afterServerStop(e, raw.cancelled && !cancelled) : e;
    } finally {
      stop();
      await destroy(sb);
    }
  }

  const exit = (async (): Promise<LaunchExit> => {
    let sb: Sandbox | null;
    try {
      sb = await create();
    } catch (err) {
      resolveHandle(null);
      return exitOfError(err);
    }
    if (sb && !cancelled) return run(sb);
    if (sb) await destroy(sb);
    resolveHandle(null);
    return STOPPED;
  })();

  const later = (op: (h: ProcessHandle) => void) => (handle ? op(handle) : pending.push(op));
  return {
    stdout: {
      async *[Symbol.asyncIterator]() {
        const h = await ready;
        if (h) yield* h.stdout;
      },
    },
    write: (data) => later((h) => h.write(data)),
    end: () => later((h) => h.end()),
    async cancel(graceMs) {
      if (!cancelled) {
        cancelled = true;
        cancelGrace = graceMs;
      }
      const h = await ready;
      if (h) await h.cancel(cancelGrace);
      await exit;
    },
    cancelled: () => cancelled,
    exit,
    // A remote launcher cannot know at `spawn`; a failed start arrives in `exit` (design O2).
    started: true,
    orphan: null,
  };
}
