// From a prepared command line to a RunHandle: spawn, parse stdout as JSON lines, map each
// message to normalised events, and close the stream correctly however the process ends.
// The generic half of cib:apps/agentd/src/harness/claude.ts `run`.
import { errorMessage } from "../errors.js";
import type {
  HarnessEvent,
  HarnessExit,
  PreparedRun,
  RunHandle,
  RunRequest,
} from "../points/harness.js";
import { parseJsonLine } from "./jsonl.js";
import {
  RUN_OOM_SCORE,
  binOutsideHomeError,
  describeLimitStop,
  eventQueue,
  spawnHarness,
  type ProcExit,
  type SpawnFn,
} from "./proc.js";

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
  spawnFn?: SpawnFn;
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
  const [bin, ...args] = prepared.argv;
  if (!bin) return failedHandle(`${o.name}: prepare returned an empty command line`, prepared);
  const unsafe = binOutsideHomeError(bin, prepared.env);
  if (unsafe) return failedHandle(`${o.name}: ${unsafe}`, prepared);

  emit(o.initial ?? []);
  const proc = spawnHarness({
    bin,
    args,
    cwd: req.workdir,
    env: prepared.env,
    runAs: req.runAs,
    // W12: the engine's per-run limits, on every child of a run that has them.
    limits: req.processLimits ?? null,
    // G3: a run user's child is the first the kernel kills when the container runs out of memory.
    oomScore: req.runAs ? RUN_OOM_SCORE : null,
    ...(prepared.stdin !== undefined ? { stdin: prepared.stdin } : {}),
    ...(o.spawnFn ? { spawnFn: o.spawnFn } : {}),
    onLine(line) {
      const message = parseJsonLine(line);
      if (!message) {
        o.rawLine?.(line);
        return;
      }
      try {
        emit(o.map(message));
      } catch (err) {
        q.put({
          kind: "error",
          message: `${o.name}: unreadable output (${errorMessage(err)})`,
          fatal: false,
        });
      }
    },
  });

  const exit = proc.exit.then(async (r): Promise<HarnessExit> => {
    try {
      if (o.flush) emit(o.flush(r));
    } catch (err) {
      q.put({
        kind: "error",
        message: `${o.name}: unreadable output (${errorMessage(err)})`,
        fatal: false,
      });
    }
    try {
      await prepared.cleanup();
    } catch (err) {
      q.put({
        kind: "error",
        message: `${o.name}: cleanup failed (${errorMessage(err)})`,
        fatal: false,
      });
    }
    if (r.spawnError) {
      q.put({ kind: "error", message: `could not start ${o.name}: ${r.spawnError}`, fatal: true });
    } else if (!gotResult && !proc.wasCancelled()) {
      // Over a per-run limit, the kernel stopped it: said plainly, with the limit, not as a crash.
      const limit = describeLimitStop(r, req.processLimits);
      q.put({
        kind: "error",
        message: `${o.name} exited without a result (code ${r.code ?? "none"}, signal ${r.signal ?? "none"})${limit ? `. ${limit}` : ""}`,
        fatal: true,
      });
    }
    q.close();
    return { code: r.code, signal: r.signal, stderrTail: r.stderrTail };
  });

  return {
    events: q.iterable,
    async cancel(graceMs = req.limits.killGraceMs) {
      await proc.cancel(graceMs);
      await exit;
    },
    exit,
    // spawnHarness starts the child detached: it leads its own process group.
    ...(proc.pid !== undefined ? { pid: proc.pid, command: bin } : {}),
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
