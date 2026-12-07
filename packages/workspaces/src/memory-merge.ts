// What an agent merge needs of the memory repository (#242, #261): the tree of an agent's folder at
// the last commit (`memoryTree`), a copy of the folder for a draft run to read (`copyMemory`), the
// folder replaced by a draft (`replaceMemory`), and the folder put back as it was at an earlier
// commit (`restoreMemory`). Split from memory.ts; `createMemoryOps` exposes them.
//
// The rules are the memory repository's own: each call holds the root's memory lock; the host runs
// git as itself against the host-only `.git`; the files are written as the run user, never as the
// host, and a link is never followed. What is copied is read the way a memory commit reads a
// folder: staged by the host's git into an index of its own (`snapshotWith`), with a file the run
// user does not own left out, after a walk as the run user has counted what is there. A copy or a
// replace takes regular files only: links, dot-entries and sensitive paths (`isHidden`) are skipped
// and counted, and past MEMORY_MERGE_MAX_FILES files or MEMORY_MERGE_MAX_BYTES bytes the call is
// refused with nothing written. A restore puts back exactly what the commit held. The history is
// never rewritten: a replace and a restore are new commits of the agent's folder alone.
import { randomBytes } from "node:crypto";
import { lstat, readdir, realpath, rm } from "node:fs/promises";
import path from "node:path";

import { isErrno } from "@polvo/base/node";

