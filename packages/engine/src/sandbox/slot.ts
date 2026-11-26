// The host side of one sandbox slot (contract G8, design §6.9; review R-01, R-04, R-08).
//
// The rule: the host process (user `polvo`, which holds CAP_CHOWN and CAP_KILL) never walks,
// chowns or deletes anything a slot or a repository controls. Everything inside the slot's own
// folders is done AS the slot uid, which owns nothing else, so a planted symlink can only lead it
// to files it could already write. The host only ever creates and chowns two empty folders it has
// just made itself, in a parent no one else can write.
//
// Layout, under DATA/untrusted/ (polvo:polvo 0711, made by the workspace image's entrypoint):
//   bin/            polvo 0755: the `pnpm` fallback every slot finds last on its PATH
//   slot-<uid>/     polvo 0711: the slot may enter, never list or create
//     home/         <uid>:<uid> 0700: HOME, TMPDIR, the pnpm caches
//     work/         <uid>:<uid> 0700: the copy of the committed tree the commands run in
//     cache/        <uid>:<uid> 0700: turbo's cache and the pnpm store (TURBO_CACHE_DIR,
//                   npm_config_store_dir); empty, or a pull request's cache lent for the batch
// and under DATA/untrusted-cache/ (polvo:polvo 0700, made by the engine):
//   <sha256>/       polvo-owned: one pull request's cache between batches (github-loop §2.1)
//
// A pull request's cache (`exec`'s `cache.key`): between batches it is the host's, in a folder no
// slot can reach. For a batch it is renamed into the slot's `cache/` (one rename, same file
// system) and chowned to the slot, a tree the host owns and nobody else can write. After the
// batch, once every process of the slot is dead and its HOME and copy are wiped, the slot's own
// `find` checks that every entry is the slot's (or the host's) and that no file has a second
// link (a link to a file elsewhere would carry that file's inode into the host's folder); then
// the host takes the tree back (chown to itself, a walk that never follows a link) and renames it
// home. Anything off, or over CACHE_MAX_BYTES, and the cache is dropped: wiped as the slot.
//
// The copy: `git archive <HEAD>` of the session's checkout, run as the SPACE's uid (who may read
// it), piped into `tar -x` run as the SLOT uid. No chown of the checkout, no walk, no link
// followed by a privileged process; the checkout that gets committed is never written.
//
// The copy's git: a check such as "what changed against the base" needs a repository. The slot
// gets one of its own, never the checkout's `.git`: `git pack-objects` of the change's commits
// (merge base to head, each with its whole tree), run as the space's uid, piped into
// `git index-pack` in a fresh `git init` as the slot (`copyHistory`). Objects only: no config, no
// remote, no credential, no hook, no ref but a detached HEAD and, when the base branch is named,
// `refs/remotes/origin/<base>` at the merge base. History before the merge base is cut
// (`.git/shallow`). The walk reads the checkout's `.git`, which the fixer can write: `buildGitEnv`
// turns off grafts, replace refs and the commit-graph file, each of which could give the head
// another branch's commit as a parent and so ship that commit's tree.
import type { Stats } from "node:fs";
import { chmod, lchown, lstat, mkdir, readdir, rename, rm, rmdir, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable, Writable } from "node:stream";

import type { ProcessLimits } from "@polvo/kernel";
import { HOST, LauncherError, currentLauncher, runIdentity, type Launcher } from "@polvo/kernel/harness";
import type { RunAs } from "@polvo/workspaces";

import { netnsArgv } from "./netns.js";
import type { StepRuntime } from "./runtime.js";
import { ensureHostDir, ensureSlotDir, SlotError, wipe } from "./slot-dirs.js";
import { killUidProcesses } from "./slot-procs.js";
import { BASE_PATH, SHIM } from "./slot-scripts.js";

