// What the owner sees and undoes of an agent's memory (agent memory design, phase 2): the files a
// memory commit changed in one agent's folder with bounded patches, an undo of that change as a new
// commit, and a read-only listing of the folder. Split from memory.ts; `createMemoryOps` exposes
// them as `memoryChanges`, `undoMemory` and `listMemory`.
import { randomBytes } from "node:crypto";
import { lstat, readdir, realpath, rm } from "node:fs/promises";
import path from "node:path";

import { isErrno } from "@polvo/base/node";

import { SHA_RE, parseStat, statOf, type WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import { mergeTree } from "./merge.js";
import { assertSlug, isInside, literal, realDir, safeRepoRel } from "./paths.js";
import { exec, SAFE_PATH, util, type GitCall, type RunAs } from "./proc.js";
import type { SnapshotOps } from "./snapshot.js";
import type { DiffStat, FilePatch, SkippedFile } from "./types.js";

/** Who memory commits are made as. */
export const MEMORY_IDENT = {
  GIT_AUTHOR_NAME: "polvo",
  GIT_AUTHOR_EMAIL: "polvo@localhost",
  GIT_COMMITTER_NAME: "polvo",
  GIT_COMMITTER_EMAIL: "polvo@localhost",
};

/** Files of one memory commit listed (with their numbers); the rest are only counted. */
export const MEMORY_DIFF_MAX_FILES = 200;
/** Files of one agent's folder an undo may write; a bigger change cannot be undone here. */
export const MEMORY_UNDO_MAX_FILES = 500;
/** Files of an agent's folder listed; the rest are counted in the totals. */
export const MEMORY_LIST_MAX_FILES = 2000;
/** Files one copy or replace of an agent's folder may write (memory-merge.ts); past it, refused. */
export const MEMORY_MERGE_MAX_FILES = 2000;
/** Bytes one copy or replace of an agent's folder may write (memory-merge.ts); past it, refused. */
export const MEMORY_MERGE_MAX_BYTES = 50 * 1024 * 1024;
/** Entries the listing visits at most (files and folders); past it the totals are partial. */
const LIST_MAX_ENTRIES = 20_000;
/** What the listing's `find` may print. */
const LIST_MAX_OUTPUT = 8 * 1024 * 1024;
const LIST_TIMEOUT_MS = 30_000;
/** Modes an undo writes back: a file, an executable file, a link. Not a submodule. */
const UNDO_MODES = new Set(["100644", "100755", "120000"]);
const LONG = { timeoutMs: 300_000 };

/** What memory.ts lends these operations. Internal. */
export interface HistoryDeps {
  core: WsCore;
  snap: SnapshotOps;
  hostGitDir(real: string): Promise<string>;
  commitLocked(
    real: string,
    message: string | undefined,
    runAs: RunAs | null,
    folders?: string[],
  ): Promise<{ sha: string | null; files: string[]; skipped: SkippedFile[] }>;
}

export interface MemoryChangesInput {
  /** The space's memory root (the repository). */
  root: string;
  /** The agent's folder in it: its slug. */
  dir: string;
  /** The memory commit, a full sha. */
  sha: string;
}

export interface MemoryChanges {
  /** Paths relative to the agent's folder; at most `MEMORY_DIFF_MAX_FILES` files. */
  stat: DiffStat;
  /** One per file of `stat`: null for a sensitive or binary file, or one over the size caps. */
  patches: FilePatch[];
  /** Files of the folder the commit changed, listed or not. */
  total: number;
  /** Some files are not listed, or some patches were left out for size. */
  truncated: boolean;
}

export interface UndoMemoryInput extends MemoryChangesInput {
  /** The space's run user, who writes the files back; null without isolation (development). */
  runAs: RunAs | null;
  /** The new commit's message. */
  message?: string;
}

export type UndoMemoryResult =
  /** The undo is the new commit `sha`; `files` it wrote or removed, relative to the folder. */
  | { ok: true; sha: string; files: string[] }
  /**
   * Nothing written. `conflict`: the folder changed since in a way the undo cannot merge (`files`
   * names them). `nothing`: the folder already is as it was before the commit.
   */
  | { ok: false; reason: "conflict" | "nothing"; files: string[] };

export interface ListMemoryInput {
  /** The agent's memory folder (from `ensureMemory`). */
  dir: string;
  /** The space's run user, who reads the folder; null without isolation (development). */
  runAs: RunAs | null;
  /** Default `MEMORY_LIST_MAX_FILES`. */
  maxFiles?: number;
  /**
   * Which files are listed, and in what order. "path" (the default): the first `maxFiles` by path.
   * "newest": the file at `first` (relative to the folder) when there is one, then the most
   * recently changed (ties by path), chosen from every file the walk found.
   */
  order?: "path" | "newest";
  /** With "newest": the file listed first, such as `MEMORY.md`. */
  first?: string;
  /**
   * Files set aside (such as the daily log, `memoryLogDate`): never in `files` and not counted in
   * `totalFiles` or `totalBytes`, but returned in `aside`, by path.
   */
  aside?: (path: string) => boolean;
}

export interface MemoryFolderFile {
  /** Relative to the folder, `/`-separated. */
  path: string;
  bytes: number;
  modifiedAt: Date;
}

export interface MemoryFolder {
  /** Regular files only, in the input's `order`; links and anything else are left out, unfollowed. */
  files: MemoryFolderFile[];
  /** Over every regular file seen, listed or not, but those set aside. */
  totalFiles: number;
  totalBytes: number;
  /** With `ListMemoryInput.aside`: every file it matched, by path. Absent without it. */
  aside?: MemoryFolderFile[];
  /** Not every file is listed, or the walk stopped early (then the totals are partial). */
  truncated: boolean;
  /**
   * The walk stopped early (its entry or output bound, or a folder it could not read): the totals
   * count only what it saw.
   */
  partial: boolean;
}

function checkInput(o: MemoryChangesInput): void {
  assertSlug(o.dir, "agent memory folder");
  if (!SHA_RE.test(o.sha)) throw new WorkspaceError("config", "invalid memory commit");
}

/** git in the memory repository, as the host. */
export function gitIn(h: HistoryDeps, gitDir: string) {
  return (args: string[], c: Omit<GitCall, "gitDir"> = {}) =>
    h.core.hostGit(gitDir, args, { ...LONG, ...c });
}
export type G = ReturnType<typeof gitIn>;

/** `sha` as a commit of the repository, or a `notfound`. */
export async function mustCommit(git: G, sha: string): Promise<string> {
  const r = await git(["rev-parse", "--verify", "-q", `${sha}^{commit}`], { ok: [0, 1, 128] });
  if (r.code !== 0) throw new WorkspaceError("notfound", "that memory commit does not exist");
  return r.stdout.trim();
}

/**
 * What a memory commit changed under one agent's folder: per file its status and numbers, and a
 * unified diff (paths relative to the folder). At most `MEMORY_DIFF_MAX_FILES` files listed;
 * patches capped per file (`maxPatchBytes`) and in all (`maxDiffBytes`). Sensitive files are
 * listed, never shown; binary files are flagged, with no patch. Reads the host-owned history only.
 */
export async function memoryChanges(h: HistoryDeps, o: MemoryChangesInput): Promise<MemoryChanges> {
  checkInput(o);
  const { core } = h;
  const real = await realDir(o.root, await core.dataDir(), "memory root");
  const git = gitIn(h, await h.hostGitDir(real));
  const sha = await mustCommit(git, o.sha);
  const folder = `${o.dir}/`;
  const range = [
    "diff-tree",
    "-r",
    "--root",
    "--no-commit-id",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
    `--relative=${folder}`,
    "-z",
  ];
  const num = (await git([...range, "--numstat", sha, "--", literal(folder)])).stdout;
  const names = (await git([...range, "--name-status", sha, "--", literal(folder)])).stdout;
  const all = parseStat(num, names, core.isHidden);
  const files = all.slice(0, MEMORY_DIFF_MAX_FILES);
  const wanted = files.filter((f) => !f.hidden && !f.binary).slice(0, core.maxPatchFiles);
  const flags = [
    "diff-tree",
    "-p",
    "-r",
    "--root",
    "--no-commit-id",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    `--relative=${folder}`,
    sha,
    "--",
  ];
  const patchOf = new Map<string, string>();
  if (wanted.length) {
    const out = (await git([...flags, ...wanted.map((f) => literal(folder + f.path))])).stdout;
    const parts = out.split(/^(?=diff --git )/m).filter((x) => x.startsWith("diff --git "));
    if (parts.length === wanted.length) wanted.forEach((f, i) => patchOf.set(f.path, parts[i]!));
    else
      for (const f of wanted)
        patchOf.set(f.path, (await git([...flags, literal(folder + f.path)])).stdout);
  }
  let total = 0;
  let truncated = all.length > files.length;
  const patches: FilePatch[] = files.map((f) => {
    const p = patchOf.get(f.path);
    if (f.hidden || p === undefined)
      return { path: f.path, patch: null, hidden: f.hidden, truncated: !f.hidden && !f.binary };
    const bytes = Buffer.byteLength(p);
    if (bytes > core.maxPatchBytes || total + bytes > core.maxDiffBytes) {
      truncated = true;
      return { path: f.path, patch: null, hidden: false, truncated: true };
    }
    total += bytes;
    return { path: f.path, patch: p, hidden: false, truncated: false };
  });
  return { stat: statOf(files), patches, total: all.length, truncated };
}

/** `tree` with its top-level entry `name` replaced by `entry` (an `ls-tree` line), or removed. */
async function withEntry(git: G, tree: string, name: string, entry: string | null): Promise<string> {
  const lines = (await git(["ls-tree", "-z", tree])).stdout
    .split("\0")
    .filter(Boolean)
    .filter((l) => l.slice(l.indexOf("\t") + 1) !== name);
  if (entry) lines.push(entry);
  return (await git(["mktree", "-z"], { input: lines.map((l) => `${l}\0`).join("") })).stdout.trim();
}

/** The `ls-tree` line of the top-level entry `name` of `rev`, or null. */
async function entryOf(git: G, rev: string, name: string): Promise<string | null> {
  const out = (await git(["ls-tree", "-z", rev, "--", name])).stdout;
  return out.split("\0").find((l) => l.slice(l.indexOf("\t") + 1) === name) ?? null;
}

interface Change {
  /** Relative to the memory root (`<dir>/...`). */
  rel: string;
  /** Null: the path goes. */
  after: { mode: string; sha: string } | null;
}

/** `diff-tree --raw -z` of two trees under `folder`. */
async function changesBetween(git: G, from: string, to: string, folder: string): Promise<Change[]> {
  const parts = (
    await git(["diff-tree", "-r", "-z", "--raw", "--no-renames", "--no-abbrev", from, to, "--", literal(folder)])
  ).stdout.split("\0");
  const out: Change[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i]!;
    const rel = parts[i + 1]!;
    if (!meta.startsWith(":") || !rel) continue;
    const [, newMode, , newSha, status] = meta.slice(1).split(" ");
    out.push({ rel, after: status === "D" ? null : { mode: newMode!, sha: newSha! } });
  }
  return out;
}

