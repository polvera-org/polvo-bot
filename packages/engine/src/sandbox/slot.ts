// The host side of one sandbox slot (contract G8, design §6.9; review R-01, R-04, R-08).
//
// The rule: the host process (user `polvo`, which holds CAP_CHOWN and CAP_KILL) never walks,
// chowns or deletes anything a slot or a repository controls. Everything inside the slot's own
// folders is done AS the slot uid, which owns nothing else, so a planted symlink can only lead it
// to files it could already write. The host only ever creates and chowns two empty folders it has
// just made itself, in a parent no one else can write.
//
// Layout, under DATA/untrusted/ (polvo:polvo 0711, made by `deploy.sh install`):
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
import { spawn } from "node:child_process";
import type { Stats } from "node:fs";
import { createHash } from "node:crypto";
import { chmod, lchown, lstat, mkdir, readdir, rename, rm, rmdir, utimes, writeFile } from "node:fs/promises";
import path from "node:path";

import { holdRunUser } from "@polvo/kernel/harness";
import { buildGitEnv, privilegedCommand, type RunAs } from "@polvo/workspaces";

import { netnsArgv } from "./netns.js";
import type { StepNetwork, StepRuntime } from "./runtime.js";

export const SANDBOX_OUTPUT_BYTES = 64 * 1024;
export const PRLIMIT = "/usr/bin/prlimit";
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
export const SLOT_LIMITS = [
  "--nproc=1024",
  "--data=8589934592",
  "--fsize=1073741824",
  "--nofile=4096",
] as const;
/** V8 then fails with a clean heap error before RLIMIT_DATA fails a malloc. */
const NODE_HEAP_MB = 3072;
const BASE_PATH = ["/usr/local/bin", "/usr/bin", "/bin"];
const COPY_TIMEOUT_MS = 5 * 60_000;
/** At most this many commits between the merge base and the head go into the copy's history. */
export const MAX_HISTORY_COMMITS = 1000;
const HOUSEKEEPING_TIMEOUT_MS = 2 * 60_000;

/** `cd` to the copy and make TMPDIR as the slot, then the command. Fixed text; the command is $3. */
const STEP_SCRIPT = 'cd -- "$1" || exit 125; mkdir -p -- "$2" || exit 125; exec /bin/sh -c "$3"';
/**
 * As the space's uid, in the checkout's git dir ($1): `base <merge base of $3 and $2>` (empty when
 * there is no base or none in common), then, when at most $4 commits lie between them, every
 * commit of `<merge base>..$2` and the boundary commits (`-<sha>`), from `rev-list --boundary`.
 * Arguments are full commit ids and a number; it reads, never writes.
 */
const HISTORY_PLAN_SCRIPT = [
  'd=$1; rev=$2; base=$3; max=$4',
  'G() { git --no-pager --git-dir="$d" "$@"; }',
  "mb=",
  'if [ -n "$base" ]; then mb=$(G merge-base "$base" "$rev" 2>/dev/null) || mb=; fi',
  'echo "base $mb"',
  '[ -n "$mb" ] || exit 0',
  'n=$(G rev-list --count "$rev" "^$mb") || exit 1',
  '[ "$n" -le "$max" ] || exit 0',
  'exec git --no-pager --git-dir="$d" rev-list --boundary "$rev" "^$mb"',
].join("\n");
/**
 * As the space's uid: a pack of the commits on stdin, each with every object of its tree (no
 * object is left out because an older commit has it: the slot has no older commit).
 */
const HISTORY_PACK_SCRIPT = [
  "set -e",
  'objects=$(git --no-pager --git-dir="$1" rev-list --objects --no-object-names --no-walk=unsorted --stdin)',
  'printf \'%s\\n\' "$objects" | git --no-pager --git-dir="$1" pack-objects --stdout -q',
].join("\n");
/**
 * As the slot, in its copy ($1): a repository of its own from the pack on stdin. HEAD detached at
 * $2; with a base ($3) and its branch name ($4), `refs/remotes/origin/$4` at the base; the
 * boundary commits (the rest) shallow. The index is the head's tree, refreshed against the copy;
 * a file `git archive` left out (`export-ignore`) is marked skip-worktree, not deleted.
 */
