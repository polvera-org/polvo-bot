// Contract G8, design §6.9: publishing an agent's fix of an unvetted change. Host-side only: the
// push uses the workspace's push credential at command scope, never forced, and only after the
// gate below passes and the target branch's head is still the commit the fix was made on. `land`
// (github-autofix design §2.2) pushes the one fix commit onto that branch instead of opening a PR:
// only an agent/* or polvo/* branch, never the default one, leased on the head it was made on. A
// stacked fix's local `agent/<slug>` branch goes out as `polvo/<slug>`, the prefix of every branch
// polvo pushes (`fixRemoteBranch`), created, never updated, unless Polvo pushed it there before.
// Agent configuration a harness would load as its own is refused in every mode; a dependency or
// lockfile change is refused when landing (review M3), so it goes out as a PR a person merges.
// A base sync (github-loop design §4.4) lands a merge commit instead: its parents must be exactly
// the head and the base commit, that commit must be on the base branch, and every guarded path it
// changes against the head must be as the base has it, so nothing guarded is the agent's.
import path from "node:path";

import type { Logger, ManagedWorkspaceService, SpaceRef } from "@polvo/kernel";
import { getSession, getWorkspace, updateSession } from "@polvo/db";
import {
  AGENT_BRANCH_RE,
  POLVO_REMOTE_BRANCH_RE,
  assertRemoteBranch,
  dependencyFilePaths,
  isStrippedConfigPath,
  isWorkspaceError,
} from "@polvo/workspaces";
import type { GitAuth, Workspaces } from "@polvo/workspaces";

import type { EngineConfig, Spaces } from "./core/context.js";
import { EngineError } from "./core/errors.js";
import type { SecretRedactor } from "./redact/index.js";
import type { CredentialStore } from "./secrets/index.js";
import { checkoutRefOf } from "./sessions/workdir.js";

/** Paths a fix may never change: CI, git hooks and package-manager config run code elsewhere. */
const REFUSED_PATHS: RegExp[] = [
  /^\.github\//,
  /^\.gitlab-ci\.yml$/,
  /^\.circleci\//,
  /(^|\/)\.husky\//,
  /(^|\/)\.npmrc$/,
  /(^|\/)\.yarnrc[^/]*$/,
];

/** Why a fix's changed files cannot be published, or null. */
export function fixRefusal(
  files: string[],
  packageScriptsChanged: string[],
  isSensitivePath: (p: string) => boolean,
): { reason: string; paths: string[] } | null {
  if (files.length === 0) return { reason: "no_changes", paths: [] };
  const ci = files.filter((f) => REFUSED_PATHS.some((re) => re.test(f)));
  if (ci.length) return { reason: "ci_or_hooks", paths: ci };
  if (packageScriptsChanged.length)
    return { reason: "package_scripts", paths: packageScriptsChanged };
  const sensitive = files.filter((f) => isSensitivePath(f));
  if (sensitive.length) return { reason: "sensitive", paths: sensitive };
  // A harness in a trusted checkout would read these as its own instructions or settings (M3).
  const agentConfig = files.filter((f) => isStrippedConfigPath(f));
  if (agentConfig.length) return { reason: "agent_config", paths: agentConfig };
  return null;
}

/**
 * Why a base sync's merge commit may not land, or null (github-loop design §4.4). `files` and the
 * package lists are what it changes against the head; `differFromBase` the paths where it is not
 * as the base has it. A path that is CI, hooks, package-manager config, sensitive, agent
 * configuration, a dependency manifest or a lockfile, or a `package.json` whose scripts or
 * dependencies changed, must have come from the base untouched.
 */
export function mergeRefusal(
  changes: { files: string[]; packageScriptsChanged: string[]; packageDepsChanged: string[] },
  differFromBase: string[],
  isSensitivePath: (p: string) => boolean,
): { reason: string; paths: string[] } | null {
  const differ = new Set(differFromBase);
  const guarded = new Set([
    ...changes.files.filter(
      (f) =>
        REFUSED_PATHS.some((re) => re.test(f)) || isSensitivePath(f) || isStrippedConfigPath(f),
    ),
    ...dependencyFilePaths(changes.files),
    ...changes.packageScriptsChanged,
    ...changes.packageDepsChanged,
  ]);
  const touched = [...guarded].filter((p) => differ.has(p)).sort();
  return touched.length ? { reason: "merge_touches_guarded", paths: touched } : null;
}

/**
 * Why a fix may not land on the branch itself, or null (review M3): a change to what an install
 * fetches (dependency fields of a `package.json`, a lockfile or another manifest). Landing skips
 * the owner's merge, and the sandbox's `--ignore-scripts` install keeps such a change's checks
 * green; as a PR a person merges it may go out.
 */