/**
 * Undo what a memory commit changed in one agent's folder, as a new commit: never a history
 * rewrite. The change is reverted onto the folder as it is now (a three-way merge, as `git revert`
 * does), so later edits elsewhere in the same files stay. Other agents' folders are left as they
 * are, whatever the commit changed there. Files are written back as the run user, never as the
 * host, through a new file renamed over the old one; a folder swapped for a link is refused. On a
 * conflict nothing is written and the history does not move. The snapshot and the commit take
 * this folder only, as `commitMemory` does after a run (review S2): other folders stay as their
 * last commit has them.
 */
export async function undoMemory(h: HistoryDeps, o: UndoMemoryInput): Promise<UndoMemoryResult> {
  checkInput(o);
  const { core, snap } = h;
  const real = await realDir(o.root, await core.dataDir(), "memory root");
  const runAs = o.runAs;
  return core.memoryLocks.run(real, async () => {
    const gitDir = await h.hostGitDir(real);
    const git = gitIn(h, gitDir);
    const sha = await mustCommit(git, o.sha);
    const head = await git(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { ok: [0, 1, 128] });
    if (head.code !== 0) throw new WorkspaceError("notfound", "the memory repository has no commit");
    const folder = `${o.dir}/`;
    const agentDir = await realDir(path.join(real, o.dir), real, "agent memory folder");
    // The folder as it is now, as a tree: the snapshot `commitMemory` takes after a run (the
    // engine gives it no run user, so neither does this, nor the commit below).
    const index = path.join(gitDir, "index");
    await rm(index, { force: true });
    const { G: S } = await snap.snapshotWith(gitDir, real, index, head.stdout.trim(), null, [], [literal(o.dir)]);
    const current = (await S(["write-tree"])).stdout.trim();
    // A revert as a merge: base = the commit, ours = now, theirs = the commit with this folder as
    // it was before. Made of loose commits no ref names; git 2.38 has no `--merge-base` here.
    const parent = await git(["rev-parse", "--verify", "-q", `${sha}^1`], { ok: [0, 1, 128] });
    const before = parent.code === 0 ? await entryOf(git, parent.stdout.trim(), o.dir) : null;
    const commitTree = (await git(["rev-parse", `${sha}^{tree}`])).stdout.trim();
    const make = async (tree: string, parents: string[]) =>
      (
        await git(["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", "memory undo (scratch)"], {
          extraEnv: MEMORY_IDENT,
        })
      ).stdout.trim();
    const base = await make(commitTree, []);
    const ours = await make(current, [base]);
    const theirs = await make(await withEntry(git, commitTree, o.dir, before), [base]);
    const merged = await mergeTree(core.hostGit, gitDir, ours, theirs);
    const strip = (p: string) => p.slice(folder.length);
    if (!merged.clean)
      return {
        ok: false,
        reason: "conflict",
        files: merged.conflicts.filter((p) => p.startsWith(folder)).map(strip),
      };
    const changes = await changesBetween(git, current, merged.tree, folder);
    if (!changes.length) return { ok: false, reason: "nothing", files: [] };
    const odd = changes.filter((x) => x.after && !UNDO_MODES.has(x.after.mode)).map((x) => strip(x.rel));
    if (odd.length || changes.length > MEMORY_UNDO_MAX_FILES)
      return { ok: false, reason: "conflict", files: odd.length ? odd : changes.map((x) => strip(x.rel)) };
    for (const x of changes) await parentInside(agentDir, x.rel, path.join(real, safeRepoRel(x.rel)));
    const put = putBackAs(core, git, runAs, agentDir);
    // What goes first: a file can then take the place of a folder that went.
    for (const x of changes.filter((y) => !y.after)) await put(x, path.join(real, x.rel));
    for (const x of changes.filter((y) => y.after)) await put(x, path.join(real, x.rel));
    const done = await h.commitLocked(real, o.message ?? `Undo memory commit ${sha}`, null, [o.dir]);
    if (!done.sha) return { ok: false, reason: "nothing", files: [] };
    return { ok: true, sha: done.sha, files: changes.map((x) => strip(x.rel)) };
  });
}