import { SHA_RE, type WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import {
  MEMORY_MERGE_MAX_BYTES,
  MEMORY_MERGE_MAX_FILES,
  gitIn,
  mustCommit,
  parentInside,
  type G,
  type HistoryDeps,
} from "./memory-history.js";
import { MEMORY_INDEX_FILE } from "./memory-index.js";
import { assertSlug, isInside, literal, realDir } from "./paths.js";
import { exec, SAFE_PATH, util, type RunAs } from "./proc.js";

/** What a walk's `find` may print; past it the folder is far past the limits. */
const SCAN_MAX_OUTPUT = 8 * 1024 * 1024;
const SCAN_TIMEOUT_MS = 30_000;
/** Argument bytes of one `rm` or `mkdir`; past it the paths go to the next one. */
const ARG_BYTES = 64 * 1024;
/** Modes of a regular file in a tree. */
const FILE_MODES = new Set(["100644", "100755"]);
/** Modes a restore writes back: a file, an executable file, a link. Not a submodule. */
const RESTORE_MODES = new Set([...FILE_MODES, "120000"]);

export interface MemoryTreeInput {
  /** The space's memory root (the repository). */
  root: string;
  /** The agent's folder in it: its slug. */
  dir: string;
  /** The message of the commit of what was uncommitted in the folder, when there is any. */
  message?: string;
}

export interface MemoryTree {
  /** The repository's last commit after the folder's own was made; null when it has none. */
  commit: string | null;
  /** The folder's tree in that commit; null when the folder has no committed file. */
  tree: string | null;
}

export interface CopyMemoryInput {
  root: string;
  dir: string;
  /** The folder the copy goes to, inside the data folder and outside the memory root. */
  to: string;
  /** The space's run user, who reads and writes; null without isolation (development). */
  runAs: RunAs | null;
}

export interface CopyMemoryResult {
  /** The files copied, relative to the folder, by path. */
  files: string[];
  /** Entries left out: links, dot-entries, sensitive paths, a file of another owner, anything but a file. */
  skipped: number;
}

export interface ReplaceMemoryInput {
  root: string;
  dir: string;
  /** The folder whose regular files the agent's folder will hold; it must hold a `MEMORY.md`. */
  from: string;
  runAs: RunAs | null;
  message: string;
}

export interface RestoreMemoryInput {
  root: string;
  dir: string;
  /** The memory commit whose version of the folder comes back, a full sha. */
  commit: string;
  runAs: RunAs | null;
  message?: string;
}

export interface MemoryWriteResult {
  /** The new commit; null when the folder already held exactly that. */
  sha: string | null;
  /** The files the commit added, changed or removed, relative to the folder. */
  files: string[];
}

/** One entry a walk saw, relative to the folder walked. */
interface Seen {
  rel: string;
  /** f: regular file, d: folder, l: link, o: anything else. */
  type: "f" | "d" | "l" | "o";
  bytes: number;
}

/** One blob of a tree, relative to the folder. */
interface Entry {
  mode: string;
  sha: string;
  bytes: number;
  rel: string;
}

const isDotPath = (rel: string) => rel.split("/").some((p) => p.startsWith("."));
const byRel = (a: { rel: string }, b: { rel: string }) =>
  a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0;

/** `items` in groups whose joined length stays under ARG_BYTES. */
function batches(items: string[]): string[][] {
  const out: string[][] = [];
  let bytes = Infinity;
  for (const item of items) {
    const b = Buffer.byteLength(item) + 1;
    if (bytes + b > ARG_BYTES) {
      out.push([]);
      bytes = 0;
    }
    out.at(-1)!.push(item);
    bytes += b;
  }
  return out;
}

/**
 * Every entry under `dir`, never following a link, on one file system; a dot-entry is listed but
 * never entered. As the run user with GNU `find -P -xdev`, or by the host with `lstat` without one.
 * A walk that could not finish is refused: what it did not see could not be counted.
 */
async function scan(core: WsCore, dir: string, runAs: RunAs | null): Promise<Seen[]> {
  if (!runAs) return scanDirect(dir);
  const fmt = "%y\\0%P\\0%s\\0";
  const res = await exec(
    "/usr/bin/find",
    [
      "-P",
      dir,
      "-xdev",
      "-mindepth",
      "1",
      "-name",
      ".*",
      "-prune",
      "-printf",
      fmt,
      "-o",
      "-printf",
      fmt,
    ],
    {
      // From /: the child never starts in a folder of the host's.
      cwd: "/",
      env: { PATH: SAFE_PATH, LC_ALL: "C", HOME: "/nonexistent" },
      runAs,
      launcher: core.launcher,
      timeoutMs: SCAN_TIMEOUT_MS,
      maxOutputBytes: SCAN_MAX_OUTPUT,
    },
  );
  if (res.overflow) throw new WorkspaceError("toolarge", "the memory folder holds too many files");
  if (res.code !== 0)
    throw new WorkspaceError(
      "refused",
      `the memory folder could not be read (exit ${res.code}): ${res.stderr.trim().slice(0, 300)}`,
    );
  const parts = res.stdout.split("\0");
  const seen: Seen[] = [];
  for (let k = 0; k + 2 < parts.length; k += 3) {
    const [y, rel, size] = [parts[k]!, parts[k + 1]!, Number(parts[k + 2])];
    if (!rel || !Number.isFinite(size)) continue;
    seen.push({
      rel,
      type: y === "f" ? "f" : y === "d" ? "d" : y === "l" ? "l" : "o",
      bytes: size,
    });
  }
  return seen;
}

/** The walk by the host: `lstat` only, links reported and never followed, one file system. */
async function scanDirect(dir: string): Promise<Seen[]> {
  const dev = (await lstat(dir)).dev;
  const seen: Seen[] = [];
  const queue = [""];
  while (queue.length) {
    const rel = queue.shift()!;
    for (const name of (await readdir(path.join(dir, rel))).sort()) {
      const child = rel ? `${rel}/${name}` : name;
      // ignore: gone since the readdir
      const st = await lstat(path.join(dir, child)).catch(() => null);
      if (!st) continue;
      const type = st.isSymbolicLink() ? "l" : st.isDirectory() ? "d" : st.isFile() ? "f" : "o";
      seen.push({ rel: child, type, bytes: st.size });
      if (type === "d" && st.dev === dev && !name.startsWith(".")) queue.push(child);
    }
  }
  return seen;
}

/** Refuses a copy or a replace past the limits, before anything is written. */
function withinLimits(files: { bytes: number }[]): void {
  const bytes = files.reduce((n, f) => n + f.bytes, 0);
  if (files.length > MEMORY_MERGE_MAX_FILES)
    throw new WorkspaceError(
      "toolarge",
      `more than ${MEMORY_MERGE_MAX_FILES} files in the memory folder`,
    );
  if (bytes > MEMORY_MERGE_MAX_BYTES)
    throw new WorkspaceError(
      "toolarge",
      `more than ${MEMORY_MERGE_MAX_BYTES / 1024 / 1024} MB in the memory folder`,
    );
}

/** A walk's regular files a copy may take: no dot-entry, no sensitive path. */
const takenOf = (core: WsCore, seen: Seen[]) =>
  seen.filter((s) => s.type === "f" && !isDotPath(s.rel) && !core.isHidden(s.rel));

/** The blobs of `tree` (relative to it), or none for no tree. */
async function entriesOf(git: G, tree: string | null): Promise<Entry[]> {
  if (!tree) return [];
  const out: Entry[] = [];
  for (const line of (await git(["ls-tree", "-r", "-l", "-z", "--full-tree", tree])).stdout.split(
    "\0",
  )) {
    if (!line) continue;
    const tab = line.indexOf("\t");
    const [mode, type, sha, size] = line.slice(0, tab).split(/\s+/);
    if (type !== "blob") continue;
    out.push({ mode: mode!, sha: sha!, bytes: Number(size) || 0, rel: line.slice(tab + 1) });
  }
  return out.sort(byRel);
}

/** The tree of the top-level folder `name` of `rev`, or null when `rev` has no folder there. */
async function subtree(git: G, rev: string, name: string): Promise<string | null> {
  const out = (await git(["ls-tree", "-z", rev, "--", literal(name)])).stdout;
  for (const line of out.split("\0")) {
    const tab = line.indexOf("\t");
    const [, type, sha] = line.slice(0, tab).split(" ");
    if (line.slice(tab + 1) === name && type === "tree") return sha!;
  }
  return null;
}

/** The last commit, or null when the repository has none. */
async function headOf(git: G): Promise<string | null> {
  const r = await git(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { ok: [0, 1, 128] });
  return r.code === 0 ? r.stdout.trim() : null;
}

/** The agent's folder in the memory root: a real folder, never a link. `notfound` when missing. */
async function agentFolder(real: string, dir: string): Promise<string> {
  assertSlug(dir, "agent memory folder");
  return realDir(path.join(real, dir), real, "agent memory folder");
}

/**
 * `workTree` (or the `include` paths of it) as a tree, staged by the host's git into an index of
 * its own from `tip`, removed after: a file `runAs` does not own is left out, as a memory commit
 * leaves it.
 */
async function snapshotTree(
  h: HistoryDeps,
  gitDir: string,
  workTree: string,
  o: { tip: string | null; runAs: RunAs | null; include?: string[] },
): Promise<string> {
  const { tip, runAs, include } = o;
  const index = path.join(gitDir, `merge-index-${randomBytes(6).toString("hex")}`);
  try {
    const { G: S } = await h.snap.snapshotWith(gitDir, workTree, index, tip, runAs, [], include);
    return (await S(["write-tree"])).stdout.trim();
  } finally {
    await rm(index, { force: true });
    await rm(`${index}.tip`, { force: true });
  }
}

/**
 * Writes each entry under `folder` as the run user, through a new file renamed over whatever is
 * there; its folders are made first. A path whose folder resolves outside `folder` is refused.
 */
async function writeAs(
  core: WsCore,
  git: G,
  runAs: RunAs | null,
  folder: string,
  entries: Entry[],
): Promise<void> {
  const asUser = (bin: string, args: string[], input?: Buffer) =>
    util(bin, args, { runAs, launcher: core.launcher, ...(input ? { input } : {}) });
  const dirs = [
    ...new Set(entries.map((e) => path.dirname(e.rel)).filter((d) => d !== ".")),
  ].sort();
  for (const d of dirs) await parentInside(folder, d, path.join(folder, d, "x"));
  for (const part of batches(dirs.map((d) => path.join(folder, d))))
    await core.mkdirsAs(part, runAs, runAs?.gid ?? null);
  for (const e of entries) {
    const abs = path.join(folder, e.rel);
    await parentInside(folder, e.rel, abs);
    const bytes = (await git(["cat-file", "blob", e.sha])).raw;
    const tmp = path.join(path.dirname(abs), `.polvo-merge-${randomBytes(6).toString("hex")}`);
    try {
      if (e.mode === "120000") await asUser("/bin/ln", ["-s", "--", bytes.toString("utf8"), tmp]);
      else {
        await asUser("/usr/bin/tee", ["--", tmp], bytes);
        if (e.mode === "100755") await asUser("/bin/chmod", ["+x", "--", tmp]);
      }
      await asUser("/bin/mv", ["-f", "--", tmp, abs]);
    } catch (err) {
      // ignore: best effort; the commit after would show a file left behind
      await asUser("/bin/rm", ["-f", "--", tmp]).catch(() => undefined);
      throw err;
    }
  }
}

/** Removes `rels` under `folder` (recursively: a dot-folder goes whole), as the run user. */
async function removeAs(
  core: WsCore,
  runAs: RunAs | null,
  folder: string,
  rels: string[],
): Promise<void> {
  for (const rel of rels) await parentInside(folder, rel, path.join(folder, rel));
  for (const part of batches(rels.map((r) => path.join(folder, r))))
    await util("/bin/rm", ["-rf", "--", ...part], { runAs, launcher: core.launcher });
}

/**
 * Makes `folder` (the agent's folder `dir` of the memory root `real`) hold exactly `wanted`, as the
 * run user, then commits that folder alone. Only what differs is written: what is on disk is walked
 * as the run user (everything not wanted goes, dot-entries and links too), and what the host's git
 * stages of it says which files already hold the wanted bytes.
 */
async function makeFolder(
  h: HistoryDeps,
  at: { real: string; dir: string; folder: string },
  wanted: Entry[],
  o: { runAs: RunAs | null; message: string },
): Promise<MemoryWriteResult> {
  const { real, dir, folder } = at;
  const gitDir = await h.hostGitDir(real);
  const git = gitIn(h, gitDir);
  const head = await headOf(git);
  const staged = await snapshotTree(h, gitDir, real, {
    tip: head,
    runAs: null,
    include: [literal(dir)],
  });
  const now = new Map(
    (await entriesOf(git, await subtree(git, staged, dir))).map((e) => [e.rel, e]),
  );
  const want = new Map(wanted.map((e) => [e.rel, e]));
  const kindOf = (e: Entry) => (e.mode === "120000" ? "l" : "f");
  const disk = await scan(h.core, folder, o.runAs);
  const onDisk = new Map(disk.map((s) => [s.rel, s]));
  // What goes: anything not wanted as it is; a folder only where a file must be, or a dot-folder,
  // which the walk never enters: what is in it was not seen, so it goes whole, and what is wanted
  // under it is written again (it has no entry in `onDisk`).
  const gone = disk
    .filter((s) => {
      const w = want.get(s.rel);
      if (s.type === "d") return Boolean(w) || isDotPath(s.rel);
      return !w || kindOf(w) !== s.type;
    })
    .map((s) => s.rel);
  const goneSet = new Set(gone);
  const put = wanted.filter((w) => {
    const s = onDisk.get(w.rel);
    const n = now.get(w.rel);
    return (
      goneSet.has(w.rel) || !s || s.type !== kindOf(w) || n?.mode !== w.mode || n.sha !== w.sha
    );
  });
  await removeAs(h.core, o.runAs, folder, gone);
  await writeAs(h.core, git, o.runAs, folder, put);
  // Folders left empty: git keeps none, and the folder is to hold exactly the files.
  await util(
    "/usr/bin/find",
    ["-P", folder, "-xdev", "-mindepth", "1", "-depth", "-type", "d", "-empty", "-delete"],
    {
      runAs: o.runAs,
      launcher: h.core.launcher,
      ok: [0, 1],
    },
  );
  const done = await h.commitLocked(real, o.message, null, [dir]);
  if (!done.sha) return { sha: null, files: [] };
  return {
    sha: done.sha,
    files: done.files.filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)),
  };
}

