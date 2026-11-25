// Session actions (architecture 6.3): read, diff, commit and discard a checkout. Split from workspaces.ts.

import { rm } from "node:fs/promises";
import path from "node:path";

import { exists } from "@polvo/base/node";

import type { AgentGitOps } from "./agent-git.js";
import { statOf, type WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import type { LeaseOption } from "./locks.js";
import { pendingMergeFile } from "./merge.js";
import { literal, safeRepoRel } from "./paths.js";
import { git } from "./proc.js";
import type { SnapshotOps } from "./snapshot.js";
import type {
  CheckoutRef,
  CommitInput,
  CommitResult,
  DiffStat,
  FilePatch,
  SkippedFile,
} from "./types.js";

export function createActionOps(core: WsCore, snap: SnapshotOps, agent: AgentGitOps) {
  const {
    maxPatchBytes,
    maxDiffBytes,
    maxPatchFiles,
    setprivBin,
    isHidden,
    mirrorLocks,
    indexLocks,
    checkoutLocks,
    lockKey,
    hostGit,
    mirrorOf,
    checkRef,
    indexFile,
    strippedFile,
    remoteNameFile,
    removeTree,
  } = core;
  const { snapshot, status } = snap;
  const { commitIdents, commitIn } = agent;
  return {
    /** Nothing in the working tree differs from the branch tip. */
    async isClean(c: CheckoutRef): Promise<boolean> {
      return (await status(c)).clean;
    },

    /** Uncommitted changes, or app commits on the branch. Discard needs confirmation when true. */
    async hasUnsavedWork(c: CheckoutRef): Promise<boolean> {
      const s = await status(c);
      return !s.clean || s.appCommits > 0;
    },

    /** Summary and per-file patches against the branch tip, size-capped. Allowed during a run. */
    async diff(c: CheckoutRef): Promise<{
      stat: DiffStat;
      patches: FilePatch[];
      skipped: SkippedFile[];
      truncated: boolean;
    }> {
      const s = await snapshot(c);
      const visible = s.files.filter((f) => !f.hidden && !f.binary);
      const wanted = visible.slice(0, maxPatchFiles);
      const patchOf = new Map<string, string>();
      const flags = [
        "diff",
        "--cached",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        s.tip,
        "--",
      ];
      await indexLocks.run(s.index, async () => {
        const G = (args: string[]) =>
          git(args, {
            setprivBin,
            gitDir: s.mirror,
            workTree: s.checkout,
            extraEnv: { GIT_INDEX_FILE: s.index },
          });
        if (!wanted.length) return;
        const out = (await G([...flags, ...wanted.map((f) => literal(f.path))])).stdout;
        const parts = out.split(/^(?=diff --git )/m).filter((x) => x.startsWith("diff --git "));
        if (parts.length === wanted.length)
          wanted.forEach((f, i) => patchOf.set(f.path, parts[i]!));
        else
          for (const f of wanted)
            patchOf.set(f.path, (await G([...flags, literal(f.path)])).stdout);
      });
      let total = 0;
      let truncated = visible.length > wanted.length;
      const patches: FilePatch[] = s.files.map((f) => {
        const p = patchOf.get(f.path);
        if (f.hidden || p === undefined)
          return { path: f.path, patch: null, hidden: f.hidden, truncated: !f.hidden && !f.binary };
        const bytes = Buffer.byteLength(p);
        if (bytes > maxPatchBytes || total + bytes > maxDiffBytes) {
          truncated = true;
          return { path: f.path, patch: null, hidden: false, truncated: true };
        }
        total += bytes;
        return { path: f.path, patch: p, hidden: false, truncated: false };
      });
      return { stat: statOf(s.files), patches, skipped: s.skipped, truncated };
    },

    /** One file's patch, for the diff view. Sensitive files are refused. */
    async diffFile(c: CheckoutRef, rel: string, o: { maxBytes?: number } = {}): Promise<FilePatch> {
      const clean = safeRepoRel(rel);
      if (isHidden(clean)) throw new WorkspaceError("sensitive", "file is sensitive");
      const s = await snapshot(c);
      const out = await indexLocks.run(
        s.index,
        async () =>
          (
            await git(
              [
                "diff",
                "--cached",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                s.tip,
                "--",
                literal(clean),
              ],
              {
                setprivBin,
                gitDir: s.mirror,
                workTree: s.checkout,
                extraEnv: { GIT_INDEX_FILE: s.index },
              },
            )
          ).stdout,
      );
      const cap = o.maxBytes ?? maxDiffBytes;
      if (Buffer.byteLength(out) > cap)
        return { path: clean, patch: null, hidden: false, truncated: true };
      return { path: clean, patch: out, hidden: false, truncated: false };
    },

    /**
     * Commit the working tree (minus sensitive, too-large and foreign files) onto the branch in the
     * mirror, as the owner. The checkout is then moved to the new commit as the harness user, so the
     * agent's next run sees a clean tree. `sha: null` means nothing to commit.
     */
    async commit(c: CheckoutRef, o: CommitInput, opt?: LeaseOption): Promise<CommitResult> {
      const ids = commitIdents(o);
      return checkoutLocks.action(lockKey(c.checkoutPath), () => commitIn(c, o, ids), opt);
    },

    /**
     * Remove the checkout and delete its branch in the mirror. Without `force`, returns
     * `needsConfirm: true` instead when there is unsaved work (CHAT-26).
     */
    async discard(c: CheckoutRef, o: { force?: boolean } = {}): Promise<{ needsConfirm: boolean }> {
      checkRef(c);
      return checkoutLocks.action(lockKey(c.checkoutPath), async () => {
        const mirror = await mirrorOf(c.mirrorPath);
        if (!o.force && (await exists(c.checkoutPath))) {
          // ignore: a checkout that cannot be read asks for confirmation, as unsaved work does
          const s = await status(c).catch(() => null);
          if (!s || !s.clean || s.appCommits > 0) return { needsConfirm: true };
        }
        await removeTree(path.resolve(c.checkoutPath), c.runAs);
        await mirrorLocks.run(mirror, async () => {
          await hostGit(mirror, ["update-ref", "-d", `refs/heads/${c.branch}`], {
            ok: [0, 1, 128],
          });
        });
        await rm(indexFile(mirror, c.branch), { force: true });
        await rm(strippedFile(mirror, c.branch), { force: true });
        await rm(pendingMergeFile(mirror, c.branch), { force: true });
        await rm(remoteNameFile(mirror, c.branch), { force: true });
        return { needsConfirm: false };
      });
    },
  };
}