export {
  CACHE_MAX_AGE_MS,
  CACHE_MAX_BYTES,
  cacheDirOf,
  cacheRoot,
  lendCache,
  stowCache,
  sweepCaches,
  type StowResult,
} from "./slot-cache.js";
export {
  MAX_HISTORY_COMMITS,
  SANDBOX_OUTPUT_BYTES,
  copyCommitted,
  copyHistory,
  historyPlan,
  resolveHead,
  runStep,
  type CopiedHistory,
} from "./slot-copy.js";
export {
  SlotError,
  ensureHostDir,
  ensureSlotDir,
  housekeeping,
  wipe,
  type SlotErrorCode,
} from "./slot-dirs.js";
export { killUidProcesses, stopUidProcesses, uidHasProcesses } from "./slot-procs.js";

/**
 * Per-process caps for everything the slot runs (R-04). No `--as`: Node reserves far more address
 * space than it uses (the V8 cage, WebAssembly guard regions in undici's parser), so an address
 * space cap aborts ordinary `pnpm`, `tsc` and `vitest`. RLIMIT_DATA counts only private writable
 * memory actually mapped, so it caps what a process really takes. `--nproc` is per uid, and the
 * slot's uid is leased to one batch at a time. A cgroup (MemoryMax for the whole batch) would be
 * better, but the API runs as an unprivileged user that cannot create systemd scopes.
 *
 * Sized for a monorepo's checks (docs/plans/github-autofix.spike.md): RLIMIT_DATA also counts the
 * code range each V8 isolate reserves, so at 4 GiB Node starts at most ~6 worker threads (pnpm's
 * install pool crashed on a 12-CPU host) and typed lint of a large repo (~6 GiB in one process)
 * cannot fit; 8 GiB fits both. A test run with turbo and vitest workers reached ~512 tasks, so
 * `--nproc` is 1024. The sandbox runs only a fix's checks, so these caps reach nothing else.
 */
export const SLOT_LIMITS: Readonly<ProcessLimits> = Object.freeze({
  processes: 1024,
  dataBytes: 8589934592,
  fileBytes: 1073741824,
  openFiles: 4096,
});
/** V8 then fails with a clean heap error before RLIMIT_DATA fails a malloc. */
const NODE_HEAP_MB = 3072;

export interface SlotPaths {
  dir: string;
  home: string;
  work: string;
  tmp: string;
  /** turbo's cache and the pnpm store: empty, or a pull request's cache for this batch. */
  cache: string;
}

export const slotPaths = (dataDir: string, uid: number): SlotPaths => {
  const dir = path.join(dataDir, "untrusted", `slot-${uid}`);
  const home = path.join(dir, "home");
  return { dir, home, work: path.join(dir, "work"), tmp: path.join(home, ".tmp"), cache: path.join(dir, "cache") };
};

export const shimDir = (dataDir: string) => path.join(dataDir, "untrusted", "bin");

/** System bins, Node's own folder (npm, a global pnpm), then the shim folder. */
export function sandboxPath(dataDir: string, nodeBin = path.dirname(process.execPath)): string {
  const dirs = [...BASE_PATH];
  if (!dirs.includes(nodeBin)) dirs.push(nodeBin);
  dirs.push(shimDir(dataDir));
  return dirs.join(":");
}

/** The whole env of a step, built from nothing: no secret, no host variable. */
export function sandboxEnv(dataDir: string, p: SlotPaths, nodeBin?: string): Record<string, string> {
  return {
    PATH: sandboxPath(dataDir, nodeBin),
    HOME: p.home,
    TMPDIR: p.tmp,
    LANG: "C.UTF-8",
    CI: "1",
    // Defaults, not walls: no lifecycle scripts, and the installed pnpm runs whatever version the
    // repo's packageManager names (pnpm 10 would otherwise download that version into HOME, which
    // needs the network a slot may not have). A repo's pnpm-workspace.yaml overrides both
    // (`ignoreScripts`, `managePackageManagerVersions`); that gains it nothing a step's own command
    // could not do. The walls are the slot uid and the egress filter (re-check R3).
    npm_config_ignore_scripts: "true",
    npm_config_manage_package_manager_versions: "false",
    NODE_OPTIONS: `--max-old-space-size=${NODE_HEAP_MB}`,
    // No node compile cache (dev-harness review M2); TMPDIR is the slot's own anyway.
    NODE_DISABLE_COMPILE_CACHE: "1",
    // pnpm sizes its worker pool from the host's CPU count; each worker is a V8 isolate under
    // RLIMIT_DATA, so a fixed pool keeps an install from depending on the host (spike §3.1).
    PNPM_MAX_WORKERS: "4",
    // turbo phones home on every run; with no network it only fails, but it should not try.
    TURBO_TELEMETRY_DISABLED: "1",
    // The slot's cache folder (a pull request's cache when one is lent): turbo's task cache and
    // pnpm's store, so a later batch of the same pull request reuses what an earlier one built.
    TURBO_CACHE_DIR: path.join(p.cache, "turbo"),
    npm_config_store_dir: path.join(p.cache, "pnpm-store"),
    // Plain output: the failure text is compared from try to try, and colour codes in it made the
    // same failure read differently (github-loop §0).
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    // Says "this is Polvo's check sandbox" to a repo's own scripts, so one can run lighter here:
    // this repo's `pnpm check:changed` runs turbo one task at a time (soak1 re-run, OOM kills).
    POLVO_SANDBOX: "1",
  };
}

