// Contract G8, design §6.9: publishing an agent's fix of an unvetted change. Host-side only: the
// push uses the workspace's push credential at command scope, never forced, and only after the
// gate below passes and the target branch's head is still the commit the fix was made on.
import type { ManagedWorkspaceService, SpaceRef } from "@polvo/kernel";
import { getSession, getWorkspace, updateSession } from "@polvo/db";
import { AGENT_BRANCH_RE, isWorkspaceError } from "@polvo/workspaces";
import type { GitAuth, Workspaces } from "@polvo/workspaces";

import { inSpace } from "./core/context.js";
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
  if (packageScriptsChanged.length) return { reason: "package_scripts", paths: packageScriptsChanged };
  const sensitive = files.filter((f) => isSensitivePath(f));
  if (sensitive.length) return { reason: "sensitive", paths: sensitive };
  return null;
}

const REFUSAL_TEXT: Record<string, string> = {
  no_changes: "The fix has no committed changes.",
  ci_or_hooks: "The fix changes CI, hook or package-manager configuration",
  package_scripts: "The fix changes package.json scripts",
  sensitive: "The fix changes sensitive files",
  head_moved: "The pull request moved after the fix was made.",
};

export interface PublishDeps {
  config: EngineConfig;
  spaces: Spaces;
  workspaces: Workspaces;
  credentials: CredentialStore;
  redactor: SecretRedactor;
}

/** `owner/repo` from a managed key such as GitHub's, for a remote that is not github.com. */
const repoOf = (key: string | null): { owner: string; repo: string } | undefined => {
  const m = key ? /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/.exec(key) : null;
  return m ? { owner: m[1]!, repo: m[2]! } : undefined;
};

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
    const session = await inSpace(space, (db) => getSession(db, q.sessionId));
    if (!session) throw new EngineError("not_found", "That session does not exist.");
    if (!session.branch || !AGENT_BRANCH_RE.test(session.branch))
      refuse("not_agent_branch");
    if (!session.workspaceId || !session.checkoutPath)
      throw new EngineError("no_checkout", "That session has no checkout.");
    if (!/^[0-9a-f]{40}$/.test(q.expectHeadSha))
      throw new EngineError("invalid", "expectHeadSha must be a full commit sha.");
    const workspace = await inSpace(space, (db) => getWorkspace(db, session.workspaceId!));
    if (!workspace?.remoteUrl)
      throw new EngineError("workspace_unavailable", "The workspace has no remote to push to.");
    const rt = await d.spaces.resolve(space);
    const ref = checkoutRefOf(d.spaces, rt, session);
    if (!ref) throw new EngineError("no_checkout", "That session has no checkout.");

    const changes = await d.workspaces.branchChanges(ref);
    if (changes.tip === ref.baseSha) refuse("no_changes");
    const why = fixRefusal(changes.files, changes.packageScriptsChanged, (p) =>
      d.redactor.isSensitivePath(p),
    );
    if (why) refuse(why.reason, why.paths);

    const remoteUrl = workspace.remoteUrl;
    const mirrorPath = ref.mirrorPath;
    const publish = async (auth?: GitAuth) => {
      const head = await d.workspaces.remoteHead({
        mirrorPath,
        remoteUrl,
        branch: q.base,
        ...(auth ? { auth } : {}),
      });
      if (head !== q.expectHeadSha) refuse("head_moved");
      const pushed = await d.workspaces.push(ref, {
        remoteUrl,
        baseBranch: q.base,
        ...(auth ? { auth } : {}),
      });
      const repo = repoOf(workspace.managedKey);
      const pr = await d.workspaces.openPr(
        {
          remoteUrl,
          base: q.base,
          branch: ref.branch,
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
      if (isWorkspaceError(err, "busy"))
        throw new EngineError("busy", "A run holds the checkout; publish after it ends.");
      if (isWorkspaceError(err))
        throw new EngineError("refused", d.redactor.redact(err.message), { reason: err.code });
      throw err;
    }
    await inSpace(space, (db) =>
      updateSession(db, session.id, {
        tipSha: out.pushedSha,
        ...(out.prUrl ? { prUrl: out.prUrl, changes: "pr_open" as const } : {}),
      }),
    );
    return out;
  };
}
