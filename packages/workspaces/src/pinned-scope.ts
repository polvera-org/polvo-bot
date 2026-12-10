// What a pinned checkout's `.polvo/pr/diff.patch` is diffed from (polvo-bot#257): the pull request's
// own change, without the work of the repository's other branches merged into its branch (a commit
// merged in that no other branch holds stays in: it is the PR's to review). Host-side, in the mirror:
// `merge-tree` and `commit-tree` write objects only, never a ref.

import type { Logger } from "@polvo/kernel";

import { mergeTree } from "./merge.js";
import type { ExecResult, GitCall } from "./proc.js";

type HostGit = (gitDir: string, args: string[], c?: Omit<GitCall, "gitDir">) => Promise<ExecResult>;

/** More foreign commits than this: the diff stays against the merge base, with a note. */
export const MAX_MERGED_IN = 8;
/** At most this many foreign shas are listed in `meta.json`. */
export const MAX_MERGED_IN_LISTED = 20;

export const SCOPE_ALL_NOTE =
  "This branch has other branches merged in; the diff includes their changes, which are not part of this pull request.";

/** An open pull request of the repository, as the caller knows it: its number and head commit. */
export interface OpenPullHead {
  pr: number;
  sha: string;
}

/** An open pull request this branch is stacked on: its commits are scoped out of the diff. */
export interface StackedOn extends OpenPullHead {
  /** Its commits on the branch (the base's excluded). */
  commits: number;
}

export interface DiffScope {
  /** The tree-ish the diff starts from: `mergeBase`, or a tree with the foreign commits merged in. */
  from: string;
  /** `own`: only the pull request's commits. `all`: the merged-in branches' changes are in too. */
  scope: "own" | "all";
  /** The foreign commits merged into the branch, at most `MAX_MERGED_IN_LISTED`. */
  mergedIn: string[];
  /** Set when `scope` is `all` because of `mergedIn`. */
  scopeNote?: string;
  /** `scope` own: the open pull requests among `mergedIn` (#335). */
  stackedOn?: StackedOn[];
}

// The objects made here are loose and nameless; the identity only satisfies `commit-tree`.
const SCOPE_IDENT = {
  GIT_AUTHOR_NAME: "polvo",
  GIT_AUTHOR_EMAIL: "polvo@localhost",
  GIT_COMMITTER_NAME: "polvo",
  GIT_COMMITTER_EMAIL: "polvo@localhost",
};
const LONG = { timeoutMs: 300_000 };

const lines = (out: string) => out.split("\n").filter(Boolean);

/**
 * The branches merged into `sha` from elsewhere: on the first-parent chain `mergeBase..sha`, every
 * merge commit's other parents that
 * - are not in `baseRef` (a base merged in is an ordinary update);
 * - do not hold the PR's own work, i.e. its oldest commit on that chain (a merge-style `git pull`
 *   of the PR's own remote branch, or a branch cut from the PR's branch and merged back);
 * - are on another branch of the repository as the mirror fetched it (`refs/heads/*`), one that is
 *   not `agent/*` (polvo's own) and holds none of the PR's own work (so not the PR's head branch):
 *   only work already shared there can have been reviewed elsewhere. A commit merged in from a
 *   branch only the author has (or a fork's) stays in the diff as the PR's own change.
 * plus `stacked`: the heads of the repository's other open pull requests this branch holds (see
 * `stackedHeads`). Keeping only those no other one contains. At most `limit`, in
 * `git merge-base --independent` order.
 */
async function foreignOf(
  hostGit: HostGit,
  mirror: string,
  o: { baseRef: string; mergeBase: string; sha: string; limit: number; stacked: string[] },
): Promise<string[]> {
  const merges = await hostGit(
    mirror,
    ["rev-list", "--first-parent", "--merges", "--parents", `${o.mergeBase}..${o.sha}`],
    LONG,
  );
  const others = [...new Set(lines(merges.stdout).flatMap((l) => l.split(" ").slice(2)))];
  if (!others.length && !o.stacked.length) return [];
  const chain = lines(
    (await hostGit(mirror, ["rev-list", "--first-parent", `${o.mergeBase}..${o.sha}`], LONG))
      .stdout,
  );
  // The chain is a line: a commit holding any of its commits holds this one. A parent holding it
  // forked from the PR's own work, so it holds that work too, whatever else it brings.
  const oldestOwn = chain[chain.length - 1];
  if (!oldestOwn) return [];
  const holds = async (c: string, ancestor: string) => {
    const r = await hostGit(mirror, ["merge-base", "--is-ancestor", ancestor, c], { ok: [0, 1] });
    return r.code === 0;
  };
  const sharedOn = async (c: string) => {
    const args = ["for-each-ref", "--format=%(refname)", `--contains=${c}`];
    const r = await hostGit(mirror, [...args, `--no-contains=${oldestOwn}`, "refs/heads/"], LONG);
    return lines(r.stdout).filter((b) => b !== o.baseRef && !b.startsWith("refs/heads/agent/"));
  };
  const candidates: string[] = [...o.stacked];
  for (const c of others) {
    if (await holds(o.baseRef, c)) continue;
    if (await holds(c, oldestOwn)) continue;
    if ((await sharedOn(c)).length) candidates.push(c);
  }
  if (!candidates.length) return [];
  const tips = lines(
    (await hostGit(mirror, ["merge-base", "--independent", ...candidates], LONG)).stdout,
  );
  return tips.slice(0, o.limit);
}

