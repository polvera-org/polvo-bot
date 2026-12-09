// The branch's remote: push, the remembered remote name, pull requests on GitHub, the remote head,
// and the work watcher's reads (agent-computer design 8.4). Split from workspaces.ts.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { isErrno } from "@polvo/base/node";

import type { AgentGitOps } from "./agent-git.js";
import { SHA_RE, type WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import { POLVO_REMOTE_BRANCH_RE, assertBranchName, isBranchName } from "./paths.js";
import {
  classifyRemoteUrl,
  getPr as getPrRequest,
  landedPr as landedPrRequest,
  openPr as openPrRequest,
  updatePr as updatePrRequest,
  pushFailureDetail,
  pushFailureHint,
  pushRefspec,
  withRemoteEnv,
  type GitAuth,
  type GithubResult,
  type LandedPr,
  type LandedPrInput,
  type OpenPrInput,
  type OpenPrResult,
  type PrRef,
  type PrState,
  type UpdatePrInput,
} from "./remote.js";
import type { LeaseOption } from "./locks.js";
import type { SnapshotOps } from "./snapshot.js";
import type { CheckoutRef } from "./types.js";

export function createRemoteOps(core: WsCore, snap: SnapshotOps, agent: AgentGitOps) {
  const {
    log,
    netTimeout,
    allowLocal,
    allowHttp,
    remoteOpts,
    fetchImpl,
    apiBase,
    mirrorLocks,
    checkoutLocks,
    lockKey,
    hostGit,
    mirrorOf,
    checkRef,
    remoteNameFile,
  } = core;
  const { assertLandParents, ciChanged, forkPoint, appCommits } = snap;
  const { checkoutGitDir, agentGit } = agent;
  return {
    /**
     * Push the branch from the mirror (CHAT-27). Only agent/*, never the base, never forced, never
     * with CI configuration changes. Credentials are used for this call only.
     */
    /**
     * Push the agent branch. `remoteBranch` (an `agent/*` or `polvo/*` name) is where it lands on
     * the remote; the local name is what the confinement checks look at. A different remote name is
     * remembered for the branch (`remoteBranchOf`), so a later push updates the same pull request.
     */
    /**
     * `createOnly`: the remote branch must not exist yet (a lease with an empty expected value,
     * `--force-with-lease=refs/heads/<to>:`). Without it a push that is not forced still
     * fast-forwards a branch someone else made at an ancestor of ours. A name that exists is
     * refused with `stale`, and the caller picks another.
     */
    async push(
      c: CheckoutRef,
      o: {
        remoteUrl: string;
        auth?: GitAuth;
        baseBranch?: string;
        remoteBranch?: string;
        createOnly?: boolean;
        /**
         * What the pull request goes into: a branch of the mirror or a commit. The CI guard diffs
         * from where the branch left it (`merge-base(guardBase, tip)..tip`), so commits a stacked
         * branch carries from the lead are checked too. Absent: from `c.baseSha`.
         */
        guardBase?: string;
        /** The commit the owner approved. Any other tip is refused, nothing is pushed. */
        expectSha?: string;
        /**
         * Landing a fix on a pull request's own branch: the tip must be exactly one commit whose
         * only parent is `onto`, and the remote branch must be at `onto` when the push lands (a
         * lease on that value). With no `+` in the refspec and the tip a child of `onto`, the
         * update can only be that fast-forward. Anything else is refused and nothing is pushed.
         */
        onto?: string;
        /**
         * With `onto` only (github-loop design §4.4): the tip is a merge commit whose parents are
         * exactly `onto` and this commit of the pull request's base, in that order. A CI path it
         * changes against `onto` must be as the base has it (it came from the base untouched).
         */
        mergeOf?: string;
        /**
         * With `onto` only: the remote branch may be any name but `baseBranch`, not just an
         * agent/* or polvo/* one (`landFixes: "same_repo"`).
         */
        anyBranch?: boolean;
      },
      /**
       * The calling run's lease: a push from inside the run that holds the checkout (a pull
       * request its folder opens without asking). Without it, a running checkout is `busy`.
       */
      opt?: LeaseOption,
    ): Promise<{ sha: string; remoteBranch: string }> {
      checkRef(c);
      const remoteBranch = o.remoteBranch ?? c.branch;
      if (o.anyBranch && o.onto === undefined)
        throw new WorkspaceError("config", "anyBranch needs onto");
      if (o.mergeOf !== undefined && (o.onto === undefined || !SHA_RE.test(o.mergeOf)))
        throw new WorkspaceError("config", "mergeOf needs onto and a full commit sha");
      const refspec = pushRefspec(c.branch, o.baseBranch, remoteBranch, o.anyBranch === true);
      classifyRemoteUrl(o.remoteUrl, { allowLocal, allowLoopbackHttp: allowHttp(o.remoteUrl) });
      return checkoutLocks.action(lockKey(c.checkoutPath), async () => {
        const mirror = await mirrorOf(c.mirrorPath);
        return mirrorLocks.run(mirror, async () => {
          const r = await hostGit(
            mirror,
            ["rev-parse", "--verify", "-q", `refs/heads/${c.branch}^{commit}`],
            { ok: [0, 1] },
          );
          if (r.code !== 0) throw new WorkspaceError("notfound", "the branch does not exist");
          const sha = r.stdout.trim();
          if (o.expectSha && sha !== o.expectSha)
            throw new WorkspaceError("refused", "the branch moved after it was approved");
          if (o.onto !== undefined) await assertLandParents(mirror, sha, o.onto, o.mergeOf);
          if ((await appCommits(mirror, c.baseSha, sha)) === 0) {
            throw new WorkspaceError("empty", "nothing to push: commit first");
          }
          const from = o.guardBase ? await forkPoint(mirror, o.guardBase, sha) : c.baseSha;
          const changed = (
            await hostGit(mirror, [
              "diff",
              "--name-only",
              "-z",
              "--no-renames",
              "--no-ext-diff",
              from,
              sha,
            ])
          ).stdout
            .split("\0")
            .filter(Boolean);
          const ci = await ciChanged(mirror, changed, sha, o.mergeOf);
          if (ci.length)
            throw new WorkspaceError(
              "ci",
              `refusing to push CI configuration changes: ${ci.slice(0, 5).join(", ")}`,
            );
          // The refspec has no `+`. The lease only ever allows creating the ref, or (`onto`) moving
          // it from `onto` to its one child.
          const lease = o.createOnly
            ? [`--force-with-lease=refs/heads/${remoteBranch}:`]
            : o.onto
              ? [`--force-with-lease=refs/heads/${remoteBranch}:${o.onto}`]
              : [];
          const pushed = await withRemoteEnv(
            o.remoteUrl,
            o.auth,
            remoteOpts(o.remoteUrl, allowLocal),
            (extraEnv, protocols) =>
              hostGit(
                mirror,
                ["push", "--porcelain", "--no-verify", ...lease, "--", o.remoteUrl, refspec],
                {
                  protocols,
                  extraEnv,
                  timeoutMs: netTimeout,
                  safeDirs: protocols.includes("file") ? [o.remoteUrl] : [],
                  // 1: a ref was rejected; the porcelain lines say why.
                  ok: [0, 1],
                },
              ),
          );
          if (pushed.code !== 0) {
            if (/\[rejected\] \(stale info\)/.test(pushed.stdout))
              throw new WorkspaceError(
                "stale",
                o.onto
                  ? `${remoteBranch} moved: it is no longer at the expected head`
                  : `the remote already has a branch named ${remoteBranch}`,
              );
            // Not a fast-forward ("non-fast-forward", or "fetch first" when the remote's commits
            // are not even in the mirror): the same push can never go through.
            if (/\[rejected\] \((non-fast-forward|fetch first)\)/.test(pushed.stdout))
              throw new WorkspaceError(
                "diverged",
                `Not a fast-forward: ${remoteBranch} on the remote has commits this branch does not`,
                { details: { remoteBranch } },
              );
            const detail = pushFailureDetail(pushed.stdout, pushed.stderr);
            const hint = pushFailureHint(`${pushed.stdout}\n${pushed.stderr}`);
            throw new WorkspaceError(
              "git",
              `git push failed (exit ${pushed.code}): ${detail}${hint ? ` ${hint}` : ""}`,
            );
          }
          if (remoteBranch !== c.branch) {
            const file = remoteNameFile(mirror, c.branch);
            await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
            await writeFile(file, `${remoteBranch}\n`, { mode: 0o600 });
          }
          return { sha, remoteBranch };
        });
      }, opt);
    },

    /**
     * The `polvo/*` name this agent branch was pushed to before, or null when it never was (or was
     * pushed under its own name). A recorded name that no longer passes the guard is ignored.
     */
    async remoteBranchOf(c: CheckoutRef): Promise<string | null> {
      checkRef(c);
      const mirror = await mirrorOf(c.mirrorPath);
      const file = remoteNameFile(mirror, c.branch);
      const raw = await readFile(file, "utf8").catch((err: unknown) => {
        if (!isErrno(err, "ENOENT"))
          log.warn({ err, path: file }, "remote name unreadable: none used");
        return "";
      });
      const name = raw.trim();
      return POLVO_REMOTE_BRANCH_RE.test(name) && name.length <= 60 ? name : null;
    },

    /** Open the PR on GitHub, or return the compare URL when there is no token. */
    async openPr(i: OpenPrInput, o: { apiBase?: string | null } = {}): Promise<OpenPrResult> {
      return openPrRequest(i, { apiBase: o.apiBase ?? apiBase, fetch: fetchImpl, log });
    },

    /** Reads a pull request's state on GitHub (the proposals watcher). Never throws for GitHub's answer. */
    async getPr(
      i: PrRef,
      o: { apiBase?: string | null; signal?: AbortSignal } = {},
    ): Promise<GithubResult<PrState>> {
      return getPrRequest(i, {
        apiBase: o.apiBase ?? apiBase,
        fetch: fetchImpl,
        log,
        ...(o.signal ? { signal: o.signal } : {}),
      });
    },

    /**
     * The merged pull request of a branch that already holds a commit (a push refused as not a
     * fast-forward, #224), or null. Never throws for GitHub's answer.
     */
    async landedPr(
      i: LandedPrInput,
      o: { apiBase?: string | null; signal?: AbortSignal } = {},
    ): Promise<GithubResult<LandedPr | null>> {
      return landedPrRequest(i, {
        apiBase: o.apiBase ?? apiBase,
        fetch: fetchImpl,
        log,
        ...(o.signal ? { signal: o.signal } : {}),
      });
    },

    /** Changes a pull request's base, title or body on GitHub. Never throws for GitHub's answer. */
    async updatePr(
      i: UpdatePrInput,
      o: { apiBase?: string | null; signal?: AbortSignal } = {},
    ): Promise<GithubResult<PrState>> {
      return updatePrRequest(i, {
        apiBase: o.apiBase ?? apiBase,
        fetch: fetchImpl,
        log,
        ...(o.signal ? { signal: o.signal } : {}),
      });
    },

    /** The sha of `refs/heads/<branch>` on the remote, or null when it does not exist. */
    async remoteHead(o: {
      mirrorPath: string;
      remoteUrl: string;
      branch: string;
      auth?: GitAuth;
    }): Promise<string | null> {
      assertBranchName(o.branch);
      classifyRemoteUrl(o.remoteUrl, { allowLocal, allowLoopbackHttp: allowHttp(o.remoteUrl) });
      const mirror = await mirrorOf(o.mirrorPath);
      const r = await withRemoteEnv(
        o.remoteUrl,
        o.auth,
        remoteOpts(o.remoteUrl, allowLocal),
        (extraEnv, protocols) =>
          hostGit(mirror, ["ls-remote", "--heads", "--", o.remoteUrl, `refs/heads/${o.branch}`], {
            protocols,
            extraEnv,
            timeoutMs: netTimeout,
            safeDirs: protocols.includes("file") ? [o.remoteUrl] : [],
          }),
      );
      const line = r.stdout.split("\n").find((l) => l.endsWith(`\trefs/heads/${o.branch}`));
      return line ? line.split("\t")[0]!.trim() : null;
    },

    // -- the work watcher (agent-computer design 8.4) --

    /**
     * The branch name the checkout's branch tracks on `origin` (`branch.<agent/slug>.merge`), read
     * as the run user: a hint only, the agent can change it. Null when unset or not a branch name.
     */
    async upstreamOf(c: CheckoutRef): Promise<string | null> {
      checkRef(c);
      const mirror = await mirrorOf(c.mirrorPath);
      const { gitDir } = await checkoutGitDir(c);
      const r = await agentGit(c, gitDir, mirror)(["config", "--get", `branch.${c.branch}.merge`], {
        ok: [0, 1],
      });
      const raw = r.code === 0 ? r.stdout.trim() : "";
      const name = raw.startsWith("refs/heads/") ? raw.slice("refs/heads/".length) : "";
      try {
        assertBranchName(name);
        return name;
      } catch {
        // ignore: the agent set something that is not a branch name, so there is no hint
        return null;
      }
    },

    /**
     * Commits of `tip` that neither `remoteSha` nor the base has, as the mirror knows them: a
     * branch equal to its base has nothing to push, whatever old head it still tracks (#222). The
     * base is `baseSha` (where the checkout started or was last synced) and the mirror's
     * `refs/heads/<baseBranch>`; one the mirror does not know is left out. Null when the mirror
     * lacks `tip` or `remoteSha` (GitHub has commits the host never adopted).
     */
    async aheadOf(o: {
      mirrorPath: string;
      tip: string;
      remoteSha: string;
      baseSha?: string | null;
      baseBranch?: string | null;
    }): Promise<number | null> {
      if (!SHA_RE.test(o.tip) || !SHA_RE.test(o.remoteSha)) return null;
      const mirror = await mirrorOf(o.mirrorPath);
      const known = async (rev: string): Promise<string | null> => {
        const r = await hostGit(mirror, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], {
          ok: [0, 1, 128],
        });
        return r.code === 0 ? r.stdout.trim() : null;
      };
      const base = [
        o.baseSha && SHA_RE.test(o.baseSha) ? await known(o.baseSha) : null,
        o.baseBranch && isBranchName(o.baseBranch)
          ? await known(`refs/heads/${o.baseBranch}`)
          : null,
      ].filter((sha): sha is string => sha !== null);
      const r = await hostGit(
        mirror,
        ["rev-list", "--count", o.tip, "--not", o.remoteSha, ...base],
        { ok: [0, 128] },
      );
      if (r.code !== 0) return null;
      const n = Number(r.stdout.trim());
      return Number.isFinite(n) ? n : null;
    },

    /** Whether `sha` is `tip` or one of its ancestors in the mirror. False when either is unknown. */
    async inHistory(o: { mirrorPath: string; sha: string; tip: string }): Promise<boolean> {
      if (!SHA_RE.test(o.sha) || !SHA_RE.test(o.tip)) return false;
      const mirror = await mirrorOf(o.mirrorPath);
      const r = await hostGit(mirror, ["merge-base", "--is-ancestor", o.sha, o.tip], {
        ok: [0, 1, 128],
      });
      return r.code === 0;
    },
  };
}