const HISTORY_INIT_SCRIPT = [
  "set -e",
  'cd -- "$1"; rev=$2; base=$3; ref=$4; shift 4',
  "git init -q --template=",
  "git index-pack --stdin >/dev/null",
  'for c in "$@"; do echo "$c"; done > .git/shallow',
  'git update-ref --no-deref HEAD "$rev"',
  'if [ -n "$base" ] && [ -n "$ref" ]; then git update-ref "refs/remotes/origin/$ref" "$base"; fi',
  'git read-tree "$rev"',
  "git ls-files -z --deleted | git update-index -z --skip-worktree --stdin",
  "git update-index -q --refresh >/dev/null || true",
].join("\n");
/**
 * Empties the slot's folders, as the slot. `chmod -R` and `find` never follow a link met in the
 * walk, and each folder itself must be a real directory. A folder the slot cannot empty fails
 * the wipe (the slot is then quarantined, never reused).
 */
const WIPE_SCRIPT = [
  'for d in "$@"; do',
  '  if [ -L "$d" ] || [ ! -d "$d" ]; then exit 2; fi',
  // No `--`: BSD chmod refuses it, and the paths are always absolute.
  '  case "$d" in /*) ;; *) exit 2 ;; esac',
  '  chmod -R u+rwX "$d" 2>/dev/null',
  '  find "$d" -mindepth 1 -delete || exit 1',
  '  chmod 0700 "$d" || exit 1',
  "done",
].join("\n");
/**
 * `left <uid>`: whether a process of that uid other than this shell is left (zombies aside), from
 * /proc, as that uid. The API cannot see other uids' processes on the homelab
 * (ProtectProc=invisible), but a uid sees its own. Builtins only, so the scan forks nothing that
 * would count itself. A status file that vanishes mid-scan is skipped.
 */
const LEFT_FN = [
  "left() {",
  '  for f in /proc/[0-9]*/status; do',
  '    p=${f#/proc/}; p=${p%/status}; [ "$p" = "$$" ] && continue',
  "    z=",
  "    while read -r k a b c d; do",
  "      case $k in",
  '        State:) [ "$a" = Z ] && z=1 ;;',
  '        Uid:) [ -z "$z" ] && { [ "$a" = "$1" ] || [ "$b" = "$1" ] || [ "$c" = "$1" ] || [ "$d" = "$1" ]; } && return 0; break ;;',
  "      esac",
  '    done 2>/dev/null < "$f"',
  "  done",
  "  return 1",
  "}",
  // No /proc to read: nothing can be told, which must never read as "none left".
  "[ -r /proc/self/status ] || exit 3",
].join("\n");
/**
 * Kills every process of the slot's uid, as that uid (R-08), then checks that none is left.
 * `kill -9 -1` reaches every process the caller may signal except itself, so a double fork or
 * `setsid` does not escape it. Its exit status cannot say whether anything was left: the kernel
 * answers success while any other process exists in the PID namespace, signalled or not (found
 * while fixing foundation review M1), so `left` asks /proc. Argument: the uid.
 */
const KILL_SCRIPT = `${LEFT_FN}
i=0
while [ $i -lt 20 ]; do
  kill -9 -1 2>/dev/null
  left "$1" || exit 0
  i=$((i+1)); sleep 0.1
done
exit 1`;
/**
 * The same, gently first (review N2: a space's run user once its last run has ended): SIGTERM to
 * every process of the uid, up to `$2` tenths of a second for them to go, then KILL_SCRIPT's loop.
 * The grace loop only ever ends early, never the script: SIGKILL is always sent at least once. A
 * process its own uid cannot see (not dumpable, under ProtectProc=invisible) would otherwise
 * ignore SIGTERM, read as "nothing left" and survive a sweep reported as confirmed (re-check 3 M1).
 * Arguments: the uid, the grace in tenths of a second.
 */
export const STOP_SCRIPT = `${LEFT_FN}
kill -15 -1 2>/dev/null
i=0
while [ $i -lt "$2" ]; do
  left "$1" || break
  i=$((i+1)); sleep 0.1
done
i=0
while [ $i -lt 20 ]; do
  kill -9 -1 2>/dev/null
  left "$1" || exit 0
  i=$((i+1)); sleep 0.1
done
exit 1`;
/**
 * Whether any process of the uid is left, asked as that uid (LEFT_FN). A word on stdout, because
 * setpriv failing also exits non-zero, and that must not read as "nothing is left".
 */