export function landRefusal(
  files: string[],
  packageDepsChanged: string[],
): { reason: string; paths: string[] } | null {
  const deps = [...new Set([...packageDepsChanged, ...dependencyFilePaths(files)])];
  return deps.length ? { reason: "dependencies", paths: deps } : null;
}

const REFUSAL_TEXT: Record<string, string> = {
  no_changes: "The fix has no committed changes.",
  ci_or_hooks: "The fix changes CI, hook or package-manager configuration",
  package_scripts: "The fix changes package.json scripts",
  sensitive: "The fix changes sensitive files",
  agent_config:
    "The fix adds or changes agent instructions or settings (such as CLAUDE.md, AGENTS.md, .mcp.json, .claude/ or .cursor/), which an agent would follow as its own",
  dependencies:
    "The fix changes dependencies or a lockfile, which goes out only as a pull request a person merges",
  head_moved: "The pull request moved after the fix was made.",
  not_own_branch: "A fix lands only on an agent/* or polvo/* branch, never the default branch.",
  not_one_commit: "A fix lands only as one commit on the head it was made on.",
  not_a_merge: "A base sync lands only as the merge of the pull request's head and its base",
  base_moved: "The base branch no longer has the commit that was merged in",
  merge_touches_guarded:
    "The merge changes CI, hooks, dependencies, sensitive files or agent configuration other than as the base has them",
  branch_taken:
    "The remote already has a branch of the fix's name that Polvo did not push; nothing was pushed or adopted",
};

export interface PublishDeps {
  config: EngineConfig;
  spaces: Spaces;
  workspaces: Workspaces;
  credentials: CredentialStore;
  redactor: SecretRedactor;
  log: Logger;
}

/** `owner/repo` from a managed key such as GitHub's, for a remote that is not github.com. */
const repoOf = (key: string | null): { owner: string; repo: string } | undefined => {
  const m = key ? /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/.exec(key) : null;
  return m ? { owner: m[1]!, repo: m[2]! } : undefined;
};

/**
 * The name a stacked fix's local `agent/<slug>` branch gets on the remote: `polvo/<slug>`, as a
 * chat's own pull request uses (decision 13). A slug too long for a remote name keeps the local
 * name.
 */
export function fixRemoteBranch(local: string): string {
  const name = `polvo/${local.slice("agent/".length)}`;
  return AGENT_BRANCH_RE.test(local) && POLVO_REMOTE_BRANCH_RE.test(name) && name.length <= 60
    ? name
    : local;
}

/** The pin ref `createPinnedCheckout` made for a checkout folder (named after the folder). */
export const pinRefOf = (checkoutPath: string) =>
  `refs/polvo/pin/${path.basename(checkoutPath).replace(/[^A-Za-z0-9_-]/g, "-")}`;

/**
 * The host's side of an untrusted edit run (design §6.9): commit what the agent left in its
 * pinned checkout, read that commit's patch for the plugin's guard, and throw the checkout away. Only for a session in a workspace the calling
 * plugin manages, on an agent/* branch.
 */