/** The memory root's real path; one outside the data folder is refused. */
async function rootOf(h: HistoryDeps, root: string): Promise<string> {
  return realDir(root, await h.core.dataDir(), "memory root");
}

/** The agent's folder at the last commit, after what was uncommitted in it is committed alone. */
export async function memoryTree(h: HistoryDeps, o: MemoryTreeInput): Promise<MemoryTree> {
  assertSlug(o.dir, "agent memory folder");
  const real = await rootOf(h, o.root);
  return h.core.memoryLocks.run(real, async () => {
    // A link or a file in its place would be committed as one; missing, its deletion is.
    // ignore: missing is fine
    const st = await lstat(path.join(real, o.dir)).catch(() => null);
    if (st && !st.isDirectory())
      throw new WorkspaceError("confinement", "agent memory folder is not a directory");
    await h.commitLocked(real, o.message, null, [o.dir]);
    const git = gitIn(h, await h.hostGitDir(real));
    const commit = await headOf(git);
    return { commit, tree: commit ? await subtree(git, commit, o.dir) : null };
  });
}

/**
 * The folder `to` checked before anything is written: a real folder, or a path whose nearest
 * existing folder is, inside the data folder and outside the memory root.
 */
async function checkTarget(dataRoot: string | null, memoryRoot: string, to: string): Promise<void> {
  if (!path.isAbsolute(to))
    throw new WorkspaceError("confinement", "copy target path must be absolute");
  let at = path.resolve(to);
  for (;;) {
    let st;
    try {
      st = await lstat(at);
    } catch (err) {
      if (!isErrno(err, "ENOENT") || at === path.dirname(at)) throw err;
      at = path.dirname(at);
      continue;
    }
    if (st.isSymbolicLink() && at === path.resolve(to))
      throw new WorkspaceError("confinement", "copy target is a symlink");
    if (!st.isDirectory() && at === path.resolve(to))
      throw new WorkspaceError("confinement", "copy target is not a directory");
    const real = path.join(await realpath(at), path.relative(at, path.resolve(to)));
    if (dataRoot !== null && (!isInside(real, dataRoot) || real === dataRoot))
      throw new WorkspaceError("confinement", "copy target is outside the data directory");
    if (isInside(real, memoryRoot) || isInside(memoryRoot, real))
      throw new WorkspaceError("confinement", "copy target is inside the memory repository");
    return;
  }
}