const BUSY_SCRIPT = `${LEFT_FN}
if left "$1"; then echo busy; else echo free; fi`;

/**
 * Node 26 ships no corepack, so pnpm is installed once by a privileged step, where a slot can run
 * it and never write it: the image runs `npm install -g` with the version from package.json's
 * packageManager, the plain host's operator does the same (deploy/homelab/README.md). By default a
 * slot downloads no pnpm (sandboxEnv); a repo can change that default, and the wall is the slot uid
 * and the egress filter, not this binary. This file only stands last on the PATH so that a host
 * without pnpm fails with a sentence instead of `pnpm: not found`.
 */
const SHIM = `#!/bin/sh
# polvo sandbox: found only when no pnpm is installed on this host. Written by polvo-api.
echo "polvo sandbox: pnpm is not installed on this host; an admin installs it once with npm install -g (deploy/homelab/README.md, Sandboxed checks)" >&2
exit 127
`;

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

/** Where pull requests' caches wait between batches: the host's, mode 0700. */
export const cacheRoot = (dataDir: string) => path.join(dataDir, "untrusted-cache");
/** A cache that grew past this is dropped after its batch, not kept (github-loop §2.1). */
export const CACHE_MAX_BYTES = 2 * 1024 ** 3;
/** A cache no batch used for this long is dropped. */
export const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/** The folder of one cache: per space, plugin and the plugin's key (a pull request). */
export const cacheDirOf = (dataDir: string, q: { spaceId: string; pluginId: string; key: string }) =>
  path.join(cacheRoot(dataDir), createHash("sha256").update(JSON.stringify([q.spaceId, q.pluginId, q.key])).digest("hex"));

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