export function createFixCheckout(
  d: PublishDeps,
): Pick<ManagedWorkspaceService, "commitFix" | "discardFix" | "fixPatch"> {
  async function load(space: SpaceRef, q: { pluginId: string; sessionId: string }) {
    const session = await getSession(space, q.sessionId);
    if (!session) throw new EngineError("not_found", "That session does not exist.");
    const workspace = session.workspaceId ? await getWorkspace(space, session.workspaceId) : null;
    if (!workspace || workspace.managedByPlugin !== q.pluginId)
      throw new EngineError("refused", "That session is not in a workspace this plugin manages.", {
        reason: "not_managed",
      });
    if (!session.branch || !AGENT_BRANCH_RE.test(session.branch))
      throw new EngineError("refused", "That session is not on an agent/* branch.", {
        reason: "not_agent_branch",
      });
    const rt = await d.spaces.resolve(space);
    return { session, rt, ref: checkoutRefOf(d.spaces, rt, session) };
  }
  /** A workspace refusal as the engine's, its message redacted; anything else as it is. */
  const refusedBy = (err: unknown): never => {
    if (isWorkspaceError(err))
      throw new EngineError(
        "refused",
        d.redactor.redact(err.message),
        { reason: err.code },
        { cause: err },
      );
    throw err;
  };

  return {
    async commitFix(space, q) {
      const { session, rt, ref } = await load(space, q);
      if (!ref) throw new EngineError("no_checkout", "That session has no checkout.");
      if (d.workspaces.isRunning(ref.checkoutPath))
        throw new EngineError("busy", "A run holds the checkout; commit after it ends.");
      try {
        await d.workspaces.foldAgentCommits(ref);
        // A base sync's checkout (`PinnedCheckout.merge`): the two-parent merge commit, refused
        // while a conflict marker is left.
        const pending = await d.workspaces.pendingMerge(ref);
        if (pending) {
          const merged = await d.workspaces.finishMerge(ref, {
            message: q.message,
            author: q.author ?? { name: rt.owner.name, email: rt.owner.email },
          });
          await updateSession(space, session.id, { tipSha: merged.sha, changes: "committed" });
          return {
            sha: merged.sha,
            files: (await d.workspaces.branchChanges(ref)).files.length,
            outside: [],
          };
        }
        const out = await d.workspaces.commit(ref, {
          message: q.message,
          nameOutside: true,
          author: q.author ?? { name: rt.owner.name, email: rt.owner.email },
        });
        if (out.sha) {
          const sha = out.sha;
          await updateSession(space, session.id, { tipSha: sha, changes: "committed" });
          return { sha, files: out.stat.files.length, outside: out.outside };
        }
        // Nothing new, but an earlier call (before a restart) may have committed already.
        const branch = await d.workspaces.branchChanges(ref);
        return branch.tip === ref.baseSha
          ? { sha: null, files: 0, outside: [] }
          : {
              sha: branch.tip,
              files: branch.files.length,
              outside: await d.workspaces.branchOutside(ref),
            };
      } catch (err) {
        return refusedBy(err);
      }
    },

    async fixPatch(space, q) {
      const { ref } = await load(space, q);
      if (!ref) throw new EngineError("no_checkout", "That session has no checkout.");
      try {
        return await d.workspaces.branchPatch(ref);
      } catch (err) {
        return refusedBy(err);
      }
    },

    async discardFix(space, q) {
      const { session, rt } = await load(space, q);
      if (!session.workspaceId || !session.checkoutPath) return;
      if (d.workspaces.isRunning(session.checkoutPath))
        throw new EngineError("busy", "A run holds the checkout; discard it after it ends.");
      await d.workspaces.removePinnedCheckout({
        mirrorPath: d.spaces.paths(rt).mirror(session.workspaceId),
        checkoutPath: session.checkoutPath,
        pinRef: pinRefOf(session.checkoutPath),
        branch: session.branch,
        runAs: rt.runAs,
      });
      await updateSession(space, session.id, {
        checkoutPath: null,
        ...(session.changes === "pr_open" ? {} : { changes: "discarded" as const }),
      });
      d.redactor.forgetDotenv(session.checkoutPath);
    },
  };
}

