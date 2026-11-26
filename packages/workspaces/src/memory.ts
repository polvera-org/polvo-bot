// Agent memory (architecture 6.4): a space's memory repository and its commits. Split from workspaces.ts.

import { chmod, chown, lstat, mkdir } from "node:fs/promises";
import path from "node:path";

import { exists } from "@polvo/base/node";

import type { WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import { readMemoryIndex, type ReadIndexInput } from "./memory-index.js";
import { assertSlug, isInside, realDir } from "./paths.js";
import { git, type RunAs } from "./proc.js";
import type { SnapshotOps } from "./snapshot.js";
import type { SkippedFile } from "./types.js";

export function createMemoryOps(core: WsCore, snap: SnapshotOps) {
  const { memoryLocks, dataDir, hostGit } = core;
  const { snapshotWith } = snap;
  return {
    /**
     * The memory repository of a space (`root`, whose `.git` only the host can read) and one agent's
     * directory in it, which the harness group can write.
     */
    async ensureMemory(o: {
      root: string;
      agentSlug: string;
      gid: number | null;
    }): Promise<{ dir: string }> {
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
        const dir = path.join(real, o.agentSlug);
        // ignore: not there yet, so it is made below (any other failure fails that mkdir)
        const st = await lstat(dir).catch(() => null);
        if (st && (st.isSymbolicLink() || !st.isDirectory())) {
          throw new WorkspaceError("confinement", "agent memory path is not a directory");
        }
        if (!st) await mkdir(dir);
        if (o.gid !== null) {
          await chown(dir, process.getuid?.() ?? -1, o.gid);
          await chmod(dir, 0o2770);
        }
        return { dir };
      });
    },

    /**
     * Commit whatever changed in a space's memory (after a run). The host runs git here as itself:
     * the repository's `.git` is host-only, so nothing an agent wrote can configure it.
     */
    async commitMemory(o: {
      root: string;
      message?: string;
      runAs?: RunAs | null;
    }): Promise<{ sha: string | null; files: string[]; skipped: SkippedFile[] }> {
      const real = await realDir(o.root, await dataDir(), "memory root");
      return memoryLocks.run(real, async () => {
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
        const head = await hostGit(gitDir, ["rev-parse", "--verify", "-q", "HEAD^{commit}"], {
          ok: [0, 1, 128],
        });
        const parent = head.code === 0 ? head.stdout.trim() : null;
        const index = path.join(gitDir, "index");
        const { G, skipped } = await snapshotWith(gitDir, real, index, parent, o.runAs ?? null, []);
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
        const ident = {
          GIT_AUTHOR_NAME: "polvo",
          GIT_AUTHOR_EMAIL: "polvo@localhost",
          GIT_COMMITTER_NAME: "polvo",
          GIT_COMMITTER_EMAIL: "polvo@localhost",
        };
        const message =
          (o.message ?? "memory: update").replaceAll("\0", "").trim().slice(0, 2000) ||
          "memory: update";
        const sha = (
          await hostGit(
            gitDir,
            ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-F", "-"],
            {
              input: `${message}\n`,
              extraEnv: ident,
            },
          )
        ).stdout.trim();
        await hostGit(gitDir, ["update-ref", "HEAD", sha, ...(parent ? [parent] : [])]);
        return { sha, files, skipped };
      });
    },

    /**
     * The head of `MEMORY.md` (or another index file) in an agent's memory folder, read as the run
     * user: at most 500 lines or 70 KB by default, cut on a line. Null when there is nothing to
     * show (missing, empty, a link, not a regular file). See memory-index.ts.
     */
    readMemoryIndex: (o: ReadIndexInput) => readMemoryIndex(core, o),
  };
}
