// A bounded one-shot command on top of process.ts: the bound, the output caps, the abort, the
// streams, and the kill of whatever the command left in its group when it ends. No run-user hold
// here: `index.ts` takes it around `exec`, and `sweep` uses this directly, unheld.
import type { Writable } from "node:stream";

import { sleep } from "@polvo/base";

import type { ExecOutcome, ExecSpec } from "../launcher.js";
import { startProcess, type SpawnFn } from "./process.js";

const DEFAULT_MAX_OUTPUT = 8 * 1024 * 1024;
const DEFAULT_KILL_GRACE_MS = 500;
/** How long a command's pipes may stay open after it ended (a grandchild holding them, already killed). */
const PIPE_WAIT_MS = 2000;
/** How long to wait for a killed group to be gone before giving up on confirming it. */
const GROUP_GONE_MS = 5000;

/** Keeps every chunk, or (`tail`) the last `max` bytes; `over` once more than `max` arrived. */
function capture(max: number, keepTail: boolean) {
  let chunks: Buffer[] = [];
  let size = 0;
  let total = 0;
  return {
    /** False once the cap is passed with `keepTail` off: the chunk was not kept. */
    push(b: Buffer): boolean {
      total += b.length;
      if (!keepTail && total > max) return false;
      chunks.push(b);
      size += b.length;
      while (keepTail && chunks.length > 1 && size - chunks[0]!.length >= max)
        size -= chunks.shift()!.length;
      return true;
    },
    over: () => total > max,
    bytes(): Uint8Array {
      const all = Buffer.concat(chunks);
      chunks = [];
      return keepTail ? all.subarray(Math.max(0, all.length - max)) : all;
    },
  };
}

/** An output's error as the outcome says it: its code (`ENOSPC`), else its message. */
const errorName = (err: Error): string => (err as NodeJS.ErrnoException).code ?? err.message;

/** Ends `out` and waits until it flushed. Resolves with its error when it failed, never rejects. */
function finish(out: Writable): Promise<Error | null> {
  // Already gone (it failed, or its owner destroyed it): nothing to end, its error if it had one.
  if (out.destroyed || out.errored) return Promise.resolve(out.errored);
  return new Promise((resolve) => {
    const done = (err?: Error | null) => {
      out.off("error", done);
      resolve(err ?? null);
    };
    out.once("error", done);
    out.end(done);
  });
}

/**
 * Listens for `out`'s errors from the start: unheard, one would end this whole process. `onError`
 * hears the first. `end()` ends `out`, waits until it flushed, and resolves with the first error
 * by name, or null. A flushed output gets its listener off again; a failed one keeps it, since its
 * `error` may still be on its way. No `out`: nothing to watch.
 */
function watchOutput(out: Writable | undefined, onError: () => void) {
  let first: string | null = null;
  const listener = (err: Error) => {
    if (first !== null) return;
    first = errorName(err);
    onError();
  };
  out?.on("error", listener);
  return {
    failed: () => first !== null,
    async end(): Promise<string | null> {
      if (!out) return null;
      const failed = await finish(out);
      if (failed) first ??= errorName(failed);
      else out.off("error", listener);
      return first;
    },
  };
}

/** `cmd` (the spec's argv, already wrapped by the caller) under the spec's bounds. Never rejects. */
export async function runBounded(
  cmd: { bin: string; args: string[] },
  spec: ExecSpec,
  spawnFn?: SpawnFn,
): Promise<ExecOutcome> {
  const merge = spec.stderr === "merge";
  const out = spec.output ? null : capture(spec.maxOutputBytes ?? DEFAULT_MAX_OUTPUT, spec.overflow === "tail");
  let timedOut = false;
  let aborted = false;
  let overflow = false;
  let paused = false;
  /** The command has ended: what is left in its pipe is bounded, so it is no longer held back. */
  let gone = false;
  // Set from callbacks: an object, so the end of this function does not read it as never set.
  const stopped: { p: Promise<void> | null } = { p: null };
  const grace = spec.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  // Before the command starts: a failing output (a full or failing disk) stops the command and
  // fails the outcome.
  const output = watchOutput(spec.output, () => {
    if (!gone) void stop();
  });

  const proc = startProcess({
    cmd,
    cwd: spec.cwd,
    env: { ...spec.env },
    ...(spec.input !== undefined ? { input: spec.input } : {}),
    merge,
    ...(spec.maxStderrChars !== undefined ? { maxStderrChars: spec.maxStderrChars } : {}),
    ...(spawnFn ? { spawnFn } : {}),
    onData(chunk, stream) {
      spec.onOutput?.(chunk, stream);
      if (stream === "stderr") return;
      if (spec.output) {
        if (output.failed()) return;
        // A slow reader (the other side of a pipeline) pauses the command instead of piling its
        // output up in this process.
        if (!spec.output.write(chunk) && !paused && !gone) {
          paused = true;
          proc.pauseOutput();
          spec.output.once("drain", () => {
            paused = false;
            proc.resumeOutput();
          });
        }
        return;
      }
      if (!out!.push(chunk) && !overflow) {
        overflow = true;
        void stop();
      }
    },
  });
  const stop = () => (stopped.p ??= proc.cancel(grace));

  const timer = setTimeout(() => {
    timedOut = true;
    void stop();
  }, spec.timeoutMs);
  const onAbort = () => {
    aborted = true;
    void stop();
  };
  if (spec.signal?.aborted) onAbort();
  else spec.signal?.addEventListener("abort", onAbort, { once: true });

  // Once the command itself ended, nothing it started may outlive it: kill what is left in its
  // group, and wait for its pipes at most PIPE_WAIT_MS (a grandchild may have held them).
  await proc.ended;
  gone = true;
  proc.resumeOutput();
  clearTimeout(timer);
  spec.signal?.removeEventListener("abort", onAbort);
  proc.signalGroup("SIGKILL");
  const closed = await Promise.race([proc.exit.then(() => true), sleep(PIPE_WAIT_MS).then(() => false)]);
  if (!closed) proc.dropPipes();
  const exit = await proc.exit;
  const until = Date.now() + GROUP_GONE_MS;
  while (proc.groupAlive() && Date.now() < until) {
    proc.signalGroup("SIGKILL");
    await sleep(20);
  }
  if (stopped.p) await stopped.p;
  const outputError = await output.end();
  return {
    code: exit.code,
    signal: exit.signal,
    stdout: out ? out.bytes() : new Uint8Array(),
    stderr: exit.stderrTail,
    timedOut,
    aborted,
    overflow: overflow || (out?.over() ?? false),
    spawnError: exit.spawnError,
    outputError,
    unavailable: false,
  };
}
