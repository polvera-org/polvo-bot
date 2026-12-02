// The duplex sibling of `runHarnessProcess`: a harness child that talks over stdin and stdout for
// its whole life (ACP), driven by an adapter through a `HarnessTransport`. The kernel keeps what
// a transport must not show: the process, its pid, its group, its cleanup. Cancel is always the
// group kill, whatever the adapter asked the peer to do first.
import { sleep } from "@polvo/base";

import { errorMessage } from "../errors.js";
import type {
  HarnessEvent,
  HarnessExit,
  PreparedRun,
  RunHandle,
  RunRequest,
} from "../points/harness.js";
import { currentRunLauncher } from "./bound.js";
import { linesOf } from "./jsonl.js";
import { binOutsideHomeError, launchSpecOf } from "./launch-spec.js";
import type { LaunchHandle, Launcher } from "./launcher.js";
import { eventQueue } from "./queue.js";
import { cleanupRun, exitErrorEvent, failedHandle } from "./run.js";

/** A peer that talks in lines for its whole life. Nothing here says it is a local process. */
export interface HarnessTransport {
  /** Each line the peer wrote, without its newline. Ends when the peer's output ends. One consumer. */
  lines: AsyncIterable<string>;
  /** Sends one line (the newline is added). A no-op once the peer has gone. */
  write(line: string): void;
  /** No more input: the peer is expected to finish and exit. */
  end(): void;
  /** Stops the peer and everything it started. Resolves when it is gone. Idempotent. */
  kill(graceMs?: number): Promise<void>;
  /** Resolves when the peer has gone, however it went. Never rejects. */
  closed: Promise<HarnessExit>;
}

export interface DuplexRunOptions {
  req: RunRequest;
  /** argv, env, cleanup; `stdin` is ignored (the adapter writes through the transport). */
  prepared: PreparedRun;
  /** For messages: "could not start codex". */
  name: string;
  /**
   * Drives the conversation. Events go out through `emit`. When it returns the kernel calls
   * `transport.end()`, waits `settleMs` (default 2000) and then kills the group. A throw becomes a
   * fatal `error` event. Never called when the binary cannot start.
   */
  drive(transport: HarnessTransport, emit: (ev: HarnessEvent) => void): Promise<void>;
  /** Called once, synchronously, when `RunHandle.cancel` is called, before the kill. */
  onCancel?(): void;
  settleMs?: number;
  /** Default: the launcher bound for harness runs (`currentRunLauncher`). */
  launcher?: Launcher;
}

const DEFAULT_SETTLE_MS = 2000;
/** The grace of the kill that follows `drive`: the peer had `settleMs` to leave by itself. */
const AFTER_DRIVE_GRACE_MS = 500;

/**
 * Runs `prepared` as a duplex harness child for `req` and hands its lines to `o.drive`. The
 * returned handle never throws: a binary that cannot start, a throwing `drive` and a missing
 * result all arrive as a fatal `error` event; after a `result` nothing more is emitted; and
 * `prepared.cleanup()` has run by the time `exit` resolves.
 */
export function runHarnessDuplex(o: DuplexRunOptions): RunHandle {
  const { req, prepared } = o;
  const [bin] = prepared.argv;
  if (!bin) return failedHandle(`${o.name}: prepare returned an empty command line`, prepared);
  const unsafe = binOutsideHomeError(bin, prepared.env);
  if (unsafe) return failedHandle(`${o.name}: ${unsafe}`, prepared);

  const q = eventQueue<HarnessEvent>();
  let gotResult = false;
  let gotFatal = false;
  let cancelled = false;
  const emit = (ev: HarnessEvent) => {
    if (gotResult) return; // the result is the last event
    if (ev.kind === "result") gotResult = true;
    if (ev.kind === "error" && ev.fatal) gotFatal = true;
    q.put(ev);
  };

  let handle: LaunchHandle;
  try {
    handle = (o.launcher ?? currentRunLauncher()).spawn(launchSpecOf(req, prepared, { stdin: "open" }));
  } catch (err) {
    return failedHandle(`${o.name}: ${errorMessage(err)}`, prepared);
  }

  const transport: HarnessTransport = {
    lines: linesOf(handle.stdout),
    write(line) {
      handle.write(`${line}\n`);
    },
    end() {
      handle.end();
    },
    kill: (graceMs) => handle.cancel(graceMs),
    closed: handle.exit.then((r) => ({ code: r.code, signal: r.signal, stderrTail: r.stderrTail })),
  };

  // A child that never started (ENOENT, EACCES): `drive` is not called.
  const driven = handle.started ? driveThenStop(o, transport, emit, handle) : Promise.resolve();

  const exit = handle.exit.then(async (r): Promise<HarnessExit> => {
    // Let `drive` say why the peer went (its own fatal error), unless the host stopped the run.
    if (!cancelled) await Promise.race([driven, sleep(o.settleMs ?? DEFAULT_SETTLE_MS)]);
    const cleanupFailed = await cleanupRun(o.name, prepared);
    if (cleanupFailed) emit(cleanupFailed);
    if (r.spawnError || (!gotResult && !gotFatal && !cancelled))
      emit(exitErrorEvent(o.name, r, req.processLimits));
    q.close();
    return { code: r.code, signal: r.signal, stderrTail: r.stderrTail };
  });

  return {
    events: q.iterable,
    async cancel(graceMs = req.limits.killGraceMs) {
      if (!cancelled) {
        cancelled = true;
        callOnCancel(o, emit);
      }
      await handle.cancel(graceMs);
      await exit;
    },
    exit,
    // What recovery needs after a crash of the host: the leader of the run's own process group.
    ...(handle.orphan ? { pid: handle.orphan.pid, command: handle.orphan.command } : {}),
  };
}

/** Runs `o.drive`; a throw is a fatal error. Then ends input, waits `settleMs`, kills the group. */
async function driveThenStop(
  o: DuplexRunOptions,
  transport: HarnessTransport,
  emit: (ev: HarnessEvent) => void,
  proc: { exit: Promise<unknown>; cancel(graceMs?: number): Promise<void> },
): Promise<void> {
  try {
    await o.drive(transport, emit);
  } catch (err) {
    emit({ kind: "error", message: `${o.name}: ${errorMessage(err)}`, fatal: true });
  }
  transport.end();
  await Promise.race([proc.exit, sleep(o.settleMs ?? DEFAULT_SETTLE_MS)]);
  await proc.cancel(AFTER_DRIVE_GRACE_MS);
}

/** `o.onCancel`, whose failure must not stop the kill that follows it. */
function callOnCancel(o: DuplexRunOptions, emit: (ev: HarnessEvent) => void): void {
  try {
    o.onCancel?.();
  } catch (err) {
    const message = `${o.name}: cancel failed (${errorMessage(err)})`;
    emit({ kind: "error", message, fatal: false });
  }
}