/** One command of a slot, as `SlotOps.exec` starts it. */
export interface SlotExec {
  argv: string[];
  /** Who runs it: a slot uid, or the space's uid for git reads. Null: the API's own user. */
  as: RunAs | null;
  /** Under SLOT_LIMITS. */
  limits: boolean;
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Bytes of output kept, the last ones. Default 16 KiB. */
  max?: number;
  /** It may create a user namespace: the step's network namespace launcher only (netns.ts). */
  userNamespace?: boolean;
  /** Written to stdin, which is then closed. Default: nothing. */
  input?: string | Readable;
  /** Stdout goes here; `output` then holds the tail of stderr alone. */
  output?: Writable;
}

export interface RunResult {
  code: number | null;
  timedOut: boolean;
  /** The tail of stdout and stderr together (stderr alone with `SlotExec.output`). */
  output: string;
}

/** What the host does. Injectable so the ownership logic is tested on any OS. */
export interface SlotOps {
  /**
   * Runs one command to its end; its whole process group is killed on the timeout, the signal
   * and its exit. Never rejects for a command that fails or cannot start: that is the result.
   */
  exec(o: SlotExec): Promise<RunResult>;
  /** What isolates a step (runtime.ts): the network namespace launcher today. */
  runtime: StepRuntime;
  lstat(p: string): Promise<Stats | null>;
  /** One level, never recursive. */
  mkdir(p: string, mode: number): Promise<void>;
  chmod(p: string, mode: number): Promise<void>;
  /** Never follows a link. Only ever called on a folder the host has just made. */
  lchown(p: string, uid: number, gid: number): Promise<void>;
  writeFile(p: string, data: string, mode: number): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** The names in a folder. Only ever called on a folder the host owns. */
  readdir(p: string): Promise<string[]>;
  /** Removes an empty folder. */
  rmdir(p: string): Promise<void>;
  /** Removes a tree the host owns, never following a link. */
  rmTree(p: string): Promise<void>;
  /** Sets a folder's times (a cache's last use). */
  touch(p: string, at: Date): Promise<void>;
  /** Kills every process of `uid`, as `uid`. True when none is left. */
  killUid(uid: number): Promise<boolean>;
  /** The API's own uid: the owner the host expects of the folders it keeps. */
  selfUid: number;
}

/**
 * `o` through the launcher's `exec`: as the slot or the space (the launcher's privilege drop, and
 * its hold of that user for the command's life), under SLOT_LIMITS when asked, its group killed at
 * the end. A command the launcher refuses is a failed result, like one that cannot start.
 */
