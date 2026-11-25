// Process plumbing shared by harness adapters: privilege drop, own process group, line reader,
// tree kill. No knowledge of any CLI. Ported from cib:apps/agentd/src/harness/proc.ts.
import { spawn, type ChildProcess } from "node:child_process";
import { isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import type { Writable } from "node:stream";
import { sleep } from "@polvo/base";
import { isErrno } from "@polvo/base/node";

import type { ProcessLimits, RunAs } from "../points/harness.js";

/** spawn-compatible; tests inject fakes that return a ChildProcess-shaped emitter. */
export type SpawnFn = (bin: string, args: string[], opts: Record<string, unknown>) => ChildProcess;

const STDERR_TAIL_CHARS = 4096;
const POLL_MS = 20;
const HARD_STOP_MS = 5000;
export const SETPRIV_BIN = "/usr/bin/setpriv";
/** util-linux, next to setpriv (workspace container design 4.1). */
export const PRLIMIT_BIN = "/usr/bin/prlimit";
/** util-linux too. Sets the child's `oom_score_adj` (agent's computer design 3.5, G3). */
export const CHOOM_BIN = "/usr/bin/choom";
/**
 * The OOM score of every run child: the container shares one memory limit with the API, so under
 * pressure the kernel kills a run's process first. A run user may raise it, never lower it (spike 3).
 */
export const RUN_OOM_SCORE = 800;

/** Debian's python3: the image has it (Dockerfile `base`), the homelab install adds it. */
export const PYTHON_BIN = "/usr/bin/python3";
/**
 * `python3 NO_USERNS bin args` runs `bin args` unable to create a user namespace: it sets
 * no-new-privs, adds a seccomp filter that answers EPERM to `unshare` and `clone` with
 * CLONE_NEWUSER (clone3 is ENOSYS under the container's profile already), then execs. Native and
 * compat syscall numbers of x86_64 (x32 too), i386, aarch64 and arm; any other architecture is
 * killed. The filter is inherited by every descendant and cannot be removed. `-I -S`: no
 * environment, user site or current folder reaches the interpreter. One line, fixed text. Exits
 * 125 when the filter cannot be set, 127 when `bin` cannot be started (as setpriv does).
 */
export const NO_USERNS = [
  "-I",
  "-S",
  "-c",
  [
    "import ctypes,os,struct,sys",
    // Per architecture, six instructions: arch, nr (x32 bit masked), unshare or clone -> check.
    "A=((0xc000003e,272,56,0xbfffffff),(0x40000003,310,120,0xffffffff),(0xc00000b7,97,220,0xffffffff),(0x40000028,337,120,0xffffffff))",
    "P=[x for k,(a,u,c,m) in enumerate(A) for x in ((32,0,0,4),(21,0,4,a),(32,0,0,0),(84,0,0,m),(21,20-6*k,0,u),(21,19-6*k,21-6*k,c))]",
    // 24 kill (unknown arch); 25 load flags; 26 CLONE_NEWUSER set -> 28 EPERM, else 27 allow.
    "P+=[(6,0,0,0x80000000),(32,0,0,16),(69,1,0,0x10000000),(6,0,0,0x7fff0000),(6,0,0,0x50001)]",
    "b=b''.join(struct.pack('HBBI',*p) for p in P)",
    "F=type('F',(ctypes.Structure,),{'_fields_':[('n',ctypes.c_ushort),('f',ctypes.c_char_p)]})",
    "c=ctypes.CDLL(None,use_errno=True)",
    "e=c.prctl(38,1,0,0,0) or c.prctl(22,2,ctypes.byref(F(len(P),b)),0,0)",
    "e and (sys.stderr.write('polvo: could not refuse user namespaces: '+os.strerror(ctypes.get_errno())+'\\n'),os._exit(125))",
    "sys.excepthook=lambda t,v,tb:(sys.stderr.write('polvo: could not start '+sys.argv[1]+': '+str(v)+'\\n'),os._exit(127))",
    "os.execvp(sys.argv[1],sys.argv[1:])",
  ].join(";"),
] as const;

/**
 * The one setpriv command line for running `bin args` as `runAs`. Every child that runs as a run
 * user goes through here: harness spawns (`spawnHarness`, `execCapture`, `probeChildCaps`) and,
 * through `@polvo/workspaces`' `privilegedCommand`, git, file helpers, checks and sandbox slots.
 * `null` runs `bin args` as the current user (development, `POLVO_ISOLATION=none`). Linux only.
 *
 * The flags, and why:
 * - `--inh-caps=-all --ambient-caps=-all --bounding-set=-all`: mandatory. Node's
 *   `spawn({ uid, gid })` from a parent holding ambient capabilities (the unit's SETUID, SETGID,
 *   SETPCAP, KILL, CHOWN) leaves them in the child; without these three flags the child keeps all
 *   five (spike S1, item 3).
 * - `--clear-groups`, not `--init-groups`: the run user reaches every shared folder through its
 *   primary gid, which `--regid` sets (pool users are created with a group of their own number and
 *   no other membership; space folders are `polvo:<space gid>` 2750/2770). Supplementary groups
 *   would only add access nobody planned, and `--init-groups` also fails for a uid without a
 *   passwd entry. Clearing needs no NSS lookup and gives a child exactly one group.
 * - `--no-new-privs`: no run user legitimately runs a setuid or file-capability binary. The
 *   homelab unit (`NoNewPrivileges=yes`) and the container (`no-new-privileges`) already set it on
 *   the parent, so there it changes nothing; here it holds for any parent that forgot. *
 * Then `NO_USERNS`: the child may not create a user namespace (review M1). The container's seccomp
 * profile allows one to every uid, because sandbox steps need it (engine sandbox/netns.ts), and
 * inside one a process holds CAP_NET_ADMIN over the kernel's nf_tables and netlink code. Only the
 * sandbox launcher passes `allowUserNamespace`; it refuses its command the same way, inside.
 */
export function dropPrivileges(
  bin: string,
  args: string[],
  runAs: RunAs | null | undefined,
  setprivBin: string = SETPRIV_BIN,
  o: { allowUserNamespace?: boolean } = {},
): { bin: string; args: string[] } {
  if (!runAs) return { bin, args };
  if (!o.allowUserNamespace) [bin, args] = [PYTHON_BIN, [...NO_USERNS, bin, ...args]];
  return {
    bin: setprivBin,
    args: [
      `--reuid=${runAs.uid}`,
      `--regid=${runAs.gid}`,
      "--clear-groups",
      "--inh-caps=-all",
      "--ambient-caps=-all",
      "--bounding-set=-all",
      "--no-new-privs",
      "--",
      bin,
      ...args,
    ],
  };
}

/**
 * `bin args` under `limits` (W12): `prlimit` sets them on itself, soft and hard, then execs the
 * command, so every process the child starts inherits them. Put inside the privilege drop
 * (`dropPrivileges(prlimit ...)`), as the sandbox slots do, so the run user can only lower them.
 */
export function withProcessLimits(
  bin: string,
  args: string[],
  limits: ProcessLimits | null | undefined,
  prlimitBin: string = PRLIMIT_BIN,
): { bin: string; args: string[] } {
  if (!limits) return { bin, args };
  return {
    bin: prlimitBin,
    args: [
      `--nproc=${limits.processes}`,
      `--data=${limits.dataBytes}`,
      `--fsize=${limits.fileBytes}`,
      `--nofile=${limits.openFiles}`,
      "--",
      bin,
      ...args,
    ],
  };
}

/**
 * `bin args` with `oom_score_adj` at `score`, through `choom`, which every process the child starts
 * inherits. Goes innermost: `setpriv … -- prlimit … -- choom -n 800 -- bin`, so it runs as the run
 * user and adds no step on the root side (spike 3).
 */
export function withOomScore(
  bin: string,
  args: string[],
  score: number | null | undefined,
  choomBin: string = CHOOM_BIN,
): { bin: string; args: string[] } {
  if (score === null || score === undefined) return { bin, args };
  if (!Number.isInteger(score) || score < -1000 || score > 1000)
    throw new Error(`oom score must be an integer from -1000 to 1000, got ${score}`);
  return { bin: choomBin, args: ["-n", String(score), "--", bin, ...args] };
}

/**
 * Refuses a bare binary name when the child's PATH has a folder inside its HOME (G4). A computer
 * run puts tool homes on PATH, and HOME is shared with the space's untrusted runs, so a name looked
 * up there could be a program a run planted. Harness CLIs come from `/opt/polvo-harness` by
 * absolute path. Returns the reason, or null when `bin` is safe to start.
 */
export function binOutsideHomeError(bin: string, env: Record<string, string>): string | null {
  if (isAbsolute(bin)) return null;
  const home = env.HOME;
  if (!home) return null;
  const inHome = (env.PATH ?? "")
    .split(":")
    .some((dir) => dir === home || dir.startsWith(home.endsWith("/") ? home : `${home}/`));
  return inHome
    ? `"${bin}" is not an absolute path and the child's PATH reaches into its HOME`
    : null;
}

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
  { spawnFn = spawn, setprivBin = SETPRIV_BIN }: { spawnFn?: SpawnFn; setprivBin?: string } = {},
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

type QueueNode<T> = { ev: T; next: QueueNode<T> | null };

/** Single-consumer async queue. `put` after `close` is ignored; the iterable ends once drained and closed. */
export interface EventQueue<T> {
  put(ev: T): void;
  close(): void;
  iterable: AsyncGenerator<T, void>;
}

export function eventQueue<T = unknown>(): EventQueue<T> {
  let head: QueueNode<T> | null = null;
  let tail: QueueNode<T> | null = null;
  let closed = false;
  let wake: (() => void) | null = null;
  const signal = () => {
    if (!wake) return;
    const w = wake;
    wake = null;
    w();
  };
  async function* drain(): AsyncGenerator<T, void> {
    for (;;) {
      if (head) {
        const node: QueueNode<T> = head;
        head = node.next;
        if (!head) tail = null;
        yield node.ev;
      } else if (closed) {
        return;
      } else {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    }
  }
  return {
    put(ev: T) {
      if (closed) return;
      const node: QueueNode<T> = { ev, next: null };
      if (tail) tail.next = node;
      else head = node;
      tail = node;
      signal();
    },
    close() {
      closed = true;
      signal();
    },
    iterable: drain(),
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

export interface ProcExit {
  code: number | null;
  signal: string | null;
  /** The last 4096 characters of stderr. Raw; the caller redacts. */
  stderrTail: string;
  /** Set when the binary could not be started (`ENOENT`, `EACCES`). */
  spawnError: string | null;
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
 * the child's PATH reaches into its HOME (`binOutsideHomeError`).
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
  spawnFn = spawn,
}: SpawnHarnessOptions): SpawnedHarness {
  const unsafe = binOutsideHomeError(bin, env);
  if (unsafe) throw new Error(`harness spawn: ${unsafe}`);
  const scored = withOomScore(bin, args, oomScore);
  const limited = withProcessLimits(scored.bin, scored.args, limits);
  const cmd = dropPrivileges(limited.bin, limited.args, runAs);
  const child = spawnFn(cmd.bin, cmd.args, {
    cwd,
    env,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderrTail = "";
  let spawnError: string | null = null;
  let cancelled = false;
  let cancelPromise: Promise<void> | null = null;

  const exit = new Promise<ProcExit>((resolve) => {
    let childResult: { code: number | null; signal: string | null } | null = null;
    let linesDone = false;
    const settle = () => {
      if (childResult && linesDone) resolve({ ...childResult, stderrTail, spawnError });
    };
    child.on("error", (err: NodeJS.ErrnoException) => {
      spawnError = err.code || err.message;
      if (child.pid === undefined) {
        childResult = { code: null, signal: null };
        linesDone = true;
        settle();
      }
    });
    child.on("close", (code: number | null, signal: string | null) => {
      childResult = { code, signal };
      settle();
    });
    const rl = createInterface({ input: child.stdout!, crlfDelay: Infinity });
    rl.on("line", (line) => onLine?.(line));
    rl.on("close", () => {
      linesDone = true;
      settle();
    });
  });

  child.stderr!.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-STDERR_TAIL_CHARS);
  });
  child.stdin!.on("error", () => {});
  if (stdinMode !== "open") child.stdin!.end(stdin);

  const pid = child.pid;
  const signalGroup = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid!, sig);
    } catch {
      // ignore: the group is already gone
    }
  };
  const groupAlive = () => {
    try {
      process.kill(-pid!, 0);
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
      signalGroup("SIGTERM");
      const started = Date.now();
      let killed = false;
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
    cancel,
    exit,
    wasCancelled: () => cancelled,
    stdin: stdinMode === "open" ? child.stdin! : null,
  };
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