/**
 * Of `heads` (the head commits of the repository's other open pull requests), those this branch was
 * stacked on with plain commits (#335): a commit of the mirror that is in `sha`'s history, is not
 * `sha` itself and is not in the base (a head the base holds is merged work, and a pull request
 * stacked the other way round holds `sha`, not the reverse).
 */
async function stackedHeads(
  hostGit: HostGit,
  mirror: string,
  o: { baseRef: string; sha: string; heads: readonly OpenPullHead[] },
): Promise<OpenPullHead[]> {
  const out: OpenPullHead[] = [];
  const ancestor = async (a: string, b: string) =>
    (await hostGit(mirror, ["merge-base", "--is-ancestor", a, b], { ok: [0, 1] })).code === 0;
  for (const h of o.heads) {
    const c = h.sha;
    if (!/^[0-9a-f]{40}$/.test(c) || c === o.sha) continue;
    const here = await hostGit(mirror, ["cat-file", "-e", `${c}^{commit}`], { ok: [0, 1, 128] });
    if (here.code !== 0) continue;
    if ((await ancestor(c, o.sha)) && !(await ancestor(c, o.baseRef))) out.push(h);
  }
  return out;
}

/**
 * Where the PR's diff starts. No foreign commit: `mergeBase`, as before. Otherwise a tree that is
 * `mergeBase` with each foreign commit merged in, so the diff to `sha` holds only the PR's own
 * commits. `stackedOn`: the head commits of the repository's other open pull requests; those the
 * branch holds are foreign commits too (#335). A conflict, more than `MAX_MERGED_IN` foreign commits or a git failure fall back to
 * `mergeBase` with scope `all`: this never fails the checkout.
 */
export async function diffScopeOf(
  hostGit: HostGit,
  log: Logger,
  mirror: string,
  o: { baseBranch: string; mergeBase: string; sha: string; stackedOn?: readonly OpenPullHead[] | undefined },
): Promise<DiffScope> {
  let stackedOn: StackedOn[] = [];
  const own = (from: string, mergedIn: string[]): DiffScope => ({
    from,
    scope: "own",
    mergedIn,
    ...(stackedOn.length ? { stackedOn } : {}),
  });
  const all = (mergedIn: string[]): DiffScope => ({
    from: o.mergeBase,
    scope: "all",
    mergedIn,
    ...(mergedIn.length ? { scopeNote: SCOPE_ALL_NOTE } : {}),
  });
  let foreign: string[] = [];
  try {
    const baseRef = `refs/heads/${o.baseBranch}`;
    const stacked = await stackedHeads(hostGit, mirror, {
      baseRef,
      sha: o.sha,
      heads: o.stackedOn ?? [],
    });
    foreign = await foreignOf(hostGit, mirror, {
      baseRef,
      mergeBase: o.mergeBase,
      sha: o.sha,
      limit: MAX_MERGED_IN_LISTED + 1,
      stacked: stacked.map((h) => h.sha),
    });
    const listed = foreign.slice(0, MAX_MERGED_IN_LISTED);
    if (!foreign.length) return own(o.mergeBase, []);
    // Those of the listed commits that are open pull requests' heads: what the reviewer is told.
    for (const h of stacked.filter((x) => listed.includes(x.sha))) {
      const n = await hostGit(mirror, ["rev-list", "--count", h.sha, "--not", baseRef]);
      stackedOn.push({ ...h, commits: Number(n.stdout.trim()) || 0 });
    }
    if (foreign.length > MAX_MERGED_IN) return all(listed);
    let into = o.mergeBase;
    for (const [i, c] of foreign.entries()) {
      const m = await mergeTree(hostGit, mirror, into, c);
      if (!m.clean) return all(listed);
      if (i === foreign.length - 1) return own(m.tree, listed);
      into = (
        await hostGit(mirror, ["commit-tree", m.tree, "-p", into, "-p", c, "-F", "-"], {
          input: "merged in (diff base)\n",
          extraEnv: SCOPE_IDENT,
        })
      ).stdout.trim();
    }
    return own(o.mergeBase, []);
  } catch (err) {
    log.warn(
      { err },
      "the pull request's own diff could not be told apart: the whole change is written",
    );
    stackedOn = [];
    return all(foreign.slice(0, MAX_MERGED_IN_LISTED));
  }
}
