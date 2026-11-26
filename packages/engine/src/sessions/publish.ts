// Publishing a branch (pr-proposals design 2.3): the push and the pull request, shared by the
// owner's plain approval cards (`actions/pull-requests.ts`) and by a proposal the owner approved
// (the proposals area's `publishing.ts`). It lives in the core so both sides can use it.
// Credentials are read for this call only, inside `withGitAuth`; nothing here returns or logs them.
import type { Logger, SpaceRef } from "@polvo/kernel";
import { POLVO_REMOTE_BRANCH_RE, isWorkspaceError } from "@polvo/workspaces";
import type { CheckoutRef, GitAuth, Release, Workspaces } from "@polvo/workspaces";

import type { CredentialStore } from "../secrets/index.js";

/** The remote names tried for one branch, in order (decision 13): the name, `-2` to `-4`, the short sha. */
export function remoteNameCandidates(base: string, tipSha: string): string[] {
  return [base, `${base}-2`, `${base}-3`, `${base}-4`, `${base}-${tipSha.slice(0, 7)}`];
}

/** `name`, then the candidates after it (a push that found `name` taken). Unknown shape: just `name`. */
export function nextRemoteNames(name: string, tipSha: string): string[] {
  const sha = tipSha.slice(0, 7);
  const base = name.replace(new RegExp(`-(?:[234]|${sha})$`), "");
  const all = remoteNameCandidates(base, tipSha);
  const at = all.indexOf(name);
  return at < 0 ? [name] : all.slice(at);
}

export interface PublishDeps {
  workspaces: Workspaces;
  credentials: CredentialStore;
  log: Logger;
}

/** One push, and the pull request after it. Everything is checked again by `workspaces.push`. */
export interface PublishBinding {
  ref: CheckoutRef;
  /** The folder's push credential, when it has one. */
  pushCredentialId: string | null;
  remoteUrl: string;
  /** The commit the owner approved. The push refuses any other tip. */
  tipSha: string;
  /** Where it lands: the `polvo/*` name, or the local name for a branch pushed under it before. */
  remoteBranch: string;
  /** The pull request's base on the remote: the folder's base branch or a lower proposal's branch. */
  base: string;
  /**
   * What the CI guard diffs from: a branch of the mirror or a commit (a lower proposal's pinned
   * tip). Absent: `base`, which the mirror must have.
   */
  guardBase?: string;
  title: string;
  body: string;
  draft?: boolean;
  /** False: push only (an update of an open pull request, or a legacy "Push branch" card). */
  openPr: boolean;
  /**
   * The lease of the run that holds the checkout and asked for this (a pull request its folder
   * opens without asking, from inside the run). Without it a running checkout is `busy`.
   */
  lease?: Release;
}

export interface Published {
  /** The name it landed on: `remoteBranch`, or the next free one when that was taken. */
  remoteBranch: string;
  prUrl: string | null;
  prNumber: number | null;
  /** GitHub's compare page, when no pull request could be opened (no token). */
  compareUrl: string | null;
}

/**
 * Pushes the approved commit and opens the pull request. A `polvo/*` name not pushed before is
 * created, never updated (review m1): someone may have made a branch of that name since it was
 * picked, even at an ancestor of ours. Taken: the next name, a few times. A name pushed before is
 * updated as usual (no force either way). Throws what the push throws.
 */
export async function publishBranch(
  d: PublishDeps,
  space: SpaceRef,
  b: PublishBinding,
): Promise<Published> {
  const { workspaces } = d;
  let remoteBranch = b.remoteBranch;
  const recordedNow = await workspaces.remoteBranchOf(b.ref).catch((err: unknown) => {
    d.log.debug({ err }, "could not read the recorded remote branch: the push only creates");
    return null;
  });
  const createOnly = POLVO_REMOTE_BRANCH_RE.test(remoteBranch) && remoteBranch !== recordedNow;
  const names = createOnly ? nextRemoteNames(remoteBranch, b.tipSha) : [remoteBranch];
  const push = async (auth?: GitAuth) => {
    for (let i = 0; ; i++) {
      try {
        await workspaces.push(
          b.ref,
          {
            remoteUrl: b.remoteUrl,
            baseBranch: b.base,
            remoteBranch: names[i]!,
            guardBase: b.guardBase ?? b.base,
            expectSha: b.tipSha,
            ...(createOnly ? { createOnly: true } : {}),
            ...(auth ? { auth } : {}),
          },
          b.lease ? { lease: b.lease } : {},
        );
        remoteBranch = names[i]!;
        return;
      } catch (err) {
        if (!(createOnly && isWorkspaceError(err, "stale") && i + 1 < names.length)) throw err;
      }
    }
  };
  const out: Published = { remoteBranch, prUrl: null, prNumber: null, compareUrl: null };
  const afterPush = async (token: string | null) => {
    out.remoteBranch = remoteBranch;
    if (!b.openPr) return;
    const pr = await workspaces.openPr({
      remoteUrl: b.remoteUrl,
      base: b.base,
      branch: remoteBranch,
      title: b.title,
      body: b.body,
      token,
      ...(b.draft ? { draft: true } : {}),
    });
    out.prUrl = pr.url;
    out.prNumber = pr.number;
    out.compareUrl = pr.compareUrl;
  };
  if (b.pushCredentialId) {
    await d.credentials.withGitAuth(space, b.pushCredentialId, async (auth) => {
      await push(auth);
      await afterPush(auth.kind === "token" ? auth.token : null);
    });
  } else {
    await push();
    await afterPush(null);
  }
  return out;
}