export function createPublishFix(d: PublishDeps): ManagedWorkspaceService["publishFix"] {
  return async (space: SpaceRef, q) => {
    const refuse = (reason: string, paths: string[] = []): never => {
      const text = REFUSAL_TEXT[reason] ?? "The fix cannot be published.";
      throw new EngineError(
        "refused",
        paths.length ? `${text}: ${paths.slice(0, 5).join(", ")}.` : text,
        { reason, paths: paths.slice(0, 20) },
      );
    };
    const session = await getSession(space, q.sessionId);
    if (!session) throw new EngineError("not_found", "That session does not exist.");
    if (!session.branch || !AGENT_BRANCH_RE.test(session.branch)) refuse("not_agent_branch");
    if (!session.workspaceId || !session.checkoutPath)
      throw new EngineError("no_checkout", "That session has no checkout.");
    if (!/^[0-9a-f]{40}$/.test(q.expectHeadSha))
      throw new EngineError("invalid", "expectHeadSha must be a full commit sha.");
    const land = q.mode === "land";
    const merge = q.merge ?? null;
    if (merge && (!land || !/^[0-9a-f]{40}$/.test(merge.baseSha)))
      throw new EngineError("invalid", "A base sync lands only, on a full base commit sha.");
    if (land) {
      if (!q.defaultBranch)
        throw new EngineError("invalid", "Landing a fix needs the repository's default branch.");
      try {
        assertRemoteBranch(q.base, q.defaultBranch, q.anyBranch === true);
      } catch {
        // ignore: the owner's refusal below says the same, in the words the tool's caller reads
        refuse("not_own_branch", [q.base]);
      }
    }
    const workspace = await getWorkspace(space, session.workspaceId);
    if (!workspace?.remoteUrl)
      throw new EngineError("workspace_unavailable", "The workspace has no remote to push to.");
    const rt = await d.spaces.resolve(space);
    const ref = checkoutRefOf(d.spaces, rt, session);
    if (!ref) throw new EngineError("no_checkout", "That session has no checkout.");

    const changes = await d.workspaces.branchChanges(ref);
    if (changes.tip === ref.baseSha) refuse("no_changes");
    // A merge carries the base's changes: its own gate runs before the push, below.
    const why = merge
      ? null
      : fixRefusal(changes.files, changes.packageScriptsChanged, (p) =>
          d.redactor.isSensitivePath(p),
        );
    if (why) refuse(why.reason, why.paths);
    const landWhy = land && !merge ? landRefusal(changes.files, changes.packageDepsChanged) : null;
    if (landWhy) refuse(landWhy.reason, landWhy.paths);

    const remoteUrl = workspace.remoteUrl;
    const mirrorPath = ref.mirrorPath;
    // As the chat's own pull request does (review m1): a `polvo/*` name this branch was not pushed
    // to before is created, never updated. The name is public (`polvo/fix-<pr>-<sha12>`): someone could make it
    // at the head first, and a fast-forward of theirs would adopt their pull request as Polvo's.
    const fixBranch = fixRemoteBranch(ref.branch);
    // Unreadable reads as not recorded, so the push only creates (it never overwrites).
    const recorded = land
      ? null
      : await d.workspaces.remoteBranchOf(ref).catch((err: unknown) => {
          d.log.warn(
            { err, sessionId: q.sessionId },
            "fix publish: the branch's recorded remote name is unreadable; the push only creates",
          );
          return null;
        });
    const createOnly = !land && POLVO_REMOTE_BRANCH_RE.test(fixBranch) && fixBranch !== recorded;
    const publish = async (auth?: GitAuth) => {
      const head = await d.workspaces.remoteHead({
        mirrorPath,
        remoteUrl,
        branch: q.base,
        ...(auth ? { auth } : {}),
      });
      if (head !== q.expectHeadSha) refuse("head_moved");
      if (merge) {
        const remoteBase = await d.workspaces.remoteHead({
          mirrorPath,
          remoteUrl,
          branch: merge.baseRef,
          ...(auth ? { auth } : {}),
        });
        const facts = await d.workspaces.mergeFacts(ref, { base: merge.baseSha, remoteBase });
        if (
          facts.parents.length !== 2 ||
          facts.parents[0] !== q.expectHeadSha ||
          facts.parents[1] !== merge.baseSha
        )
          refuse("not_a_merge");
        if (!facts.baseContained) refuse("base_moved");
        const touched = mergeRefusal(changes, facts.differFromBase, (p) =>
          d.redactor.isSensitivePath(p),
        );
        if (touched) refuse(touched.reason, touched.paths);
      }
      if (land) {
        // One commit on the head, leased on it: a fast-forward of `base` or nothing.
        const pushed = await d.workspaces.push(ref, {
          remoteUrl,
          baseBranch: q.defaultBranch!,
          remoteBranch: q.base,
          onto: q.expectHeadSha,
          ...(merge ? { mergeOf: merge.baseSha } : {}),
          ...(q.anyBranch ? { anyBranch: true } : {}),
          ...(auth ? { auth } : {}),
        });
        return { pushedSha: pushed.sha, prUrl: null, prNumber: null };
      }
      const pushed = await d.workspaces.push(ref, {
        remoteUrl,
        baseBranch: q.base,
        remoteBranch: fixBranch,
        ...(createOnly ? { createOnly: true } : {}),
        ...(auth ? { auth } : {}),
      });
      const repo = repoOf(workspace.managedKey);
      const pr = await d.workspaces.openPr(
        {
          remoteUrl,
          base: q.base,
          branch: pushed.remoteBranch,
          title: q.title,
          body: q.body,
          token: auth?.kind === "token" ? auth.token : null,
          ...(q.draft ? { draft: true } : {}),
          ...(repo ? { repo } : {}),
        },
        { apiBase: d.config.githubApiBase ?? null },
      );
      return { pushedSha: pushed.sha, prUrl: pr.url, prNumber: pr.number };
    };
    let out: { pushedSha: string; prUrl: string | null; prNumber: number | null };
    try {
      out = workspace.pushCredentialId
        ? await d.credentials.withGitAuth(space, workspace.pushCredentialId, publish)
        : await publish();
    } catch (err) {
      if (isWorkspaceError(err, "ci")) refuse("ci_or_hooks");
      if (land && isWorkspaceError(err, "stale")) refuse("head_moved");
      if (land && isWorkspaceError(err, "refused"))
        refuse(merge ? "not_a_merge" : "not_one_commit");
      if (createOnly && isWorkspaceError(err, "stale")) refuse("branch_taken", [fixBranch]);
      if (isWorkspaceError(err, "busy"))
        throw new EngineError(
          "busy",
          "A run holds the checkout; publish after it ends.",
          undefined,
          { cause: err },
        );
      if (isWorkspaceError(err))
        throw new EngineError(
          "refused",
          d.redactor.redact(err.message),
          { reason: err.code },
          { cause: err },
        );
      throw err;
    }
    await updateSession(space, session.id, {
      tipSha: out.pushedSha,
      ...(out.prUrl ? { prUrl: out.prUrl, changes: "pr_open" as const } : {}),
    });
    return out;
  };
}
