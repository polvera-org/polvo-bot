// Bringing a checkout up to date: with its base branch, with its remote branch, and carrying it
// into a thread's next segment. Split from workspaces.ts.

import { rm } from "node:fs/promises";

import type { AgentGitOps } from "./agent-git.js";
import { localSourceDirs, type WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import { mergeTree, moveBack, moveFiles, pendingMergeFile, refreshIndex } from "./merge.js";
import { assertBranchName } from "./paths.js";
import { uploadPackFor } from "./proc.js";
import { classifyRemoteUrl, withRemoteEnv, type GitAuth } from "./remote.js";
import type { SnapshotOps } from "./snapshot.js";
import type { CheckoutRef } from "./types.js";

export function createSyncOps(core: WsCore, snap: SnapshotOps, agent: AgentGitOps) {
  const {
    log,
    netTimeout,
    allowLocal,
    allowHttp,
    remoteOpts,
    mirrorLocks,
    checkoutLocks,
    lockKey,
    hostGit,
    mirrorOf,
    checkRef,
    remoteNameFile,
  } = core;
  const { landedIn, status } = snap;
  const {
    checkoutGitDir,
    agentGit,
    syncCheckout,
    swapTip,
    syncStatus,
    commitIdents,
    foldAgentCommits,
  } = agent;
  return {
    /**
     * "Fetch and sync": brings a checkout up to date with the base branch's tip in the mirror.
     * Unsaved changes (`unsaved`) and a base that was rewritten (`diverged`) change nothing.
     *
     * - Nothing of its own (clean, no app commits): the branch and the files move to the base tip.
     * - Kept commits that already landed in the base (their pull request was merged, by merge
     *   commit, squash or rebase): the same move, and the pull request's remote branch and any
     *   pending merge are forgotten, so the next push opens a new pull request (`landed: true`).
     * - Kept commits that did not land, with `author`: the base tip is merged into the branch, a
     *   merge commit (the branch tip first, the base tip second) by `author`, and the files move
     *   to it (`merged: true`, `tipSha` the merge). The caller stores the new `baseSha`, so diffs,
     *   pushes and the CI guard (`baseSha..tip`) see only the chat's own changes. The remote name
     *   is kept: the next push fast-forwards the same pull request. When the trial merge
     *   conflicts nothing changes, on disk or in refs: `conflicts` with the paths. Without
     *   `author`: `kept_changes`, nothing changes.
     */
    async syncToBase(
      c: CheckoutRef,
      baseBranch: string,
      o: { author?: { name: string; email: string } } = {},
    ): Promise<
      | {
          status: "synced" | "current";
          baseSha: string;
          tipSha?: string;
          landed?: boolean;
          merged?: boolean;
        }
      | { status: "conflicts"; baseSha: string; conflicts: string[] }
      | { status: "unsaved" | "kept_changes" | "diverged"; baseSha: string }
    > {
      checkRef(c);
      assertBranchName(baseBranch);
      const ids = o.author ? commitIdents({ message: "", author: o.author }) : null;
      return checkoutLocks.action(lockKey(c.checkoutPath), async () => {
        const mirror = await mirrorOf(c.mirrorPath);
        const s = await syncStatus(c);
        if (!s.clean) return { status: "unsaved" as const, baseSha: c.baseSha };
        const next = (
          await hostGit(
            mirror,
            ["rev-parse", "--verify", "-q", `refs/heads/${baseBranch}^{commit}`],
            {
              ok: [0, 1],
            },
          )
        ).stdout.trim();
        if (!next) throw new WorkspaceError("base", `base branch "${baseBranch}" not found`);
        const tip = s.tipSha;
        const landed = s.appCommits > 0;
        const isAncestor = async (a: string, b: string) =>
          (await hostGit(mirror, ["merge-base", "--is-ancestor", a, b], { ok: [0, 1] })).code === 0;
        if (landed && !(await landedIn(mirror, tip, next))) {
          if (!ids) return { status: "kept_changes" as const, baseSha: c.baseSha };
          // A base that was rewritten (force-pushed) is not a fast-forward: leave it to the owner.
          if (!(await isAncestor(c.baseSha, next)))
            return { status: "diverged" as const, baseSha: c.baseSha };
          if (await isAncestor(next, tip)) {
            // The branch already holds the base tip (an earlier merge): only the recorded base moves.
            return next === c.baseSha
              ? { status: "current" as const, baseSha: next }
              : { status: "synced" as const, baseSha: next, tipSha: tip };
          }
          const m = await mergeTree(hostGit, mirror, tip, next);
          if (!m.clean)
            return { status: "conflicts" as const, baseSha: c.baseSha, conflicts: m.conflicts };
          const { checkout, gitDir } = await checkoutGitDir(c);
          const G = agentGit(c, gitDir, mirror);
          // Files first, as the harness user: git refuses, and changes nothing, over an unsaved edit.
          await moveFiles(G, checkout, tip, m.tree);
          const sha = await mirrorLocks
            .run(mirror, async () => {
              const made = (
                await hostGit(mirror, ["commit-tree", m.tree, "-p", tip, "-p", next, "-F", "-"], {
                  input: `Merge branch '${baseBranch}'\n`,
                  extraEnv: {
                    GIT_AUTHOR_NAME: ids.author.name,
                    GIT_AUTHOR_EMAIL: ids.author.email,
                    GIT_COMMITTER_NAME: ids.committer.name,
                    GIT_COMMITTER_EMAIL: ids.committer.email,
                  },
                })
              ).stdout.trim();
              await swapTip(mirror, c.branch, made, tip);
              return made;
            })
            .catch(async (e: unknown) => {
              await moveBack(G, checkout, m.tree, tip);
              throw e;
            });
          // As after a commit: a copy whose `.git` the agent broke still has the merged files.
          await syncCheckout(c, mirror, sha).catch((err: unknown) => {
            log.warn({ err, path: c.checkoutPath }, "checkout not moved to the merge commit");
          });
          return { status: "synced" as const, baseSha: next, tipSha: sha, merged: true };
        }
        if (!landed && next === tip) return { status: "current" as const, baseSha: next };
        // A base that was rewritten (force-pushed) is not a fast-forward: leave it to the owner.
        // Kept work that landed by squash or rebase is not an ancestor; the copy's base must be.
        if (!(await isAncestor(landed ? c.baseSha : tip, next)))
          return { status: "diverged" as const, baseSha: c.baseSha };
        const { checkout, gitDir } = await checkoutGitDir(c);
        const G = agentGit(c, gitDir, mirror);
        // Two-tree read: the files move from the old tip to the new one; a clean tree has nothing to
        // lose. Its index is refreshed first, or a file with stale stat data reads as "not uptodate".
        // Files first, then the branch: a read that fails leaves the branch at the files' tip.
        await refreshIndex(G, checkout);
        await G(["read-tree", "-m", "-u", tip, next], { workTree: checkout, cwd: checkout });
        await mirrorLocks
          .run(mirror, () => swapTip(mirror, c.branch, next, tip))
          .catch(async (e: unknown) => {
            await moveBack(G, checkout, next, tip);
            throw e;
          });
        await G(["update-ref", `refs/heads/${c.branch}`, next]);
        await G(["symbolic-ref", "HEAD", `refs/heads/${c.branch}`]);
        if (landed) {
          // The pull request is done: its remote branch is not reused for the next one.
          await rm(remoteNameFile(mirror, c.branch), { force: true });
          await rm(pendingMergeFile(mirror, c.branch), { force: true });
        }
        return landed
          ? { status: "synced" as const, baseSha: next, landed: true }
          : { status: "synced" as const, baseSha: next };
      });
    },

    /**
     * Brings commits that landed on the branch's remote copy (`remoteBranch` on `remoteUrl`: a fix
     * GitHub merged into it, or one Polvo landed) into the local branch, so its next push is a
     * fast-forward (github-autofix design 2.2). Fetched into the mirror's `refs/polvo/remote/*`,
     * never over a local branch. The remote holds the local tip: a fast-forward; both moved: a merge
     * commit by `author`, or `conflicts` and nothing changed. Unsaved changes: nothing done.
     */
    async syncToRemote(
      c: CheckoutRef,
      o: { remoteUrl: string; remoteBranch: string; auth?: GitAuth; author: { name: string; email: string } },
    ): Promise<
      | { status: "current" | "synced"; tipSha: string; remoteSha: string; merged?: boolean }
      | { status: "conflicts"; remoteSha: string; conflicts: string[] }
      | { status: "unsaved" }
      | { status: "gone" }
    > {
      checkRef(c);
      assertBranchName(o.remoteBranch);
      classifyRemoteUrl(o.remoteUrl, { allowLocal, allowLoopbackHttp: allowHttp(o.remoteUrl) });
      const ids = commitIdents({ message: "", author: o.author });
      return checkoutLocks.action(lockKey(c.checkoutPath), async () => {
        const mirror = await mirrorOf(c.mirrorPath);
        const s = await syncStatus(c);
        if (!s.clean) return { status: "unsaved" as const };
        const ref = `refs/polvo/remote/${o.remoteBranch}`;
        const remote = await mirrorLocks.run(mirror, async () => {
          await hostGit(mirror, ["update-ref", "-d", ref], { ok: [0, 1] });
          await withRemoteEnv(o.remoteUrl, o.auth, remoteOpts(o.remoteUrl, allowLocal), (extraEnv, protocols) =>
            hostGit(
              mirror,
              [
                "fetch",
                "--quiet",
                "--no-write-fetch-head",
                ...(protocols.includes("file") ? [uploadPackFor(localSourceDirs(o.remoteUrl))] : []),
                "--",
                o.remoteUrl,
                `+refs/heads/${o.remoteBranch}:${ref}`,
              ],
              // 128: the branch is not on the remote (any more).
              { protocols, extraEnv, timeoutMs: netTimeout, safeDirs: protocols.includes("file") ? [o.remoteUrl] : [], ok: [0, 128] },
            ),
          );
          return (await hostGit(mirror, ["rev-parse", "--verify", "-q", `${ref}^{commit}`], { ok: [0, 1] })).stdout.trim();
        });
        if (!remote) return { status: "gone" as const };
        const tip = s.tipSha;
        const isAncestor = async (a: string, b: string) =>
          (await hostGit(mirror, ["merge-base", "--is-ancestor", a, b], { ok: [0, 1] })).code === 0;
        if (await isAncestor(remote, tip)) return { status: "current" as const, tipSha: tip, remoteSha: remote };
        const { checkout, gitDir } = await checkoutGitDir(c);
        if (await isAncestor(tip, remote)) {
          const G = agentGit(c, gitDir, mirror);
          // Two-tree read, as `syncToBase`: a clean tree has nothing to lose, once its index is
          // refreshed (after a host commit it has no stat data at all). Files first, then the
          // branch: a read that fails leaves the branch at the files' tip.
          await refreshIndex(G, checkout);
          await G(["read-tree", "-m", "-u", tip, remote], { workTree: checkout, cwd: checkout });
          await mirrorLocks
            .run(mirror, () => swapTip(mirror, c.branch, remote, tip))
            .catch(async (e: unknown) => {
              await moveBack(G, checkout, remote, tip);
              throw e;
            });
          await G(["update-ref", `refs/heads/${c.branch}`, remote]);
          await G(["symbolic-ref", "HEAD", `refs/heads/${c.branch}`]);
          return { status: "synced" as const, tipSha: remote, remoteSha: remote };
        }
        const m = await mergeTree(hostGit, mirror, tip, remote);
        if (!m.clean) return { status: "conflicts" as const, remoteSha: remote, conflicts: m.conflicts };
        const G = agentGit(c, gitDir, mirror);
        await moveFiles(G, checkout, tip, m.tree);
        const sha = await mirrorLocks
          .run(mirror, async () => {
            const made = (
              await hostGit(mirror, ["commit-tree", m.tree, "-p", tip, "-p", remote, "-F", "-"], {
                input: `Merge ${o.remoteBranch} from the remote\n`,
                extraEnv: {
                  GIT_AUTHOR_NAME: ids.author.name,
                  GIT_AUTHOR_EMAIL: ids.author.email,
                  GIT_COMMITTER_NAME: ids.committer.name,
                  GIT_COMMITTER_EMAIL: ids.committer.email,
                },
              })
            ).stdout.trim();
            await swapTip(mirror, c.branch, made, tip);
            return made;
          })
          .catch(async (e: unknown) => {
            await moveBack(G, checkout, m.tree, tip);
            throw e;
          });
        await syncCheckout(c, mirror, sha).catch((err: unknown) => {
          log.warn({ err, path: c.checkoutPath }, "checkout not moved to the merge commit");
        });
        return { status: "synced" as const, tipSha: sha, remoteSha: remote, merged: true };
      });
    },

    /**
     * Threads: let the next segment continue in this checkout. Folds agent commits and reports
     * whether the tree is clean; the engine decides whether to carry it or start fresh.
     */
    async carryCheckout(
      c: CheckoutRef,
    ): Promise<{ checkout: CheckoutRef; clean: boolean; folded: boolean }> {
      checkRef(c);
      return checkoutLocks.action(lockKey(c.checkoutPath), async () => {
        await checkoutGitDir(c);
        const { folded } = await foldAgentCommits(c);
        const s = await status(c);
        return { checkout: { ...c }, clean: s.clean, folded };
      });
    },
  };
}
