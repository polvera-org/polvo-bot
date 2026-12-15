// Agent memory (architecture 6.4): a space's memory repository and its commits. Split from workspaces.ts.

import { constants as fsc } from "node:fs";
import { chmod, chown, lstat, mkdir, open, rm } from "node:fs/promises";
import path from "node:path";

import { exists, isErrno } from "@polvo/base/node";

import type { WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import {
  MEMORY_IDENT,
  listMemory,
  memoryChanges,
  undoMemory,
  type HistoryDeps,
  type ListMemoryInput,
  type MemoryChangesInput,
  type UndoMemoryInput,
} from "./memory-history.js";
import { createMemoryFiles } from "./memory-files.js";
import {
  copyMemory,
  memoryTree,
  replaceMemory,
  restoreMemory,
  type CopyMemoryInput,
  type MemoryTreeInput,
  type ReplaceMemoryInput,
  type RestoreMemoryInput,
} from "./memory-merge.js";
import {
  MEMORY_INDEX_FILE,
  readMemoryIndex,
  SHARED_DIR,
  type ReadIndexInput,
} from "./memory-index.js";
import { readMemoryLog, type ReadLogInput } from "./memory-log.js";
import { assertSlug, isInside, literal, realDir } from "./paths.js";
import { git, util, type RunAs } from "./proc.js";
import type { SnapshotOps } from "./snapshot.js";
import type { SkippedFile } from "./types.js";

/** git with a snapshot's own index (`snapshotWith`). */
type Git = Awaited<ReturnType<SnapshotOps["snapshotWith"]>>["G"];

/**
 * Takes out of the staged snapshot every empty `<agent>/MEMORY.md` the last commit does not have:
 * the file `ensureMemory` seeds, which is no change of the run's, so a run that wrote nothing
 * makes no commit and records no memory change. Once the agent writes in it, it is committed.
 */
async function dropSeeds(G: Git, parent: string | null): Promise<void> {
  const staged = (await G(["ls-files", "-s", "-z", "--", `:(glob)*/${MEMORY_INDEX_FILE}`])).stdout
    .split("\0")
    .filter(Boolean);
  if (!staged.length) return;
  const empty = (await G(["hash-object", "-t", "blob", "--stdin"], { input: "" })).stdout.trim();
  for (const entry of staged) {
    // `<mode> <sha> <stage>\t<path>`
    const tab = entry.indexOf("\t");
    const sha = entry.slice(0, tab).split(" ")[1];
    const rel = entry.slice(tab + 1);
    if (sha !== empty || rel.startsWith(`${SHARED_DIR}/`)) continue;
    const known =
      parent !== null &&
      (await G(["cat-file", "-e", `${parent}:${rel}`], { ok: [0, 1, 128] })).code === 0;
    if (!known) await G(["rm", "--cached", "-q", "--", literal(rel)]);
  }
}

/**
 * An empty `MEMORY.md` in an agent's folder when it has none, so the file every run is shown is
 * always there to write in. Made as the run user, like every file the agent writes there (the
 * snapshot skips a file of another owner); an entry already there, a link included, is left as it
 * is. Never committed on its own (`dropSeeds`). Throws on a failed write; `ensureMemory` logs it
 * and goes on. The caller holds the root's memory lock.
 */
async function seedIndex(dir: string, runAs: RunAs | null, launcher: WsCore["launcher"]): Promise<void> {
  const file = path.join(dir, MEMORY_INDEX_FILE);
  // lstat looks at the entry only, never at what a link points to.
  const st = await lstat(file).catch((err: unknown) => {
    if (isErrno(err, "ENOENT")) return null;
    throw err;
  });
  if (st) return;
  // `tee -a` of nothing: creates the file, and appends nothing to one made since the lstat.
  if (runAs) await util("/usr/bin/tee", ["-a", "--", file], { runAs, input: "", launcher });
  else {
    try {
      await (await open(file, fsc.O_CREAT | fsc.O_EXCL | fsc.O_WRONLY | fsc.O_NOFOLLOW, 0o666)).close();
    } catch (err) {
      if (!isErrno(err, "EEXIST")) throw err;
    }
  }
}

export function createMemoryOps(core: WsCore, snap: SnapshotOps) {
  const { memoryLocks, dataDir, hostGit, launcher, log } = core;
  const { snapshotWith } = snap;
  /** The memory root's `.git`, refused unless it is the host's own directory. */
  async function hostGitDir(real: string): Promise<string> {
    const gitDir = path.join(real, ".git");
    // ignore: no `.git` is refused just below
    const st = await lstat(gitDir).catch(() => null);
    if (
      !st ||
      st.isSymbolicLink() ||
      !st.isDirectory() ||
      st.uid !== (process.getuid?.() ?? st.uid)
    ) {
      throw new WorkspaceError("confinement", "memory .git is not the host's directory");
    }
    return gitDir;
  }

  /**
   * Commit whatever changed under `real`, the memory root, as the host. `folders` (top-level
   * folder names: agent slugs or `_shared`): only those are staged, from a fresh index of the
   * last commit, so the commit holds nothing else (review S2); absent, the whole root. The caller
   * holds the root's memory lock.
   */
  async function commitLocked(
    real: string,
    message: string | undefined,
    runAs: RunAs | null,
    folders?: string[],
  ): Promise<{ sha: string | null; files: string[]; skipped: SkippedFile[] }> {
    for (const f of folders ?? []) if (f !== SHARED_DIR) assertSlug(f, "memory folder");
    if (folders && folders.length === 0) return { sha: null, files: [], skipped: [] };
    const gitDir = await hostGitDir(real);
    const head = await hostGit(gitDir, ["rev-parse", "--verify", "-q", "HEAD^{commit}"], {
      ok: [0, 1, 128],
    });
    const parent = head.code === 0 ? head.stdout.trim() : null;
    const index = path.join(gitDir, "index");
    // Limited: start from the last commit, never from what an earlier snapshot left staged. A
    // folder neither on disk nor in that commit is left out (`git add` refuses a pathspec that
    // matches nothing).
    let include: string[] | undefined;
    if (folders) {
      await rm(index, { force: true });
      include = [];
      for (const f of folders) {
        const known =
          (await exists(path.join(real, f))) ||
          (parent !== null &&
            (await hostGit(gitDir, ["cat-file", "-e", `${parent}:${f}`], { ok: [0, 1, 128] }))
              .code === 0);
        if (known) include.push(literal(f));
      }
      if (include.length === 0) return { sha: null, files: [], skipped: [] };
    }
    const { G, skipped } = await snapshotWith(gitDir, real, index, parent, runAs, [], include);
    await dropSeeds(G, parent);
    const tree = (await G(["write-tree"])).stdout.trim();
    const files = parent
      ? (
          await G([
            "diff",
            "--cached",
            "--name-only",
            "-z",
            "--no-renames",
            "--no-ext-diff",
            parent,
          ])
        ).stdout
          .split("\0")
          .filter(Boolean)
      : (await G(["ls-files", "-z"])).stdout.split("\0").filter(Boolean);
    if (!files.length) return { sha: null, files, skipped };
    const text =
      (message ?? "memory: update").replaceAll("\0", "").trim().slice(0, 2000) ||
      "memory: update";
    const sha = (
      await hostGit(gitDir, ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-F", "-"], {
        input: `${text}\n`,
        extraEnv: MEMORY_IDENT,
      })
    ).stdout.trim();
    await hostGit(gitDir, ["update-ref", "HEAD", sha, ...(parent ? [parent] : [])]);
    return { sha, files, skipped };
  }

  /**
   * A directory of the memory root the harness group writes (`02770`), made if missing. A link or
   * anything but a directory in its place is refused. The caller holds the root's memory lock.
   */
  async function groupDir(real: string, name: string, gid: number | null, what: string) {
    const dir = path.join(real, name);
    // ignore: not there yet, so it is made below (any other failure fails that mkdir)
    const st = await lstat(dir).catch(() => null);
    if (st && (st.isSymbolicLink() || !st.isDirectory())) {
      throw new WorkspaceError("confinement", `${what} is not a directory`);
    }
    if (!st) await mkdir(dir);
    if (gid !== null) {
      await chown(dir, process.getuid?.() ?? -1, gid);
      await chmod(dir, 0o2770);
    }
    return dir;
  }

  const history: HistoryDeps = { core, snap, hostGitDir, commitLocked };

  return {
    /**
     * The memory repository of a space (`root`, whose `.git` only the host can read), one agent's
     * directory in it and the space's shared knowledge directory (`_shared`, agent memory design
     * 3.1), both of which the harness group can write. The agent's directory always holds a
     * `MEMORY.md`: an empty one is seeded when it has none (`seedIndex`); `_shared` gets no
     * `INDEX.md`.
     */
    async ensureMemory(o: {
      root: string;
      agentSlug: string;
      gid: number | null;
      /** The space's run user, who owns the seeded `MEMORY.md`; null or absent without isolation. */
      runAs?: RunAs | null;
    }): Promise<{ dir: string; knowledgeDir: string }> {
      assertSlug(o.agentSlug, "agent slug");
      const root = await dataDir();
      const abs = path.resolve(o.root);
      if (root !== null && (!isInside(abs, root) || abs === root)) {
        throw new WorkspaceError("confinement", "memory root is outside the data directory");
      }
      return memoryLocks.run(abs, async () => {
        if (!(await exists(abs))) await mkdir(abs, { recursive: true });
        const real = await realDir(abs, root, "memory root");
        if (o.gid !== null) await chown(real, process.getuid?.() ?? -1, o.gid);
        await chmod(real, 0o750);
        const gitDir = path.join(real, ".git");
        if (!(await exists(gitDir))) {
          await git(["init", "-q", "-b", "main", "--template=", real], { safeDirs: [real] });
        }
        await chmod(gitDir, 0o700);
        const dir = await groupDir(real, o.agentSlug, o.gid, "agent memory path");
        // A seed that fails (a read-only root, a full disk) never fails the run: its context then
        // shows empty contents for MEMORY.md, as for an empty file.
        await seedIndex(dir, o.runAs ?? null, launcher).catch((err: unknown) =>
          log.warn({ err, dir }, "could not seed MEMORY.md; the run goes on"),
        );
        const knowledgeDir = await groupDir(real, SHARED_DIR, o.gid, "shared memory path");
        return { dir, knowledgeDir };
      });
    },

    /**
     * Commit whatever changed in a space's memory (after a run). `folders`: only these top-level
     * folders (the run's agent folder and `_shared`), so a run's commit holds only what that run
     * could write and another agent's edits wait for their own run's commit (review S2); absent,
     * the whole root. The host runs git here as itself: the repository's `.git` is host-only, so
     * nothing an agent wrote can configure it.
     */
    async commitMemory(o: {
      root: string;
      message?: string;
      runAs?: RunAs | null;
      folders?: string[];
    }): Promise<{ sha: string | null; files: string[]; skipped: SkippedFile[] }> {
      const real = await realDir(o.root, await dataDir(), "memory root");
      return memoryLocks.run(real, () =>
        commitLocked(real, o.message, o.runAs ?? null, o.folders),
      );
    },

    /** What a memory commit changed in one agent's folder, with bounded patches (memory-history.ts). */
    memoryChanges: (o: MemoryChangesInput) => memoryChanges(history, o),

    /** Undoes a memory commit in one agent's folder as a new commit (memory-history.ts). */
    undoMemory: (o: UndoMemoryInput) => undoMemory(history, o),

    /** One agent's memory folder: files, sizes, times; read-only and bounded (memory-history.ts). */
    listMemory: (o: ListMemoryInput) => listMemory(history, o),

    /** An agent folder's tree at the last commit, after its uncommitted files are committed (memory-merge.ts). */
    memoryTree: (o: MemoryTreeInput) => memoryTree(history, o),

    /** Copies an agent's folder's regular files into another folder, for a draft (memory-merge.ts). */
    copyMemory: (o: CopyMemoryInput) => copyMemory(history, o),

    /** Makes an agent's folder hold exactly a draft's regular files, as one commit (memory-merge.ts). */
    replaceMemory: (o: ReplaceMemoryInput) => replaceMemory(history, o),

    /** Puts an agent's folder back as it was at a commit, as a new commit (memory-merge.ts). */
    restoreMemory: (o: RestoreMemoryInput) => restoreMemory(history, o),

    /**
     * The head of `MEMORY.md` (or another index file) in an agent's memory folder, read as the run
     * user: at most 500 lines or 70 KB by default, cut on a line. Null when there is nothing to
     * show (missing, empty, a link, not a regular file). See memory-index.ts.
     */
    readMemoryIndex: (o: ReadIndexInput) => readMemoryIndex(core, o),

    /**
     * The last lines of an agent's daily memory log (`log/YYYY-MM-DD.md`), newest day filled from
     * the days before, oldest first, each with its day; read as the run user. See memory-log.ts.
     */
    readMemoryLog: (o: ReadLogInput) => readMemoryLog(core, o),

    /**
     * Access to named memory folders (an agent's own, the space's shared one): `listMemoryFiles`,
     * `readMemoryFile`, `searchMemoryFiles` for a voice call's talker and the Folders tab, and
     * `writeMemoryFile`, `deleteMemoryPath` for the Folders tab's owner. Every path rule is in
     * memory-files.ts.
     */
    ...createMemoryFiles(core),
  };
}