/** Copies the agent's folder `dir` into `to`, replacing what is there: regular files only. */
export async function copyMemory(h: HistoryDeps, o: CopyMemoryInput): Promise<CopyMemoryResult> {
  assertSlug(o.dir, "agent memory folder");
  const { core } = h;
  const dataRoot = await core.dataDir();
  const real = await rootOf(h, o.root);
  return core.memoryLocks.run(real, async () => {
    const folder = await agentFolder(real, o.dir);
    await checkTarget(dataRoot, real, o.to);
    const seen = await scan(core, folder, o.runAs);
    withinLimits(takenOf(core, seen));
    const gitDir = await h.hostGitDir(real);
    const git = gitIn(h, gitDir);
    // No tip: a file the snapshot skips (another owner's, past the size cap) is dropped, never
    // taken at its committed version, so it is left out of the copy and counted.
    const staged = await snapshotTree(h, gitDir, real, {
      tip: null,
      runAs: o.runAs,
      include: [literal(o.dir)],
    });
    const files = (await entriesOf(git, await subtree(git, staged, o.dir))).filter(
      (e) => FILE_MODES.has(e.mode) && !isDotPath(e.rel) && !core.isHidden(e.rel),
    );
    withinLimits(files);
    // ignore: not there yet is fine
    if (await lstat(o.to).catch(() => null)) {
      const to = await realDir(o.to, dataRoot, "copy target");
      await util("/usr/bin/find", ["-P", to, "-xdev", "-mindepth", "1", "-delete"], {
        runAs: o.runAs,
        launcher: core.launcher,
      });
    } else await core.mkdirsAs([o.to], o.runAs, o.runAs?.gid ?? null);
    const to = await realDir(o.to, dataRoot, "copy target");
    await writeAs(core, git, o.runAs, to, files);
    const taken = new Set(files.map((e) => e.rel));
    const skipped = seen.filter(
      (s) => (s.type !== "d" || isDotPath(s.rel)) && !taken.has(s.rel),
    ).length;
    return { files: files.map((e) => e.rel), skipped };
  });
}