/** What the host does. Injectable so the ownership logic is tested on any OS. */
export interface SlotOps {
  /**
   * The command line that runs `argv` as `as` (null: the API's own user), under SLOT_LIMITS when
   * `limits`. It may create a user namespace only with `allowUserNamespace`: the launcher's.
   */
  command(
    argv: string[],
    as: RunAs | null,
    limits: boolean,
    o?: { allowUserNamespace?: boolean },
  ): { bin: string; args: string[] };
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

export function defaultSlotOps(): SlotOps {
  const command: SlotOps["command"] = (argv, as, limits, o) => {
    const [bin, ...args] = limits ? [PRLIMIT, ...SLOT_LIMITS, "--", ...argv] : argv;
    return privilegedCommand(bin!, args, as, undefined, o);
  };
  return {
    command,
    runtime: {
      // The launcher's own drop may make a user namespace; it refuses one to the step (NO_USERNS).
      command: ({ argv, uid, network }) =>
        command(
          netnsArgv(argv, { uid, relay: network.kind === "proxy" ? { port: network.port, socket: network.socket } : null }),
          { uid, gid: uid },
          true,
          { allowUserNamespace: true },
        ),
    },
    lstat: (p) => lstat(p).catch(() => null),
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
    killUid: (uid) => killUidProcesses(uid),
    selfUid: process.getuid?.() ?? 0,
  };
}

// --- processes ---------------------------------------------------------------------------------

/** As root or as the API's own uid, `kill -1` would reach the API itself. */
function refuseOwnUid(uid: number): void {
  if (!Number.isInteger(uid) || uid <= 0 || uid === process.getuid?.())
    throw new Error("refusing to signal as uid 0 or the API's own uid");
}

/**
 * Kills every process of `uid`, as `uid` (KILL_SCRIPT, through setpriv: no `command` a caller
 * swapped in), until none is left. True when none is. Used for a sandbox slot after each step
 * and for a deleted space's run user (apps/api purge.ts, foundation review M1). Throws for uid 0
 * and the API's own uid.
 */
export async function killUidProcesses(uid: number): Promise<boolean> {
  refuseOwnUid(uid);
  const cmd = privilegedCommand("/bin/sh", ["-c", KILL_SCRIPT, "polvo-kill", String(uid)], { uid, gid: uid });
  const r = await run(cmd, { cwd: "/", env: { PATH: BASE_PATH.join(":") }, timeoutMs: 30_000 });
  return r.code === 0;
}

/**
 * Stops every process of `uid`, as `uid` (STOP_SCRIPT): SIGTERM, `graceMs` for them to end, then
 * SIGKILL until none is left. True only when none is; false when that could not be confirmed.
 * Throws for uid 0 and the API's own uid. The engine's guard sweeps a space's run user with it
 * (runs/autonomy.ts, review N2), and checks the uid is that space's pool uid first.
 */
export async function stopUidProcesses(uid: number, o: { graceMs: number }): Promise<boolean> {
  refuseOwnUid(uid);
  const tenths = String(Math.max(0, Math.min(600, Math.ceil(o.graceMs / 100))));
  const cmd = privilegedCommand("/bin/sh", ["-c", STOP_SCRIPT, "polvo-stop", String(uid), tenths], { uid, gid: uid });
  const r = await run(cmd, { cwd: "/", env: { PATH: BASE_PATH.join(":") }, timeoutMs: o.graceMs + 30_000 });
  return r.code === 0;
}

/**
 * True while any process runs as `uid`, asked as that uid (BUSY_SCRIPT), so it holds where the
 * API cannot see other uids' processes (the homelab unit's ProtectProc=invisible). Rejects when
 * it cannot tell: setpriv refused, or the answer was not one of the two words. Diagnostics and
 * tests only: under hidepid a non-dumpable process is hidden even from its own uid, so `false` is
 * no proof (re-check R2). To clear a uid, `killUidProcesses`; its signal reaches such a process.
 */
export async function uidHasProcesses(uid: number): Promise<boolean> {
  refuseOwnUid(uid);
  const cmd = privilegedCommand("/bin/sh", ["-c", BUSY_SCRIPT, "polvo-busy", String(uid)], { uid, gid: uid });
  const r = await run(cmd, { cwd: "/", env: { PATH: BASE_PATH.join(":") }, timeoutMs: 30_000 });
  const word = r.output.trim();
  if (r.code === 0 && word === "busy") return true;
  if (r.code === 0 && word === "free") return false;
  throw new Error(`could not tell whether uid ${uid} runs a process: ${word.slice(0, 160) || `exit ${r.code}`}`);
}

/** Keeps the last `max` bytes. */
export function tail(max: number) {
  let chunks: Buffer[] = [];
  let size = 0;
  return {
    push(b: Buffer) {
      chunks.push(b);
      size += b.length;
      while (chunks.length > 1 && size - chunks[0]!.length >= max) size -= chunks.shift()!.length;
    },
    text(): string {
      const all = Buffer.concat(chunks);
      chunks = [];
      size = 0;
      return all.subarray(Math.max(0, all.length - max)).toString("utf8");
    },
  };
}

interface RunResult {
  code: number | null;
  timedOut: boolean;
  output: string;
}

/** Spawns in its own process group; the group is killed on timeout, abort and exit. */
function run(
  cmd: { bin: string; args: string[] },
  o: { cwd: string; env: Record<string, string>; timeoutMs: number; signal?: AbortSignal; max?: number },
): Promise<RunResult> {
  const out = tail(o.max ?? 16 * 1024);
  let timedOut = false;
  return new Promise((resolve) => {
    const child = spawn(cmd.bin, cmd.args, { cwd: o.cwd, env: o.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const killGroup = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, Math.max(1000, o.timeoutMs));
    const onAbort = () => killGroup();
    if (o.signal?.aborted) killGroup();
    o.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => out.push(b));
    let settled = false;
    const done = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
      killGroup(); // anything it left in its group
      resolve({ code, timedOut, output: out.text() });
    };
    child.on("error", (e: NodeJS.ErrnoException) => {
      out.push(Buffer.from(`\nspawn failed: ${e.code ?? e.message}`));
      done(null);
    });
    child.on("close", (code) => done(code));
  });
}

// --- the slot's folders -----------------------------------------------------------------------

export class SlotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SlotError";
  }
}

/** A folder the host keeps: made if missing, else it must be a real directory the host owns. */
async function ensureHostDir(ops: SlotOps, p: string, mode: number): Promise<void> {
  let st = await ops.lstat(p);
  if (!st) {
    await ops.mkdir(p, mode).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "EEXIST") throw e;
    });
    st = await ops.lstat(p);
  }
  if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new SlotError(`${p} is not a directory`);
  if (st.uid !== ops.selfUid) throw new SlotError(`${p} is owned by uid ${st.uid}, not the API's user`);
  await ops.chmod(p, mode);
}