/**
 * Refuses a path whose folder, resolved, is not inside the agent's folder: a folder swapped for a
 * link would make the writes land elsewhere. The nearest folder that exists is resolved.
 */
export async function parentInside(agentDir: string, rel: string, abs: string): Promise<void> {
  for (let at = path.dirname(abs); ; at = path.dirname(at)) {
    let real: string;
    try {
      real = await realpath(at);
    } catch (err) {
      if (isErrno(err, "ENOENT") && at !== agentDir && at !== path.dirname(at)) continue;
      throw new WorkspaceError("refused", `the folder of ${rel} cannot be checked`, { cause: err });
    }
    if (!isInside(real, agentDir))
      throw new WorkspaceError("refused", `the folder of ${rel} is outside the agent's memory folder`);
    return;
  }
}

/** One path to its state after the undo, as the run user (the files are its own). */
function putBackAs(core: WsCore, git: G, runAs: RunAs | null, agentDir: string) {
  const asUser = (bin: string, args: string[], input?: Buffer) =>
    util(bin, args, { runAs, launcher: core.launcher, ...(input ? { input } : {}) });
  return async (x: Change, abs: string): Promise<void> => {
    await parentInside(agentDir, x.rel, abs);
    // ignore: not there is fine for every case below
    const st = await lstat(abs).catch(() => null);
    if (!x.after) {
      if (st?.isDirectory()) throw new WorkspaceError("refused", `${x.rel} is a folder now`);
      if (st) await asUser("/bin/rm", ["-f", "--", abs]);
      return;
    }
    if (st?.isDirectory()) await asUser("/bin/rmdir", ["--", abs]);
    else if (st?.isSymbolicLink()) await asUser("/bin/rm", ["-f", "--", abs]);
    const parent = path.dirname(abs);
    await core.mkdirsAs([parent], runAs, runAs?.gid ?? null);
    const bytes = (await git(["cat-file", "blob", x.after.sha])).raw;
    const tmp = path.join(parent, `.polvo-undo-${randomBytes(6).toString("hex")}`);
    try {
      if (x.after.mode === "120000") await asUser("/bin/ln", ["-s", "--", bytes.toString("utf8"), tmp]);
      else {
        await asUser("/usr/bin/tee", ["--", tmp], bytes);
        if (x.after.mode === "100755") await asUser("/bin/chmod", ["+x", "--", tmp]);
      }
      await asUser("/bin/mv", ["-f", "--", tmp, abs]);
    } catch (err) {
      // ignore: best effort; the snapshot after the undo would show a file left behind
      await asUser("/bin/rm", ["-f", "--", tmp]).catch(() => undefined);
      throw err;
    }
  };
}

