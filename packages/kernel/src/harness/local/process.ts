// One local child process: started in its own process group with exactly the env it is given,
// stdout handed over in chunks, the last characters of stderr kept, and a cancel that stops the
// whole tree (SIGTERM to the group, SIGKILL after the grace). The launcher's `spawn` and `exec`
// start through `startProcess`; `spawnHarness` below wraps it for tests that start a child directly.
// Ported from cib:apps/agentd/src/harness/proc.ts.
import { spawn, type ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";

import { sleep } from "@polvo/base";
import { isErrno } from "@polvo/base/node";

import type { ProcessLimits, RunAs } from "../../points/harness.js";
import { createLineSplitter } from "../jsonl.js";
import { binOutsideHomeError } from "../launch-spec.js";
import { dropPrivileges, withOomScore, withProcessLimits } from "./privileges.js";

/** spawn-compatible; tests inject fakes that return a ChildProcess-shaped emitter. */
export type SpawnFn = (bin: string, args: string[], opts: Record<string, unknown>) => ChildProcess;

export const nodeSpawn: SpawnFn = (bin, args, opts) => spawn(bin, args, opts);

const STDERR_TAIL_CHARS = 4096;
const POLL_MS = 20;
const HARD_STOP_MS = 5000;

export interface ProcExit {
  code: number | null;
  signal: string | null;
  /** The last 4096 characters of stderr. Raw; the caller redacts. */
  stderrTail: string;
  /** Set when the binary could not be started (`ENOENT`, `EACCES`). */
  spawnError: string | null;
}

export interface StartOptions {
  cmd: { bin: string; args: string[] };
  cwd?: string;
  /** The EXACT child env. Never merged with `process.env`. */
  env: Record<string, string>;
  /**
   * `end` (default): `input` is written and stdin closed. `open`: stdin stays open and is
   * returned as `LocalProcess.stdin`.
   */
  stdin?: "end" | "open";
  input?: string | Uint8Array | Readable;
  /** Stderr goes to `onData` as `stdout`, and the exit's tail stays empty. */
  merge?: boolean;
  maxStderrChars?: number;
  /**
   * Each chunk of output as it arrives, in order, tagged with its stream. Without `merge`, stderr
   * chunks arrive here as `stderr` and are kept in the exit's tail as well.
   */
  onData(chunk: Buffer, stream: "stdout" | "stderr"): void;
  spawnFn?: SpawnFn;
}

export interface LocalProcess {
  pid: number | undefined;
  /** Stdin with `stdin: "open"`; the caller writes and ends it. Otherwise null. */
  stdin: Writable | null;
  /** Resolves when the process itself has ended (or never started); its pipes may still be open. */
  ended: Promise<void>;
  /** Resolves after the process closed and every output chunk went to `onData`. Never rejects. */
  exit: Promise<ProcExit>;
  /** SIGTERM to the group, SIGKILL after `graceMs` (0: at once). Resolves when the tree is dead. Idempotent. */
  cancel(graceMs?: number): Promise<void>;
  cancelled(): boolean;
  signalGroup(sig: NodeJS.Signals): void;
  groupAlive(): boolean;
  /** Stops reading stdout, so the child blocks on a full pipe (a slow reader downstream). */
  pauseOutput(): void;
  resumeOutput(): void;
  /** Stops waiting for output: what a grandchild that kept the pipes would still write is dropped. */
  dropPipes(): void;
}

/** Starts `cmd` in its own process group. Never throws for a program that cannot start. */
export function startProcess(o: StartOptions): LocalProcess {
  const stdinMode = o.stdin ?? "end";
  const child = (o.spawnFn ?? nodeSpawn)(o.cmd.bin, o.cmd.args, {
    cwd: o.cwd,
    env: o.env,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const maxStderr = o.maxStderrChars ?? STDERR_TAIL_CHARS;
  let stderrTail = "";
  let spawnError: string | null = null;
  let cancelled = false;
  let cancelPromise: Promise<void> | null = null;
  let markEnded = () => {};
  const ended = new Promise<void>((r) => {
    markEnded = r;
  });

  const exit = new Promise<ProcExit>((resolve) => {
    let childResult: { code: number | null; signal: string | null } | null = null;
    let outDone = false;
    let errDone = !o.merge;
    const settle = () => {
      if (childResult && outDone && errDone) resolve({ ...childResult, stderrTail, spawnError });
    };
    child.on("error", (err: NodeJS.ErrnoException) => {
      spawnError = err.code || err.message;
      if (child.pid === undefined) {
        childResult = { code: null, signal: null };
        outDone = errDone = true;
        markEnded();
        settle();
      }
    });
    child.on("exit", () => markEnded());
    child.on("close", (code: number | null, signal: string | null) => {
      childResult = { code, signal };
      markEnded();
      settle();
    });
    child.stdout!.on("data", (chunk: Buffer) => o.onData(chunk, "stdout"));
    child.stdout!.on("close", () => {
      outDone = true;
      settle();
    });
    if (o.merge) {
      child.stderr!.on("close", () => {
        errDone = true;
        settle();
      });
    }
  });

  child.stderr!.on("data", (chunk: Buffer) => {
    if (o.merge) {
      o.onData(chunk, "stdout");
    } else {
      o.onData(chunk, "stderr");
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-maxStderr);
    }
  });
  const stdin = child.stdin;
  stdin?.on("error", () => {});
  if (stdin && stdinMode !== "open") {
    const input = o.input ?? "";
    if (typeof input === "string" || input instanceof Uint8Array) stdin.end(input);
    else {
      input.on("error", () => stdin.end());
      input.pipe(stdin);
    }
  }

  const pid = child.pid;
  const signalGroup = (sig: NodeJS.Signals) => {
    if (pid === undefined) return;
    try {
      process.kill(-pid, sig);
    } catch {
      // ignore: the group is already gone
    }
  };
  const groupAlive = () => {
    if (pid === undefined) return false;
    try {
      process.kill(-pid, 0);
      return true;
    } catch (err) {
      return isErrno(err, "EPERM");
    }
  };

  function cancel(graceMs = 5000): Promise<void> {
    if (cancelPromise) return cancelPromise;
    cancelled = true;
    cancelPromise = (async () => {
      if (pid === undefined || !groupAlive()) return;
      signalGroup(graceMs > 0 ? "SIGTERM" : "SIGKILL");
      const started = Date.now();
      let killed = graceMs <= 0;
      while (groupAlive() && Date.now() - started < graceMs + HARD_STOP_MS) {
        if (!killed && Date.now() - started >= graceMs) {
          signalGroup("SIGKILL");
          killed = true;
        }
        await sleep(POLL_MS);
      }
      await exit;
    })();
    return cancelPromise;
  }

  return {
    pid,
    stdin: stdinMode === "open" ? stdin : null,
    ended,
    exit,
    cancel,
    cancelled: () => cancelled,
    signalGroup,
    groupAlive,
    pauseOutput: () => void child.stdout!.pause(),
    resumeOutput: () => void child.stdout!.resume(),
    dropPipes() {
      child.stdout!.destroy();
      child.stderr!.destroy();
    },
  };
}

export interface SpawnHarnessOptions {
  bin: string;
  args: string[];
  cwd?: string;
  /** The EXACT child env. Never merged with `process.env`. */
  env: Record<string, string>;
  /** Written to stdin, which is then closed. Ignored when `stdinMode` is `"open"`. */
  stdin?: string;
  /**
   * `"end"` (default): `stdin` is written and stdin closed. `"open"`: stdin stays open and is
   * returned as `SpawnedHarness.stdin`, for a CLI that talks over stdin for its whole life (ACP).
   */
  stdinMode?: "end" | "open";
  runAs?: RunAs | null;
  /** Applied with prlimit inside the privilege drop (`withProcessLimits`). Absent: none. */
  limits?: ProcessLimits | null;
  /** Applied with choom inside prlimit (`withOomScore`). Absent: none. */
  oomScore?: number | null;
  /** Each stdout line, without its newline. */
  onLine?: (line: string) => void;
  spawnFn?: SpawnFn;
}

export interface SpawnedHarness {
  pid: number | undefined;
  /** SIGTERM to the process group, SIGKILL after `graceMs`. Resolves when the tree is dead. Idempotent. */
  cancel: (graceMs?: number) => Promise<void>;
  /** Resolves after the process closed and stdout was fully read. Never rejects. */
  exit: Promise<ProcExit>;
  wasCancelled: () => boolean;
  /** The child's stdin with `stdinMode: "open"`; the caller writes and ends it. Otherwise null. */
  stdin: Writable | null;
}

/**
 * Spawns `bin args` with exactly `env` in its own process group, dropping to `runAs` through
 * setpriv when given, under `limits` and `oomScore` when given. The prompt goes through stdin,
 * which is closed after it unless `stdinMode` is `"open"`. Throws when `bin` is a bare name and
 * the child's PATH reaches into its HOME (`binOutsideHomeError`). The launcher does not use it:
 * it is exported through `@polvo/kernel/testing` for tests that start a child directly.
 */
export function spawnHarness({
  bin,
  args,
  cwd,
  env,
  stdin = "",
  stdinMode = "end",
  runAs = null,
  limits = null,
  oomScore = null,
  onLine,
  spawnFn = nodeSpawn,
}: SpawnHarnessOptions): SpawnedHarness {
  const unsafe = binOutsideHomeError(bin, env);
  if (unsafe) throw new Error(`harness spawn: ${unsafe}`);
  const scored = withOomScore(bin, args, oomScore);
  const limited = withProcessLimits(scored.bin, scored.args, limits);
  const cmd = dropPrivileges(limited.bin, limited.args, runAs);
  const lines = createLineSplitter();
  const proc = startProcess({
    cmd,
    ...(cwd !== undefined ? { cwd } : {}),
    env,
    stdin: stdinMode,
    input: stdin,
    spawnFn,
    onData(chunk, stream) {
      if (stream === "stdout") for (const line of lines.push(chunk)) onLine?.(line);
    },
  });
  const exit = proc.exit.then((r) => {
    for (const line of lines.end()) onLine?.(line);
    return r;
  });
  return {
    pid: proc.pid,
    cancel: (graceMs) => proc.cancel(graceMs),
    exit,
    wasCancelled: () => proc.cancelled(),
    stdin: proc.stdin,
  };
}
