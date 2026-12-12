// The pull request a child was started for (#530): which branch of it the child may push to.
// Read from GitHub each time a child's run starts, so a pull request closed since is seen. The
// check itself is `prPushTarget` (workspaces); the pre-push hook of the run enforces it with the
// variables `prPushEnv` builds (deploy/agent/hooks/pre-push). Guidance, not a boundary.
import { getChildByThread } from "@polvo/db";
import type { Workspace } from "@polvo/db";
import type { RunComputer, SpaceRef } from "@polvo/kernel";
import { parseGithubRemote, prPushTarget } from "@polvo/workspaces";
import type { PrPushTarget, Workspaces } from "@polvo/workspaces";

import type { CredentialStore } from "../secrets/index.js";

/** A spawn holds its lead's lock while it reads the pull request: shorter than getPr's own 20 s. */
export const PR_READ_TIMEOUT_MS = 10_000;

export interface PrBranchDeps {
  workspaces: Pick<Workspaces, "getPr">;
  credentials: Pick<CredentialStore, "withGitAuth">;
}

/** The answer: the rule's verdict, and the pull request's head branch name when GitHub gave one. */
export interface PrBranch {
  target: PrPushTarget;
  headRef: string | null;
}

const refused = (
  rule: Extract<PrPushTarget, { ok: false }>["rule"],
  message: string,
): PrBranch => ({ target: { ok: false, rule, message }, headRef: null });

/** Reads pull request #`pr` of the folder's repository and applies the rule. Never throws. */
export async function readPrBranch(
  d: PrBranchDeps,
  space: SpaceRef,
  folder: Pick<Workspace, "remoteUrl" | "pushCredentialId">,
  pr: number,
): Promise<PrBranch> {
  const gh = folder.remoteUrl ? parseGithubRemote(folder.remoteUrl) : null;
  if (!gh || !folder.pushCredentialId)
    return refused(
      "unreadable",
      `pull request #${pr} cannot be read: this folder has no GitHub remote with a credential, so its branch is not open to you.`,
    );
  try {
    const res = await d.credentials.withGitAuth(space, folder.pushCredentialId, async (auth) => {
      if (auth.kind !== "token") return null;
      return d.workspaces.getPr(
        { remoteUrl: folder.remoteUrl!, number: pr, token: auth.token },
        { signal: AbortSignal.timeout(PR_READ_TIMEOUT_MS) },
      );
    });
    if (!res || !res.ok)
      return refused(
        "unreadable",
        `pull request #${pr} could not be read${res && !res.ok ? ` (${res.reason})` : ""}, so its branch is not open to you.`,
      );
    return {
      target: prPushTarget(res.value, `${gh.owner}/${gh.repo}`),
      headRef: res.value.headRef,
    };
  } catch {
    // ignore: a failed credential or network read is the same refusal; its text may name a secret
    return refused("unreadable", `pull request #${pr} could not be read, so its branch is not open to you.`);
  }
}

/**
 * The variables the pre-push hook reads for a child started for pull request `pr` (#530):
 * `POLVO_PR_NUMBER`; `POLVO_PR_BRANCH`, the head branch (set only when it is a plain polvo/* name);
 * `POLVO_PR_REFUSED`, the rule's sentence when the branch is not open to the child;
 * `POLVO_OWN_BRANCHES`, the child's own branch names, the only others it may push to.
 */
export function prPushEnv(
  pr: number,
  read: PrBranch,
  own: readonly string[],
): Record<string, string> {
  const env: Record<string, string> = {
    POLVO_PR_NUMBER: String(pr),
    POLVO_OWN_BRANCHES: own.join(" "),
  };
  const name = read.target.ok ? read.target.branch : read.headRef;
  if (name && /^polvo\/[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) env.POLVO_PR_BRANCH = name;
  if (!read.target.ok) env.POLVO_PR_REFUSED = read.target.message.replace(/\s+/g, " ").slice(0, 400);
  return env;
}

/**
 * The hook's variables for a run in the chat `threadId`, when that chat is a child started for a
 * pull request (#530); none for any other chat. A pull
 * request that cannot be read closes its branch to the child, never opens it.
 */
export async function childPrEnv(
  d: PrBranchDeps,
  space: SpaceRef,
  o: {
    threadId: string | null;
    folder: Pick<Workspace, "remoteUrl" | "pushCredentialId"> | null;
    /** The names the child may push its own work to (its agent branch and the remote name it gets). */
    own: readonly string[];
  },
): Promise<Record<string, string>> {
  const child = o.threadId ? await getChildByThread(space, o.threadId) : null;
  if (!child || child.prNumber === null) return {};
  const read = o.folder
    ? await readPrBranch(d, space, o.folder, child.prNumber)
    : refused("unreadable", `pull request #${child.prNumber} cannot be read: this chat has no folder.`);
  return prPushEnv(child.prNumber, read, o.own);
}

/** The child limit stored on the broker grant. Null when this chat is not a pull-request child. */
export interface ChildPushGrant {
  prNumber: number;
  prBranch: string | null;
  ownBranches: readonly string[];
  refused: string | null;
}

const POLVO_BRANCH = /^polvo\/[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * The same read as `childPrEnv`, as a grant the broker keeps. The run cannot widen it by
 * unsetting `POLVO_PR_*`. Null when the chat is not a child started for a pull request.
 */
export async function childPushGrant(
  d: PrBranchDeps,
  space: SpaceRef,
  o: Parameters<typeof childPrEnv>[2],
): Promise<ChildPushGrant | null> {
  const child = o.threadId ? await getChildByThread(space, o.threadId) : null;
  if (!child || child.prNumber === null) return null;
  const read = o.folder
    ? await readPrBranch(d, space, o.folder, child.prNumber)
    : refused("unreadable", `pull request #${child.prNumber} cannot be read: this chat has no folder.`);
  const name = read.target.ok ? read.target.branch : read.headRef;
  const prBranch = name && POLVO_BRANCH.test(name) ? name : null;
  return {
    prNumber: child.prNumber,
    prBranch: read.target.ok ? prBranch : null,
    ownBranches: [...o.own],
    refused: read.target.ok ? null : read.target.message,
  };
}

/**
 * What `buildRequest` adds to a run's env for the pull request its chat's child was started for:
 * only on the computer's box grant (the only runs with git and the hook), else nothing.
 */
export async function runPrEnv(
  computer: Partial<RunComputer> | null | undefined,
  d: PrBranchDeps,
  space: SpaceRef,
  o: Parameters<typeof childPrEnv>[2],
): Promise<Record<string, string>> {
  return computer?.box ? childPrEnv(d, space, o) : {};
}