/**
 * One agent's memory folder: every regular file with its size and modified time, read-only. Links
 * are never followed and nothing outside the folder (or on another file system) is read. With a run
 * user the folder is walked as that user (`find -P`), so the listing shows nothing the agent could
 * not see itself; without one (development) the host walks it with `lstat`.
 */
export async function listMemory(h: HistoryDeps, o: ListMemoryInput): Promise<MemoryFolder> {
  const max = o.maxFiles ?? MEMORY_LIST_MAX_FILES;
  if (!Number.isInteger(max) || max < 1) throw new WorkspaceError("config", "maxFiles must be a positive integer");
  const dir = await realDir(o.dir, await h.core.dataDir(), "agent memory folder");
  const found = o.runAs ? await findAs(h.core, dir, o.runAs) : await walk(dir);
  const byPath = (a: MemoryFolderFile, b: MemoryFolderFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const first = o.first;
  const isAside = o.aside;
  const aside = isAside ? found.files.filter((f) => isAside(f.path)).sort(byPath) : null;
  const kept = isAside ? found.files.filter((f) => !isAside(f.path)) : found.files;
  kept.sort(
    o.order === "newest"
      ? (a, b) =>
          Number(b.path === first) - Number(a.path === first) ||
          b.modifiedAt.getTime() - a.modifiedAt.getTime() ||
          byPath(a, b)
      : byPath,
  );
  return {
    files: kept.slice(0, max),
    totalFiles: kept.length,
    totalBytes: kept.reduce((n, f) => n + f.bytes, 0),
    truncated: found.partial || kept.length > max,
    partial: found.partial,
    ...(aside ? { aside } : {}),
  };
}

/** The folder walked by the host with `lstat`: links skipped, one file system. */
async function walk(dir: string): Promise<{ files: MemoryFolderFile[]; partial: boolean }> {
  const files: MemoryFolderFile[] = [];
  const dev = (await lstat(dir)).dev;
  const queue = [""];
  let seen = 0;
  while (queue.length) {
    const rel = queue.shift()!;
    // ignore: a folder that went away or cannot be read is left out
    const names = await readdir(path.join(dir, rel)).catch((err: unknown) => {
      if (isErrno(err, "ENOENT", "ENOTDIR", "EACCES")) return [] as string[];
      throw err;
    });
    for (const name of names) {
      if (++seen > LIST_MAX_ENTRIES) return { files, partial: true };
      const child = rel ? `${rel}/${name}` : name;
      // ignore: gone since the readdir
      const st = await lstat(path.join(dir, child)).catch(() => null);
      if (!st || st.dev !== dev) continue;
      if (st.isDirectory()) queue.push(child);
      else if (st.isFile()) files.push({ path: child, bytes: st.size, modifiedAt: st.mtime });
    }
  }
  return { files, partial: false };
}

/** The folder walked as the run user with GNU `find -P -xdev`: path, size and time per file. */
async function findAs(core: WsCore, dir: string, runAs: RunAs): Promise<{ files: MemoryFolderFile[]; partial: boolean }> {
  const res = await exec("/usr/bin/find", ["-P", dir, "-xdev", "-mindepth", "1", "-type", "f", "-printf", "%P\\0%s\\0%T@\\0"], {
    // From /: the child never starts in a folder of the host's.
    cwd: "/",
    env: { PATH: SAFE_PATH, LC_ALL: "C", HOME: "/nonexistent" },
    runAs,
    launcher: core.launcher,
    timeoutMs: LIST_TIMEOUT_MS,
    maxOutputBytes: LIST_MAX_OUTPUT,
  });
  // 1: some folder could not be read; what could is listed.
  if (res.code !== 0 && res.code !== 1 && !res.overflow)
    throw new WorkspaceError("git", `find failed (exit ${res.code}): ${res.stderr.trim().slice(0, 300)}`);
  // Each record is three NUL-ended fields; a record cut by the output cap is left out.
  const parts = res.stdout.split("\0");
  const files: MemoryFolderFile[] = [];
  const records = Math.floor((parts.length - 1) / 3);
  for (let k = 0; k < records; k++) {
    if (files.length >= LIST_MAX_ENTRIES) return { files, partial: true };
    const [p, size, time] = [parts[3 * k]!, Number(parts[3 * k + 1]), Number(parts[3 * k + 2])];
    if (!p || !Number.isFinite(size) || !Number.isFinite(time)) continue;
    files.push({ path: p, bytes: size, modifiedAt: new Date(Math.round(time * 1000)) });
  }
  return { files, partial: res.overflow || res.code === 1 };
}
