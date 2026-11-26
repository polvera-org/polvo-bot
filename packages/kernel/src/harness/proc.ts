// Process helpers for harness adapters on top of the launcher: what a limit stop means, a short
// captured command (`execCapture`), the capability probe. The process plumbing is the local
// launcher's (local/).
import { resolve } from "node:path";

import { currentLauncher } from "./bound.js";
import { HOST, runIdentity, type Launcher } from "./launcher.js";
import { createLocalLauncher, type ProcExit } from "./local/index.js";
import type { ProcessLimits, RunAs } from "../points/harness.js";

export { binOutsideHomeError } from "./launch-spec.js";
export { eventQueue, type EventQueue } from "./queue.js";
export type { ProcExit } from "./local/index.js";

const GIB = 1024 ** 3;
const amount = (bytes: number) =>
  bytes % GIB === 0 ? `${bytes / GIB} GiB` : `${Math.round(bytes / 1024 ** 2)} MiB`;

/**
 * Which limit a child that died without a result most likely ran into, in a sentence, or null.
 * SIGXFSZ is certain (only RLIMIT_FSIZE sends it); the others are read from the stderr tail, so
 * they are worded as likely. Nothing is ever killed here: the kernel enforces the limit, this
 * only says which one.
 */
export function describeLimitStop(
  exit: Pick<ProcExit, "signal" | "stderrTail">,
  limits: ProcessLimits | null | undefined,
): string | null {
  if (!limits) return null;
  if (exit.signal === "SIGXFSZ")
    return `It wrote a file larger than the per-run limit of ${amount(limits.fileBytes)} and was stopped.`;
  const err = exit.stderrTail;
  if (/heap out of memory|out of memory|cannot allocate memory|ENOMEM|bad_alloc/i.test(err))
    return `It most likely ran out of the per-run memory limit (${amount(limits.dataBytes)} per process).`;
  if (/cannot fork|resource temporarily unavailable|EAGAIN/i.test(err))
    return `It most likely hit the per-run limit of ${limits.processes} processes for this space's runs together.`;
  if (/too many open files|EMFILE/i.test(err))
    return `It most likely hit the per-run limit of ${limits.openFiles} open files per process.`;
  return null;
}

const CAP_FIELDS = ["CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"];

/**
 * Capability sets of a process started exactly like a harness child (Linux: reads its own
 * /proc/self/status). Resolves e.g. `{ CapEff: '0000000000000000', ... }`; rejects when the probe fails.
 * `setprivBin` is for tests, like `dropPrivileges`' own, until they pass a `launcher`.
 */
export async function probeChildCaps(
  runAs: RunAs | null | undefined,
  o: { launcher?: Launcher; setprivBin?: string } = {},
): Promise<Record<string, string>> {
  const launcher =
    o.launcher ?? (o.setprivBin ? createLocalLauncher({ bins: { setpriv: o.setprivBin } }) : currentLauncher());
  const r = await launcher.exec({
    label: "probe:child-caps",
    argv: ["/bin/cat", "/proc/self/status"],
    env: { PATH: "/usr/bin:/bin" },
    cwd: "/",
    as: runAs ? runIdentity(runAs) : HOST,
    timeoutMs: 30_000,
  });
  if (r.spawnError) throw new Error(`cap probe could not start: ${r.spawnError}`);
  if (r.code !== 0) throw new Error(`cap probe exited ${r.code}: ${r.stderr.trim().slice(0, 200)}`);
  const caps: Record<string, string> = {};
  for (const m of Buffer.from(r.stdout).toString("utf8").matchAll(/^(Cap\w+):\s*([0-9a-f]+)$/gm)) {
    if (CAP_FIELDS.includes(m[1]!)) caps[m[1]!] = m[2]!;
  }
  return caps;
}

export interface ExecResult {
  /** True when the process ran and exited 0. */
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  /** Why it did not run to a clean exit: `ENOENT`, `timeout`, `exit 3`. */
  error: string | null;
}

/** Captured stdout of `execCapture`: more is cut off and the command stopped. */
const EXEC_CAPTURE_MAX_BYTES = 8 * 1024 * 1024;

/** Stdout as `readline` gave it before: lines without their `\n` (or `\r\n`), joined by `\n`. */
function joinedLines(bytes: Uint8Array): string {
  const text = Buffer.from(bytes).toString("utf8");
  const lines = text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  if (lines.at(-1) === "") lines.pop();
  return lines.join("\n");
}

/**
 * Runs a short command and captures its output, for `Harness.probe` (`claude --version`). Exact
 * env, own process group, killed as a tree at the timeout and when it ends, stdout capped at
 * 8 MiB. Through `launcher.exec` (default: the bound launcher). Never rejects for a command that
 * fails; rejects with `LauncherError` for a spec no launcher may start. With `runAs` it runs as
 * that user, held for the engine's sweep, through the same privilege drop as a harness child.
 */
export async function execCapture(
  bin: string,
  args: string[],
  opts: {
    env: Record<string, string>;
    timeoutMs?: number;
    cwd?: string;
    stdin?: string;
    runAs?: RunAs | null;
    launcher?: Launcher;
  },
): Promise<ExecResult> {
  const r = await (opts.launcher ?? currentLauncher()).exec({
    label: `exec:${bin}`,
    argv: [bin, ...args],
    env: opts.env,
    // A relative or absent cwd is the app's own, as before the launcher.
    cwd: resolve(opts.cwd ?? process.cwd()),
    as: opts.runAs ? runIdentity(opts.runAs) : HOST,
    timeoutMs: opts.timeoutMs ?? 10_000,
    killGraceMs: 500,
    maxOutputBytes: EXEC_CAPTURE_MAX_BYTES,
    ...(opts.stdin !== undefined ? { input: opts.stdin } : {}),
  });
  const error = r.spawnError
    ? r.spawnError
    : r.timedOut
      ? "timeout"
      : r.overflow
        ? "output too large"
        : r.code === 0
          ? null
          : r.signal
            ? `signal ${r.signal}`
            : `exit ${r.code}`;
  return {
    ok: error === null,
    code: r.code,
    stdout: joinedLines(r.stdout),
    stderr: r.stderr,
    error,
  };
}