/**
 * A folder the slot owns: made empty and handed over if missing. If it exists it must be a real
 * directory owned by the slot (or by the host, from an interrupted hand-over); its contents are
 * the wipe's business, as the slot.
 */
async function ensureSlotDir(ops: SlotOps, p: string, uid: number): Promise<void> {
  let st = await ops.lstat(p);
  if (!st) {
    await ops.mkdir(p, 0o700);
    st = await ops.lstat(p);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new SlotError(`${p} vanished`);
    await ops.lchown(p, uid, uid);
    return;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new SlotError(`${p} is not a directory`);
  if (st.uid === ops.selfUid) {
    await ops.chmod(p, 0o700);
    await ops.lchown(p, uid, uid);
    return;
  }
  if (st.uid !== uid) throw new SlotError(`${p} is owned by uid ${st.uid}, not the slot ${uid}`);
}

/** The `pnpm` shim, rewritten atomically when it differs. */
export async function ensureShim(ops: SlotOps, dataDir: string): Promise<void> {
  const dir = shimDir(dataDir);
  await ensureHostDir(ops, path.dirname(dir), 0o711);
  await ensureHostDir(ops, dir, 0o755);
  const tmp = path.join(dir, `.pnpm-${process.pid}-${Date.now()}`);
  await ops.writeFile(tmp, SHIM, 0o755);
  await ops.rename(tmp, path.join(dir, "pnpm"));
}

const housekeeping = (p: SlotPaths) => ({
  cwd: p.dir,
  env: { PATH: BASE_PATH.join(":"), LC_ALL: "C" },
  timeoutMs: HOUSEKEEPING_TIMEOUT_MS,
});

/** Empties `dirs` of the slot, as the slot (WIPE_SCRIPT). */
async function wipe(ops: SlotOps, p: SlotPaths, uid: number, dirs: string[]): Promise<boolean> {
  const r = await run(ops.command(["/bin/sh", "-c", WIPE_SCRIPT, "polvo-wipe", ...dirs], { uid, gid: uid }, false), housekeeping(p));
  return r.code === 0;
}

/** Kills what the slot left and empties its folders, as the slot. False: the slot is not clean. */
export async function cleanSlot(ops: SlotOps, p: SlotPaths, uid: number): Promise<boolean> {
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

// --- a pull request's cache -------------------------------------------------------------------

/**
 * As the slot, every process of it dead: `bad` when an entry of the cache ($1) belongs to neither
 * the slot ($2) nor the host ($3), or a file in it has a second link; else its size in KiB. `find`
 * and `du` never follow a link.
 */
const CACHE_CHECK_SCRIPT = [
  'd=$1; u=$2; h=$3',
  'if [ -L "$d" ] || [ ! -d "$d" ]; then exit 2; fi',
  'x=$(find "$d" ! -uid "$u" ! -uid "$h" -print -quit) || exit 1',
  'y=$(find "$d" ! -type d -links +1 -print -quit) || exit 1',
  'if [ -n "$x$y" ]; then echo bad; exit 0; fi',
  'du -sk "$d" | cut -f1',
].join("\n");

/** Chowns a tree the host owns to `uid`, children first, never following a link. */
async function chownTreeTo(ops: SlotOps, p: string, uid: number): Promise<void> {
  const st = await ops.lstat(p);
  if (!st) return;
  if (st.isDirectory() && !st.isSymbolicLink())
    for (const name of await ops.readdir(p)) await chownTreeTo(ops, path.join(p, name), uid);
  await ops.lchown(p, uid, uid);
}

/** Takes a tree the slot owns for the host: each folder chowned and opened before it is read. */
async function chownTreeToHost(ops: SlotOps, p: string): Promise<void> {
  const st = await ops.lstat(p);
  if (!st) return;
  await ops.lchown(p, ops.selfUid, ops.selfUid);
  if (!st.isDirectory() || st.isSymbolicLink()) return;
  await ops.chmod(p, 0o700);
  for (const name of await ops.readdir(p)) await chownTreeToHost(ops, path.join(p, name));
}

/** Drops caches no batch used for `CACHE_MAX_AGE_MS`. Best effort. */
export async function sweepCaches(ops: SlotOps, dataDir: string, now: Date): Promise<void> {
  const root = cacheRoot(dataDir);
  await ensureHostDir(ops, root, 0o700);
  for (const name of await ops.readdir(root)) {
    const p = path.join(root, name);
    const st = await ops.lstat(p);
    if (st && now.getTime() - st.mtimeMs > CACHE_MAX_AGE_MS) await ops.rmTree(p);
  }
}

/**
 * Lends the cache at `from` to the slot: into its (empty) cache folder, chowned to it. False when
 * there is none. Called after `prepareSlot`.
 */
export async function lendCache(ops: SlotOps, p: SlotPaths, uid: number, from: string): Promise<boolean> {
  await ensureHostDir(ops, path.dirname(from), 0o700);
  const st = await ops.lstat(from);
  if (!st) return false;
  if (st.isSymbolicLink() || !st.isDirectory() || st.uid !== ops.selfUid) {
    await ops.rmTree(from);
    return false;
  }
  await ops.rmdir(p.cache);
  await ops.rename(from, p.cache);
  await chownTreeTo(ops, p.cache, uid);
  return true;
}

export type StowResult = "kept" | "too_large" | "refused" | "not_clean";

/**
 * After a batch: the slot's cache folder goes back to `to` (see the header), or is left for the
 * wipe. The slot's processes are killed and its HOME and copy wiped first. The slot gets a new
 * empty cache folder either way.
 */
export async function stowCache(
  ops: SlotOps,
  p: SlotPaths,
  uid: number,
  to: string,
  o: { maxBytes?: number; now: Date },
): Promise<StowResult> {
  if (!(await ops.killUid(uid).catch(() => false))) return "not_clean";
  if (!(await wipe(ops, p, uid, [p.home, p.work]))) return "not_clean";
  const checked = await run(
    ops.command(["/bin/sh", "-c", CACHE_CHECK_SCRIPT, "polvo-cache", p.cache, String(uid), String(ops.selfUid)], { uid, gid: uid }, false),
    housekeeping(p),
  );
  const answer = checked.output.trim();
  if (checked.code !== 0 || !/^(bad|\d+)$/.test(answer)) return "refused";
  if (answer === "bad") return "refused";
  if (Number(answer) * 1024 > (o.maxBytes ?? CACHE_MAX_BYTES)) return "too_large";
  await chownTreeToHost(ops, p.cache);
  try {
    await ops.rename(p.cache, to);
  } catch {
    // Another batch of the same pull request put its cache back first: this one goes.
    await ops.rmTree(p.cache);
  }
  await ops.touch(to, o.now).catch(() => undefined);
  await ensureSlotDir(ops, p.cache, uid);
  return "kept";
}

interface PipeEnd {
  cmd: { bin: string; args: string[] };
  cwd: string;
  env: Record<string, string>;
}

/**
 * `from`'s stdout into `to`'s stdin, each in its own process group, both killed on the timeout or
 * the signal. `input`: written to `from`'s stdin. The tail of each side's stderr is kept.
 */
function pipeline(
  from: PipeEnd & { input?: string },
  to: PipeEnd,
  o: { timeoutMs: number; signal?: AbortSignal },
): Promise<{ from: number | null; to: number | null; timedOut: boolean; errs: { from: string; to: string } }> {
  const errs = { from: tail(4096), to: tail(4096) };
  return new Promise((resolve) => {
    const a = spawn(from.cmd.bin, from.cmd.args, { cwd: from.cwd, env: from.env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    const b = spawn(to.cmd.bin, to.cmd.args, { cwd: to.cwd, env: to.env, detached: true, stdio: ["pipe", "ignore", "pipe"] });
    let timedOut = false;
    const codes: { from?: number | null; to?: number | null } = {};
    const kill = () => {
      for (const c of [a, b])
        try {
          if (c.pid) process.kill(-c.pid, "SIGKILL");
        } catch {
          // gone
        }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, o.timeoutMs);
    const onAbort = () => kill();
    o.signal?.addEventListener("abort", onAbort, { once: true });
    const settle = () => {
      if (!("from" in codes) || !("to" in codes)) return;
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
      resolve({ from: codes.from ?? null, to: codes.to ?? null, timedOut, errs: { from: errs.from.text(), to: errs.to.text() } });
    };
    // No input: an empty stdin, as `ignore` would give.
    a.stdin.on("error", () => undefined);
    a.stdin.end(from.input ?? "");
    a.stderr.on("data", (x: Buffer) => errs.from.push(x));
    b.stderr.on("data", (x: Buffer) => errs.to.push(x));
    b.stdin.on("error", () => undefined); // `to` gone: `from` sees EPIPE and fails too
    a.stdout.pipe(b.stdin);
    a.on("error", () => ((codes.from = null), b.stdin.end(), settle()));
    b.on("error", () => ((codes.to = null), settle()));
    a.on("close", (c) => ((codes.from = c), settle()));
    b.on("close", (c) => ((codes.to = c), settle()));
  });
}

/**
 * `git archive` of `rev` from `gitDir`, as `sourceAs`, extracted into the slot's work folder as
 * the slot. Throws SlotError with the tail of either side's output.
 */
export async function copyCommitted(
  ops: SlotOps,
  o: { gitDir: string; rev: string; sourceAs: RunAs | null; p: SlotPaths; uid: number; signal?: AbortSignal },
): Promise<void> {
  const slot: RunAs = { uid: o.uid, gid: o.uid };
  const archive = ops.command(
    ["git", "--no-pager", `--git-dir=${o.gitDir}`, "archive", "--format=tar", o.rev],
    o.sourceAs,
    false,
  );
  const extract = ops.command(["tar", "-x", "-f", "-", "-C", o.p.work, "--no-same-owner"], slot, true);
  const gitEnv = buildGitEnv({ safeDirs: [o.gitDir, path.dirname(o.gitDir)] });
  const tarEnv = { PATH: BASE_PATH.join(":"), LC_ALL: "C", HOME: o.p.home };

  // Review N2: `git archive` runs as the space's run user, held until both sides have closed.
  const releaseUser = await holdRunUser(o.sourceAs);
  const result = await pipeline(
    { cmd: archive, cwd: "/", env: gitEnv },
    { cmd: extract, cwd: o.p.dir, env: tarEnv },
    { timeoutMs: COPY_TIMEOUT_MS, ...(o.signal ? { signal: o.signal } : {}) },
  ).finally(releaseUser);
  if (result.timedOut) throw new SlotError("copying the checkout took longer than 5 minutes");
  if (o.signal?.aborted) throw new SlotError("aborted");
  if (result.from !== 0) throw new SlotError(`git archive failed (exit ${result.from}): ${result.errs.from.trim()}`);
  if (result.to !== 0) throw new SlotError(`extracting the copy failed (exit ${result.to}): ${result.errs.to.trim()}`);
}

/** The commit `HEAD` of `gitDir` is, read as `sourceAs`. Throws SlotError. */
export async function resolveHead(ops: SlotOps, o: { gitDir: string; sourceAs: RunAs | null }): Promise<string> {
  const releaseUser = await holdRunUser(o.sourceAs);
  const r = await run(
    ops.command(["git", "--no-pager", `--git-dir=${o.gitDir}`, "rev-parse", "--verify", "-q", "HEAD^{commit}"], o.sourceAs, false),
    { cwd: "/", env: buildGitEnv({ safeDirs: [o.gitDir, path.dirname(o.gitDir)] }), timeoutMs: HOUSEKEEPING_TIMEOUT_MS },
  ).finally(releaseUser);
  const sha = r.output.trim();
  if (r.code !== 0 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) throw new SlotError("the checkout has no commit to copy");
  return sha;
}

/** What `copyHistory` put in the copy. `base`: the merge base, or null when there is none. */
export interface CopiedHistory {
  base: string | null;
}

/** `HISTORY_PLAN_SCRIPT`'s answer: the merge base, the commits to copy and the shallow ones. */
export function historyPlan(out: string, rev: string): { base: string | null; commits: string[]; shallow: string[] } {
  const lines = out.split("\n").map((l) => l.trim()).filter(Boolean);
  const head = /^base ?([0-9a-f]{40}|[0-9a-f]{64})?$/.exec(lines[0] ?? "");
  if (!head) throw new SlotError("could not read the change's history");
  const base = head[1] ?? null;
  const commits = new Set<string>([rev]);
  const shallow = new Set<string>();
  for (const l of lines.slice(1)) {
    const m = /^(-?)([0-9a-f]{40}|[0-9a-f]{64})$/.exec(l);
    if (!m) throw new SlotError("could not read the change's history");
    commits.add(m[2]!);
    if (m[1]) shallow.add(m[2]!);
  }
  // No range listed (no base, the head is the base, or too many commits between): only the two
  // ends, each without parents. A diff of the two still works; a walk between them does not.
  if (lines.length === 1) {
    if (base) commits.add(base);
    for (const c of commits) shallow.add(c);
  }
  return { base, commits: [...commits], shallow: [...shallow] };
}

/**
 * The copy's git (see the header): run after `copyCommitted`. `base`: a full commit id the change
 * is measured against (a pull request's base); its merge base with `rev` and the commits between
 * go in. `baseRef`: the base's branch name, for `refs/remotes/origin/<baseRef>`. Throws SlotError.
 */
export async function copyHistory(
  ops: SlotOps,
  o: {
    gitDir: string;
    rev: string;
    base?: string;
    baseRef?: string;
    sourceAs: RunAs | null;
    p: SlotPaths;
    uid: number;
    signal?: AbortSignal;
  },
): Promise<CopiedHistory> {
  const slot: RunAs = { uid: o.uid, gid: o.uid };
  const gitEnv = buildGitEnv({ safeDirs: [o.gitDir, path.dirname(o.gitDir)] });
  const signal = o.signal ? { signal: o.signal } : {};
  const releaseUser = await holdRunUser(o.sourceAs);
  try {
    const planned = await run(
      ops.command(
        ["/bin/sh", "-c", HISTORY_PLAN_SCRIPT, "polvo-history", o.gitDir, o.rev, o.base ?? "", String(MAX_HISTORY_COMMITS)],
        o.sourceAs,
        false,
      ),
      { cwd: "/", env: gitEnv, timeoutMs: COPY_TIMEOUT_MS, max: 256 * 1024, ...signal },
    );
    if (planned.timedOut || o.signal?.aborted) throw new SlotError("reading the change's history was cut short");
    if (planned.code !== 0) throw new SlotError(`reading the change's history failed (exit ${planned.code}): ${planned.output.trim().slice(-400)}`);
    const plan = historyPlan(planned.output, o.rev);
    const pack = ops.command(["/bin/sh", "-c", HISTORY_PACK_SCRIPT, "polvo-pack", o.gitDir], o.sourceAs, false);
    const init = ops.command(
      [
        "/bin/sh",
        "-c",
        HISTORY_INIT_SCRIPT,
        "polvo-git",
        o.p.work,
        o.rev,
        plan.base ?? "",
        plan.base && o.baseRef ? o.baseRef : "",
        ...plan.shallow,
      ],
      slot,
      true,
    );
    const result = await pipeline(
      { cmd: pack, cwd: "/", env: gitEnv, input: `${plan.commits.join("\n")}\n` },
      { cmd: init, cwd: o.p.dir, env: buildGitEnv({ home: o.p.home }) },
      { timeoutMs: COPY_TIMEOUT_MS, ...signal },
    );
    if (result.timedOut) throw new SlotError("copying the change's history took longer than 5 minutes");
    if (o.signal?.aborted) throw new SlotError("aborted");
    if (result.from !== 0) throw new SlotError(`packing the change's history failed (exit ${result.from}): ${result.errs.from.trim()}`);
    if (result.to !== 0) throw new SlotError(`making the copy's repository failed (exit ${result.to}): ${result.errs.to.trim()}`);
    return { base: plan.base };
  } finally {
    releaseUser();
  }
}

/**
 * One step, as the slot, in the copy, under SLOT_LIMITS, in a network namespace of its own
 * (the runtime, runtime.ts): with a `proxy` network, the egress proxy is reachable at
 * 127.0.0.1:<port>; with `none`, nothing outside the step is.
 */
export function runStep(
  ops: SlotOps,
  o: {
    p: SlotPaths;
    uid: number;
    command: string;
    env: Record<string, string>;
    timeoutMs: number;
    network: StepNetwork;
    signal?: AbortSignal;
  },
): Promise<RunResult> {
  const argv = ["/bin/sh", "-c", STEP_SCRIPT, "polvo-sandbox", o.p.work, o.p.tmp, o.command];
  return run(ops.runtime.command({ argv, uid: o.uid, workspace: o.p.work, network: o.network }), {
    cwd: o.p.dir,
    env: o.env,
    timeoutMs: o.timeoutMs,
    max: SANDBOX_OUTPUT_BYTES,
    ...(o.signal ? { signal: o.signal } : {}),
  });
}
