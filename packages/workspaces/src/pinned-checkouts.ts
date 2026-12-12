// Pinned checkouts of content nobody vetted (contract G3(b), design §6.2), and their removal.
// Split from workspaces.ts; the stripping rules are in pinned.ts.

import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { AgentGitOps } from "./agent-git.js";
import { checkPinnedInput, localSourceDirs, chunks, type WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import { pendingMergeFile } from "./merge.js";
import { AGENT_BRANCH_RE, newPath } from "./paths.js";
import { FETCH_REF_RE, MAX_STRIPPED, strippedOf } from "./pinned.js";
import { keepOwnFrom, ownFromRef } from "./pinned-own.js";
import { diffScopeOf, type DiffScope, type OpenPullHead } from "./pinned-scope.js";
import { git, uploadPackFor, util, type RunAs } from "./proc.js";
import { withRemoteEnv, type GitAuth } from "./remote.js";
import type { SnapshotOps } from "./snapshot.js";
import type { CheckoutRef } from "./types.js";

export function createPinnedOps(core: WsCore, snap: SnapshotOps, agent: AgentGitOps) {
  const {
    log,
    maxDiffBytes,
    netTimeout,
    allowLocal,
    remoteOpts,
    launcher,
    mirrorLocks,
    dataDir,
    hostGit,
    mirrorOf,
    indexFile,
    strippedFile,
    remoteNameFile,
    ensureParent,
    removeTree,
    mkdirsAs,
  } = core;
  const { mergeBaseIn, branchAt, treePaths } = snap;
  const { checkoutGitDir, agentGit } = agent;
  return {
    /**
     * A checkout of content nobody vetted, pinned to one commit (contract G3(b), design §6.2):
     * 1. `fetchRef` is fetched host-side into the mirror as `refs/polvo/pin/<name>` (credentials at
     *    command scope only); 2. its tip must equal `sha`, else `stale`; 3. `edit` creates
     *    `refs/heads/<branch>` at `sha`; 4. a shared clone is checked out as the harness user with
     *    hooks, submodules and filters off (no global config, so no LFS smudge), and for `read`
     *    symbolic links as plain files holding their targets (`core.symlinks=false`); 5. the clone's
     *    `origin` and any `credential.*` are removed; 6. agent configuration is stripped
     *    (`pinned.ts`) and, for `edit`, recorded so snapshots and commits never see it as deleted.
     * The PR's diff against `baseBranch` is written to `.polvo/pr/diff.patch` with `meta.json`: its
     * own commits only, work merged into it that another branch in the mirror holds left out
     * (`pinned-scope.ts`, which says which branches count; `meta.json`
     * lists them as `mergedIn`, and says `scope: "all"` with a `scopeNote` where they could not be).
     * `merge` (edit only, github-loop design §4.3): `baseBranch` as fetched must be at `merge.sha`
     * (else `stale`); that commit is merged into the checkout without a commit, conflicts left as
     * markers, and recorded as a pending merge (`finishMerge` makes the two-parent commit). A
     * conflict in agent configuration is refused: the agent could not see it to resolve it.
     */
    async createPinnedCheckout(o: {
      mirrorPath: string;
      checkoutPath: string;
      fetchRef: string;
      sha: string;
      mode: "read" | "edit";
      /** edit only: `agent/<slug>`. */
      branch?: string;
      /** For the diff: the branch the change targets. */
      baseBranch?: string | null;
      /** Written to `meta.json` as `baseNote`: why the diff is against another base than asked. */
      baseNote?: string;
      /**
       * The head commits of the repository's other open pull requests. Those this branch holds
       * (it was stacked on them with plain commits) are left out of the diff like merged-in
       * branches, and listed in `meta.json` as `mergedIn` (#335).
       */
      stackedOn?: readonly OpenPullHead[];
      /** edit only: merge this commit of `baseBranch` into the checkout, uncommitted. */
      merge?: { sha: string };
      runAs: RunAs | null;
      gid?: number | null;
      auth?: GitAuth;
    }): Promise<{
      checkoutPath: string;
      branch: string | null;
      baseSha: string;
      pinRef: string;
      stripped: string[];
    }> {
      const branch = checkPinnedInput(o);
      const gid = o.gid ?? null;
      const mirror = await mirrorOf(o.mirrorPath);
      await ensureParent(o.checkoutPath, gid);
      const target = await newPath(o.checkoutPath, await dataDir(), "checkout");
      const pinName = path.basename(target).replace(/[^A-Za-z0-9_-]/g, "-");
      const pinRef = `refs/polvo/pin/${pinName}`;

      const dropRefs = () =>
        mirrorLocks.run(mirror, async () => {
          const lines = [
            `delete ${pinRef}\n`,
            `delete ${ownFromRef(pinName)}\n`,
            ...(branch ? [`delete refs/heads/${branch}\n`] : []),
          ];
          for (const l of lines)
            await hostGit(mirror, ["update-ref", "--stdin"], { input: l, ok: [0, 1, 128] });
        });

      await mirrorLocks.run(mirror, async () => {
        const url = (await hostGit(mirror, ["config", "--get", "remote.origin.url"])).stdout.trim();
        const source = (
          await hostGit(mirror, ["config", "--get", "polvo.source"], { ok: [0, 1] })
        ).stdout.trim();
        const local = allowLocal || source === "path";
        await withRemoteEnv(url, o.auth, remoteOpts(url, local), (extraEnv, protocols) =>
          hostGit(
            mirror,
            [
              "fetch",
              "--quiet",
              "--no-tags",
              "--no-write-fetch-head",
              "--no-recurse-submodules",
              ...(protocols.includes("file") ? [uploadPackFor(localSourceDirs(url))] : []),
              "--",
              url,
              `+${o.fetchRef}:${pinRef}`,
            ],
            { protocols, extraEnv, timeoutMs: netTimeout, safeDirs: local ? [url] : [] },
          ),
        );
        const r = await hostGit(mirror, ["rev-parse", "--verify", "-q", `${pinRef}^{commit}`], {
          ok: [0, 1],
        });
        if (r.code !== 0 || r.stdout.trim() !== o.sha) {
          await hostGit(mirror, ["update-ref", "-d", pinRef], { ok: [0, 1, 128] });
          throw new WorkspaceError("stale", "stale");
        }
        // The base the change targets, as the remote has it now, so the diff starts where the PR
        // does. Best effort, like "update base": a base the remote lacks keeps the mirror's copy.
        if (o.baseBranch && !AGENT_BRANCH_RE.test(o.baseBranch))
          await withRemoteEnv(url, o.auth, remoteOpts(url, local), (extraEnv, protocols) =>
            hostGit(
              mirror,
              [
                "fetch",
                "--quiet",
                "--no-tags",
                "--no-write-fetch-head",
                "--no-recurse-submodules",
                ...(protocols.includes("file") ? [uploadPackFor(localSourceDirs(url))] : []),
                "--",
                url,
                `+refs/heads/${o.baseBranch}:refs/heads/${o.baseBranch}`,
              ],
              {
                protocols,
                extraEnv,
                timeoutMs: netTimeout,
                safeDirs: local ? [url] : [],
                ok: [0, 1, 128],
              },
            ),
          ).catch((err: unknown) => {
            const base = o.baseBranch;
            log.warn({ err, branch: base }, "base branch fetch failed: the mirror's copy is used");
          });
        if (o.merge && !(await branchAt(mirror, o.baseBranch!, o.merge.sha))) {
          await hostGit(mirror, ["update-ref", "-d", pinRef], { ok: [0, 1, 128] });
          throw new WorkspaceError("stale", "stale");
        }
        if (branch) {
          const created = await hostGit(mirror, ["update-ref", "--stdin"], {
            input: `create refs/heads/${branch} ${o.sha}\n`,
            ok: [0, 1, 128],
          });
          if (created.code !== 0)
            throw new WorkspaceError("conflict", `branch ${branch} already exists`);
        }
      });

      try {
        await git(
          [
            "clone",
            "--shared",
            "--no-checkout",
            "--no-recurse-submodules",
            "--quiet",
            `--template=${path.join(mirror, "polvo", "template")}`,
            uploadPackFor([mirror]),
            "--",
            mirror,
            target,
          ],
          {
            runAs: o.runAs,
            protocols: ["file"],
            safeDirs: [mirror],
            cwd: path.dirname(target),
            launcher,
            timeoutMs: 300_000,
          },
        );
        const ref: CheckoutRef = {
          mirrorPath: mirror,
          checkoutPath: target,
          branch: branch ?? "agent/pinned",
          baseSha: o.sha,
          runAs: o.runAs,
        };
        const { gitDir } = await checkoutGitDir(ref);
        const G = agentGit(ref, gitDir, mirror);
        const inTree = { workTree: target, timeoutMs: 300_000 };
        // A read checkout holds no symbolic link: each one is checked out as a small file holding
        // its target, so nothing in it leads out of the folder. Command scope beats any config,
        // and no file in the tree can set it. The diff still shows the link (mode 120000).
        await G(
          branch
            ? ["checkout", "-q", "--no-recurse-submodules", "-b", branch, o.sha]
            : ["-c", "core.symlinks=false", "checkout", "-q", "--no-recurse-submodules", "--detach", o.sha],
          inTree,
        );
        await G(["remote", "remove", "origin"], { ok: [0, 2, 128] });
        const creds = await G(
          ["config", "--local", "--name-only", "--get-regexp", "^credential\\."],
          {
            ok: [0, 1],
          },
        );
        for (const key of new Set(creds.stdout.split("\n").filter(Boolean)))
          await G(["config", "--local", "--unset-all", key], { ok: [0, 5] });

        // The base merged in, before anything is stripped: the merged tree is what the agent sees.
        const merged = o.merge ? await mergeBaseIn(ref, G, o.merge.sha, o.baseBranch!) : null;
        // Strip agent configuration. Paths come from the pinned tree (git refuses `..` and `.git`),
        // and the merged one.
        const { roots, files } = strippedOf(await treePaths(mirror, merged ? [o.sha, merged] : [o.sha]));
        if (files.length > MAX_STRIPPED)
          throw new WorkspaceError("toolarge", "too many agent configuration files to strip");
        for (const part of chunks(roots))
          await util("/bin/rm", ["-rf", "--", ...part.map((p) => path.join(target, p))], {
            runAs: o.runAs,
            launcher,
          });
        if (branch && files.length) {
          const file = strippedFile(mirror, branch);
          await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
          await writeFile(file, files.join("\0") + "\0", { mode: 0o600 });
        }

        const p = (x: string) => path.join(target, ".polvo", x);
        await mkdirsAs(
          [path.join(target, ".polvo"), p("attachments"), p("scratch"), p("pr")],
          o.runAs,
          gid,
        );
        // The change as data, written by the host into a folder no process has touched yet.
        let mergeBase: string | null = null;
        if (o.baseBranch) {
          const mb = await hostGit(mirror, ["merge-base", `refs/heads/${o.baseBranch}`, o.sha], {
            ok: [0, 1, 128],
          });
          mergeBase = mb.code === 0 ? mb.stdout.trim() : null;
        }
        // Only the PR's own commits: branches merged into it from elsewhere are left out (#257).
        let scope: Omit<DiffScope, "from"> = { scope: "own", mergedIn: [] };
        let diff = "";
        if (mergeBase) {
          const { from, ...rest } = await diffScopeOf(hostGit, log, mirror, {
            baseBranch: o.baseBranch!,
            mergeBase,
            sha: o.sha,
            stackedOn: o.stackedOn,
          });
          scope = rest;
          // Where the PR's own diff starts, for the fix commit's check (`pinned-own.ts`).
          await keepOwnFrom(hostGit, mirror, { pinName, from, wanted: o.mode === "edit" });
          const d = await hostGit(
            mirror,
            ["diff", "--no-ext-diff", "--no-textconv", "--no-color", from, o.sha],
            { timeoutMs: 300_000 },
          );
          diff = d.stdout;
        }
        if (Buffer.byteLength(diff) > maxDiffBytes)
          diff = `${Buffer.from(diff).subarray(0, maxDiffBytes).toString("utf8")}\n[diff truncated]\n`;
        const meta = {
          fetchRef: o.fetchRef,
          sha: o.sha,
          baseBranch: o.baseBranch ?? null,
          ...(o.baseNote ? { baseNote: o.baseNote } : {}),
          mergeBase,
          ...scope,
          mode: o.mode,
          hidden: roots,
        };
        // As the run user, who made `.polvo/pr` above and so could replace these files anyway:
        // another of its processes swapping a link in can only lead the write where that user
        // may write. The host never writes or chowns by path in its folder (review N1).
        const share = async (file: string, body: string) => {
          if (o.runAs)
            await util("/usr/bin/tee", ["--", file], { runAs: o.runAs, input: body, launcher });
          else await writeFile(file, body, { flag: "wx", mode: 0o644 });
        };
        await share(p("pr/diff.patch"), diff);
        await share(p("pr/meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
        return { checkoutPath: target, branch, baseSha: o.sha, pinRef, stripped: roots };
      } catch (e) {
        const leftBehind = (err: unknown) =>
          log.warn({ err, path: target }, "pinned checkout rollback left something behind");
        await removeTree(target, o.runAs).catch(leftBehind);
        await dropRefs().catch(leftBehind);
        if (branch)
          for (const f of [strippedFile(mirror, branch), pendingMergeFile(mirror, branch)])
            await rm(f, { force: true }).catch(leftBehind);
        throw e;
      }
    },

    /** Remove a pinned checkout, its pin ref and (when `branch` is given) its branch. */
    async removePinnedCheckout(o: {
      mirrorPath: string;
      checkoutPath: string;
      pinRef: string;
      branch?: string | null;
      runAs: RunAs | null;
    }): Promise<void> {
      if (!o.pinRef.startsWith("refs/polvo/pin/") || !FETCH_REF_RE.test(o.pinRef))
        throw new WorkspaceError("config", "not a pin ref");
      if (o.branch && !AGENT_BRANCH_RE.test(o.branch))
        throw new WorkspaceError("confinement", "not an agent/* branch");
      const mirror = await mirrorOf(o.mirrorPath);
      await removeTree(path.resolve(o.checkoutPath), o.runAs);
      await mirrorLocks.run(mirror, async () => {
        await hostGit(mirror, ["update-ref", "-d", o.pinRef], { ok: [0, 1, 128] });
        await hostGit(mirror, ["update-ref", "-d", ownFromRef(o.pinRef.slice("refs/polvo/pin/".length))], {
          ok: [0, 1, 128],
        });
        if (o.branch)
          await hostGit(mirror, ["update-ref", "-d", `refs/heads/${o.branch}`], {
            ok: [0, 1, 128],
          });
      });
      if (o.branch) {
        await rm(indexFile(mirror, o.branch), { force: true });
        await rm(strippedFile(mirror, o.branch), { force: true });
        await rm(pendingMergeFile(mirror, o.branch), { force: true });
        // A fix pushed under its `polvo/*` name: the branch is gone, so is the name it went out as.
        await rm(remoteNameFile(mirror, o.branch), { force: true });
      }
    },
  };
}
