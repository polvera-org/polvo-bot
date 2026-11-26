// Process helpers for harness adapters that are not the launcher itself: what a limit stop
// means, a short captured command (`execCapture`), the capability probe. The process plumbing is
// the local launcher's (local/); its old names are re-exported from here for the callers that
// still import them from this file.
import {
  dropPrivileges,
  nodeSpawn,
  SETPRIV_BIN,
  spawnHarness,
  type ProcExit,
  type SpawnFn,
} from "./local/index.js";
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
 * `setprivBin` is for tests, like `dropPrivileges`' own.
 */
export function probeChildCaps(
  runAs: RunAs | null | undefined,
  { spawnFn = nodeSpawn, setprivBin = SETPRIV_BIN }: { spawnFn?: SpawnFn; setprivBin?: string } = {},
): Promise<Record<string, string>> {
  const cmd = dropPrivileges("/bin/cat", ["/proc/self/status"], runAs, setprivBin);
  return new Promise((resolve, reject) => {
    const child = spawnFn(cmd.bin, cmd.args, {
      env: { PATH: "/usr/bin:/bin" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout!.on("data", (b: Buffer | string) => {
      out += String(b);
    });
    child.stderr!.on("data", (b: Buffer | string) => {
      err += String(b);
    });
    child.on("error", (e: NodeJS.ErrnoException) =>
      reject(new Error(`cap probe could not start: ${e.code ?? e.message}`)),
    );
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`cap probe exited ${code}: ${err.trim().slice(0, 200)}`));
        return;
      }
      const caps: Record<string, string> = {};
      for (const m of out.matchAll(/^(Cap\w+):\s*([0-9a-f]+)$/gm)) {
        if (CAP_FIELDS.includes(m[1]!)) caps[m[1]!] = m[2]!;
      }
      resolve(caps);
    });
  });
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

/**
 * Runs a short command and captures its output, for `Harness.probe` (`claude --version`). Exact
 * env, own process group, killed as a tree at the timeout. Never rejects. With `runAs` it runs as
 * that user, through the same privilege drop as a harness child.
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
    spawnFn?: SpawnFn;
  },
): Promise<ExecResult> {
  const lines: string[] = [];
  const proc = spawnHarness({
    bin,
    args,
    env: opts.env,
    onLine: (line) => lines.push(line),
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    ...(opts.stdin !== undefined ? { stdin: opts.stdin } : {}),
    ...(opts.runAs ? { runAs: opts.runAs } : {}),
    ...(opts.spawnFn ? { spawnFn: opts.spawnFn } : {}),
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void proc.cancel(500);
  }, opts.timeoutMs ?? 10_000);
  const exit = await proc.exit;
  clearTimeout(timer);
  const error = exit.spawnError
    ? exit.spawnError
    : timedOut
      ? "timeout"
      : exit.code === 0
        ? null
        : exit.signal
          ? `signal ${exit.signal}`
          : `exit ${exit.code}`;
  return {
    ok: error === null,
    code: exit.code,
    stdout: lines.join("\n"),
    stderr: exit.stderrTail,
    error,
  };
}
