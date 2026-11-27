// `exec` of the Sandcrab launcher: a sandbox for the call, the SDK's bounded exec in it, the
// sandbox destroyed before the outcome is handed back. The adapter keeps the stderr tail itself
// (from the stream, so `onOutput` sees stderr too and the tail can be longer than the guest's) and
// reads the caller's `output` for its first error, which the SDK only reports as a refusal.
import type { Writable } from "node:stream";

import type { ExecOutput, Sandbox, SpawnOptions } from "@sandcrab/sdk";

import type { ExecOutcome, ExecSpec } from "@polvo/kernel/harness";
import { DEFAULT_STDERR_CHARS, exitOf, exitOfError, lastChars } from "./map.js";

const NOTHING_RAN: ExecOutcome = {
  code: null,
  signal: null,
  stdout: new Uint8Array(0),
  stderr: "",
  timedOut: false,
  aborted: false,
  overflow: false,
  spawnError: null,
  outputError: null,
  unavailable: false,
};

/** An output's error as the outcome says it: its code (`ENOSPC`), else its message. */
const errorName = (err: Error): string => (err as NodeJS.ErrnoException).code ?? err.message;

/** The first error `out` emits, from now on; `done()` also reads an error it was destroyed with. */
function watchOutput(out: Writable | undefined) {
  let first: string | null = null;
  const listener = (err: Error) => {
    first ??= errorName(err);
  };
  out?.on("error", listener);
  return {
    done(): string | null {
      if (!out) return null;
      if (out.errored) first ??= errorName(out.errored);
      if (first === null) out.off("error", listener);
      return first;
    },
  };
}

/** Keeps the last `max` bytes of the stderr chunks. */
function stderrTail(max: number) {
  let chunks: Buffer[] = [];
  let size = 0;
  return {
    push(c: Uint8Array) {
      chunks.push(Buffer.from(c));
      size += c.byteLength;
      while (chunks.length > 1 && size - chunks[0]!.length >= max) size -= chunks.shift()!.length;
    },
    text(chars: number): string {
      const all = Buffer.concat(chunks);
      chunks = [];
      return lastChars(all.subarray(Math.max(0, all.length - max)).toString("utf8"), chars);
    },
  };
}

export async function runSandboxExec(
  spec: ExecSpec,
  proc: SpawnOptions,
  ttlMs: number,
  create: (signal?: AbortSignal) => Promise<Sandbox | null>,
  destroy: (sb: Sandbox) => Promise<void>,
): Promise<ExecOutcome> {
  const deadline = Date.now() + spec.timeoutMs;
  if (spec.signal?.aborted) return { ...NOTHING_RAN, aborted: true };
  let sb: Sandbox | null;
  try {
    sb = await create(spec.signal);
  } catch (err) {
    if ((err as { code?: unknown }).code === "ABORTED") return { ...NOTHING_RAN, aborted: true };
    return { ...NOTHING_RAN, ...exitOfError(err) };
  }
  // Swept while it was being made: what a sweep does to a running command.
  if (!sb) return { ...NOTHING_RAN, signal: "SIGKILL" };
  const left = deadline - Date.now();
  if (left <= 0) {
    await destroy(sb);
    return { ...NOTHING_RAN, timedOut: true };
  }
  const stop = sb.keepAlive(ttlMs);
  const chars = spec.maxStderrChars ?? DEFAULT_STDERR_CHARS;
  const merged = spec.stderr === "merge";
  const tail = stderrTail(4 * chars);
  const output = watchOutput(spec.output);
  try {
    const r: ExecOutput = await sb.exec({
      ...proc,
      timeoutMs: left,
      ...(spec.killGraceMs !== undefined ? { killGraceMs: spec.killGraceMs } : {}),
      ...(spec.input !== undefined ? { input: spec.input } : {}),
      ...(spec.output ? { output: spec.output } : {}),
      ...(spec.maxOutputBytes !== undefined ? { maxOutputBytes: spec.maxOutputBytes } : {}),
      ...(spec.overflow ? { overflow: spec.overflow } : {}),
      ...(spec.signal ? { signal: spec.signal } : {}),
      // Always streamed, unless merged: the tail is kept here, at the length the caller asked.
      ...(merged
        ? {
            onOutput: (chunk: Uint8Array, stream: "stdout" | "stderr") =>
              spec.onOutput?.(chunk, stream),
          }
        : {
            onOutput(chunk: Uint8Array, stream: "stdout" | "stderr") {
              if (stream === "stderr") tail.push(chunk);
              spec.onOutput?.(chunk, stream);
            },
          }),
    });
    const exit = exitOf({ ...r, stderrTail: "", cancelled: r.aborted }, chars);
    return {
      code: exit.code,
      signal: exit.signal,
      stdout: r.stdout,
      stderr: merged
        ? exit.stderrTail
        : [tail.text(chars), exit.stderrTail].filter((x) => x !== "").join("\n"),
      timedOut: r.timedOut,
      aborted: r.aborted,
      overflow: r.overflow,
      spawnError: exit.spawnError,
      outputError: output.done(),
      unavailable: exit.unavailable,
    };
  } finally {
    stop();
    await destroy(sb);
  }
}