export async function slotExec(launcher: Launcher, o: SlotExec): Promise<RunResult> {
  const r = await launcher
    .exec({
      label: o.as ? `sandbox:${o.as.uid}` : "sandbox:host",
      argv: o.argv,
      env: o.env,
      cwd: o.cwd,
      as: o.as ? runIdentity(o.as) : HOST,
      limits: o.limits ? SLOT_LIMITS : null,
      ...(o.userNamespace ? { local: { userNamespace: true } } : {}),
      timeoutMs: Math.max(1000, o.timeoutMs),
      killGraceMs: 0,
      ...(o.input !== undefined ? { input: o.input } : {}),
      ...(o.output ? { output: o.output, stderr: "tail" as const } : { stderr: "merge" as const }),
      maxOutputBytes: o.max ?? 16 * 1024,
      overflow: "tail",
      ...(o.signal ? { signal: o.signal } : {}),
    })
    .catch((err: unknown) => {
      if (err instanceof LauncherError) return err;
      throw err;
    });
  if (r instanceof LauncherError)
    return { code: null, timedOut: false, output: `refused: ${r.message}` };
  const text = o.output ? r.stderr : Buffer.from(r.stdout).toString("utf8");
  return {
    // A failed `output` fails the command, also one that exited 0: its stdout was cut short.
    code: r.outputError && r.code === 0 ? null : r.code,
    timedOut: r.timedOut,
    output: r.spawnError
      ? `${text}\nspawn failed: ${r.spawnError}`
      : r.outputError
        ? `${text}\noutput failed: ${r.outputError}`
        : text,
  };
}

export function defaultSlotOps(launcher: Launcher = currentLauncher()): SlotOps {
  return {
    exec: (o) => slotExec(launcher, o),
    runtime: {
      // The step starts as the slot, under the limits, through `exec` (runStep): this only adds
      // the namespace. The launcher's drop lets it make a user namespace; inside, it refuses one
      // to the step (NO_USERNS).
      command: ({ argv, uid, network }) => {
        const [bin, ...args] = netnsArgv(argv, {
          uid,
          relay: network.kind === "proxy" ? { port: network.port, socket: network.socket } : null,
        });
        return { bin: bin!, args };
      },
    },
    lstat: (p) => lstat(p).catch(() => null), // ignore: missing reads as null
    mkdir: async (p, mode) => {
      await mkdir(p, { mode });
    },
    chmod: (p, mode) => chmod(p, mode),
    lchown: (p, uid, gid) => lchown(p, uid, gid),
    writeFile: (p, data, mode) => writeFile(p, data, { mode, flag: "wx" }),
    rename: (a, b) => rename(a, b),
    readdir: (p) => readdir(p),
    rmdir: (p) => rmdir(p),
    rmTree: (p) => rm(p, { recursive: true, force: true }),
    touch: (p, at) => utimes(p, at, at),
    killUid: (uid) => killUidProcesses(uid, launcher),
    selfUid: process.getuid?.() ?? 0,
  };
}

// --- the slot's folders -----------------------------------------------------------------------

/** The `pnpm` shim, rewritten atomically when it differs. */
export async function ensureShim(ops: SlotOps, dataDir: string): Promise<void> {
  const dir = shimDir(dataDir);
  await ensureHostDir(ops, path.dirname(dir), 0o711);
  await ensureHostDir(ops, dir, 0o755);
  const tmp = path.join(dir, `.pnpm-${process.pid}-${Date.now()}`);
  await ops.writeFile(tmp, SHIM, 0o755);
  await ops.rename(tmp, path.join(dir, "pnpm"));
}

/** Kills what the slot left and empties its folders, as the slot. False: the slot is not clean. */
export async function cleanSlot(ops: SlotOps, p: SlotPaths, uid: number): Promise<boolean> {
  // ignore: false is the answer: the slot is not clean, and the caller quarantines it
  if (!(await ops.killUid(uid).catch(() => false))) return false;
  return wipe(ops, p, uid, [p.home, p.work, p.cache]);
}

/** Makes the slot's folders and cleans them. Throws SlotError when the slot cannot be made clean. */
export async function prepareSlot(ops: SlotOps, dataDir: string, uid: number): Promise<SlotPaths> {
  const p = slotPaths(dataDir, uid);
  await ensureHostDir(ops, path.dirname(p.dir), 0o711);
  await ensureHostDir(ops, p.dir, 0o711);
  await ensureSlotDir(ops, p.home, uid);
  await ensureSlotDir(ops, p.work, uid);
  await ensureSlotDir(ops, p.cache, uid);
  if (!(await cleanSlot(ops, p, uid))) throw new SlotError(`slot ${uid} could not be cleaned`);
  return p;
}