/**
 * Makes the agent's folder `dir` hold exactly the regular files under `from` (the same skips as a
 * copy), then commits that folder alone. Refused when `from` has no `MEMORY.md`.
 */
export async function replaceMemory(
  h: HistoryDeps,
  o: ReplaceMemoryInput,
): Promise<MemoryWriteResult & { skipped: number }> {
  assertSlug(o.dir, "agent memory folder");
  const { core } = h;
  const dataRoot = await core.dataDir();
  const real = await rootOf(h, o.root);
  return core.memoryLocks.run(real, async () => {
    const folder = await agentFolder(real, o.dir);
    const from = await realDir(o.from, dataRoot, "draft memory folder");
    if (isInside(from, real) || isInside(real, from))
      throw new WorkspaceError(
        "confinement",
        "draft memory folder is inside the memory repository",
      );
    const seen = await scan(core, from, o.runAs);
    const noIndex = () =>
      new WorkspaceError("refused", `the draft memory folder has no ${MEMORY_INDEX_FILE}`);
    if (!seen.some((s) => s.rel === MEMORY_INDEX_FILE && s.type === "f")) throw noIndex();
    withinLimits(takenOf(core, seen));
    const gitDir = await h.hostGitDir(real);
    const git = gitIn(h, gitDir);
    const files = (
      await entriesOf(git, await snapshotTree(h, gitDir, from, { tip: null, runAs: o.runAs }))
    ).filter((e) => FILE_MODES.has(e.mode) && !isDotPath(e.rel) && !core.isHidden(e.rel));
    if (!files.some((e) => e.rel === MEMORY_INDEX_FILE)) throw noIndex();
    withinLimits(files);
    const taken = new Set(files.map((e) => e.rel));
    const skipped = seen.filter(
      (s) => (s.type !== "d" || isDotPath(s.rel)) && !taken.has(s.rel),
    ).length;
    const r = await makeFolder(h, { real, dir: o.dir, folder }, files, {
      runAs: o.runAs,
      message: o.message,
    });
    return { ...r, skipped };
  });
}

/**
 * Makes the agent's folder `dir` hold exactly what it held at `commit`, as a new commit of that
 * folder alone. A `commit` not in the repository is `notfound`.
 */
export async function restoreMemory(
  h: HistoryDeps,
  o: RestoreMemoryInput,
): Promise<MemoryWriteResult> {
  assertSlug(o.dir, "agent memory folder");
  if (!SHA_RE.test(o.commit)) throw new WorkspaceError("config", "invalid memory commit");
  const real = await rootOf(h, o.root);
  return h.core.memoryLocks.run(real, async () => {
    const folder = await agentFolder(real, o.dir);
    const git = gitIn(h, await h.hostGitDir(real));
    const commit = await mustCommit(git, o.commit);
    const wanted = (await entriesOf(git, await subtree(git, commit, o.dir))).filter((e) =>
      RESTORE_MODES.has(e.mode),
    );
    return makeFolder(h, { real, dir: o.dir, folder }, wanted, {
      runAs: o.runAs,
      message: o.message ?? `Restore memory of ${o.dir} to ${commit}`,
    });
  });
}
