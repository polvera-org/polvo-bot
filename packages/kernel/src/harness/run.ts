// From a prepared command line to a RunHandle: start it through the launcher, parse stdout as
// JSON lines, map each message to normalised events, and close the stream correctly however the
// process ends.
// The generic half of cib:apps/agentd/src/harness/claude.ts `run`.
import { errorMessage } from "../errors.js";
import type {
  HarnessEvent,
  HarnessExit,
  PreparedRun,
  ProcessLimits,
  RunHandle,
  RunRequest,
} from "../points/harness.js";
import { currentRunLauncher } from "./bound.js";
import { linesOf, parseJsonLine } from "./jsonl.js";
import { binOutsideHomeError, launchSpecOf } from "./launch-spec.js";
import type { LaunchHandle, Launcher } from "./launcher.js";
import type { ProcExit } from "./local/index.js";
import { describeLimitStop } from "./proc.js";
import { eventQueue } from "./queue.js";

export interface ProcessRunOptions {
  req: RunRequest;
  prepared: PreparedRun;
  /** For messages: "could not start claude". */
  name: string;
  /** Events known before the first byte, such as a conversation id that was passed on argv. */
  initial?: HarnessEvent[];
  /** One stdout JSON object to events. A throw becomes a non-fatal `error` event. */
  map(message: Record<string, unknown>): HarnessEvent[];
  /** After stdout is drained and before the stream closes: trailing events (a held text message). */
  flush?(exit: ProcExit): HarnessEvent[];
  /** A stdout line that is not a JSON object (a CLI printing a plain error). Never shown as is. */
  rawLine?(line: string): void;
  /** Default: the launcher bound for harness runs (`currentRunLauncher`). */
  launcher?: Launcher;
}

/**
 * Runs `prepared` as the harness child for `req`. The returned handle never throws: a binary
 * that cannot start, a crash and a missing result all arrive as a fatal `error` event, and
 * `prepared.cleanup()` has run by the time `exit` resolves.
 */
export function runHarnessProcess(o: ProcessRunOptions): RunHandle {
  const { req, prepared } = o;
  const q = eventQueue<HarnessEvent>();
  let gotResult = false;
  const emit = (events: HarnessEvent[]) => {
    for (const ev of events) {
      if (ev.kind === "result") gotResult = true;
      q.put(ev);
    }
  };
  const [bin] = prepared.argv;
  if (!bin) return failedHandle(`${o.name}: prepare returned an empty command line`, prepared);
  const unsafe = binOutsideHomeError(bin, prepared.env);
  if (unsafe) return failedHandle(`${o.name}: ${unsafe}`, prepared);

  emit(o.initial ?? []);
  let handle: LaunchHandle;
  try {
    handle = (o.launcher ?? currentRunLauncher()).spawn(launchSpecOf(req, prepared, { stdin: "end" }));
  } catch (err) {
    return failedHandle(`${o.name}: ${errorMessage(err)}`, prepared);
  }
  const onLine = (line: string) => {
    const message = parseJsonLine(line);
    try {
      if (message) emit(o.map(message));
      else o.rawLine?.(line);
    } catch (err) {
      q.put({
        kind: "error",
        message: `${o.name}: unreadable output (${errorMessage(err)})`,
        fatal: false,
      });
    }
  };
  const read = (async () => {
    for await (const line of linesOf(handle.stdout)) onLine(line);
  })();

  const exit = Promise.all([handle.exit, read]).then(async ([r]): Promise<HarnessExit> => {
    try {
      if (o.flush) emit(o.flush(r));
    } catch (err) {
      q.put({
        kind: "error",
        message: `${o.name}: unreadable output (${errorMessage(err)})`,
        fatal: false,
      });
    }
    const cleanupFailed = await cleanupRun(o.name, prepared);
    if (cleanupFailed) q.put(cleanupFailed);
    if (r.spawnError || (!gotResult && !handle.cancelled()))
      q.put(exitErrorEvent(o.name, r, req.processLimits));
    q.close();
    return { code: r.code, signal: r.signal, stderrTail: r.stderrTail };
  });

  return {
    events: q.iterable,
    async cancel(graceMs = req.limits.killGraceMs) {
      await handle.cancel(graceMs);
      await exit;
    },
    exit,
    // What recovery needs after a crash of the host: the leader of the run's own process group.
    ...(handle.orphan ? { pid: handle.orphan.pid, command: handle.orphan.command } : {}),
  };
}

/** Runs `prepared.cleanup()`. A failure comes back as a non-fatal `error` event, else null. */
export async function cleanupRun(
  name: string,
  prepared: PreparedRun,
): Promise<HarnessEvent | null> {
  try {
    await prepared.cleanup();
    return null;
  } catch (err) {
    const message = `${name}: cleanup failed (${errorMessage(err)})`;
    return { kind: "error", message, fatal: false };
  }
}

/**
 * The fatal error for a child that could not start, or that ended without a result and was not
 * cancelled. Over a per-run limit, the kernel stopped it: said plainly, with the limit, not as a
 * crash.
 */
export function exitErrorEvent(
  name: string,
  exit: ProcExit & { unavailable?: boolean },
  limits: ProcessLimits | null | undefined,
): HarnessEvent {
  if (exit.spawnError)
    return { kind: "error", message: `could not start ${name}: ${exit.spawnError}`, fatal: true };
  // A sandbox launcher's answers; the local launcher always has a code or a signal.
  if (exit.unavailable)
    return {
      kind: "error",
      message: `could not start ${name}: the sandbox service did not answer, so nothing ran. Try again; if it keeps failing, check the sandbox service.`,
      fatal: true,
    };
  if (exit.code === null && exit.signal === null)
    return {
      kind: "error",
      message: `${name} was lost: its sandbox went away (the sandbox service restarted, or the sandbox was stopped), so how it ended is not known. Start it again.`,
      fatal: true,
    };
  const limit = describeLimitStop(exit, limits);
  return {
    kind: "error",
    message: `${name} exited without a result (code ${exit.code ?? "none"}, signal ${exit.signal ?? "none"})${limit ? `. ${limit}` : ""}`,
    fatal: true,
  };
}

/**
 * A handle for a run that could not be started: one fatal `error` event, then the end.
 * `o.retry` false: a refusal that a fresh attempt would meet again (`HarnessEvent` `error`).
 */
export function failedHandle(
  message: string,
  prepared?: PreparedRun,
  o: { retry?: false } = {},
): RunHandle {
  const q = eventQueue<HarnessEvent>();
  q.put({ kind: "error", message, fatal: true, ...(o.retry === false ? { retry: false } : {}) });
  q.close();
  const exit = (async (): Promise<HarnessExit> => {
    await prepared?.cleanup().catch(() => undefined); // ignore: the start already failed and says so; cleanup is best effort
    return { code: null, signal: null, stderrTail: "" };
  })();
  return { events: q.iterable, cancel: () => exit.then(() => undefined), exit };
}
