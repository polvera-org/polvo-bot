// What a pinned checkout's `.polvo/pr/diff.patch` is diffed from (polvo-bot#257): the pull request's
// own change, without the work of other branches merged into its branch. Host-side, in the mirror:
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

export interface DiffScope {
  /** The tree-ish the diff starts from: `mergeBase`, or a tree with the foreign commits merged in. */
  from: string;
  /** `own`: only the pull request's commits. `all`: the merged-in branches' changes are in too. */
  scope: "own" | "all";
  /** The foreign commits merged into the branch, at most `MAX_MERGED_IN_LISTED`. */
  mergedIn: string[];
  /** Set when `scope` is `all` because of `mergedIn`. */
  scopeNote?: string;
}

// The objects made here are loose and nameless; the identity only satisfies `commit-tree`.
const SCOPE_IDENT = {
  GIT_AUTHOR_NAME: "polvo",
  GIT_AUTHOR_EMAIL: "polvo@localhost",
  GIT_COMMITTER_NAME: "polvo",
  GIT_COMMITTER_EMAIL: "polvo@localhost",
};
const LONG = { timeoutMs: 300_000 };

/**
 * The branches merged into `sha` from elsewhere: on the first-parent chain `mergeBase..sha`, every
 * merge commit's other parents that are not in `baseRef` (a base merged in is an ordinary update),
 * keeping only those no other one contains. At most `limit`, in `git merge-base --independent` order.
 */
async function foreignOf(
  hostGit: HostGit,
  mirror: string,
  o: { baseRef: string; mergeBase: string; sha: string; limit: number },
): Promise<string[]> {
  const merges = await hostGit(
    mirror,
    ["rev-list", "--first-parent", "--merges", "--parents", `${o.mergeBase}..${o.sha}`],
    LONG,
  );
  const others = [
    ...new Set(
      merges.stdout
        .split("\n")
        .filter(Boolean)
        .flatMap((l) => l.split(" ").slice(2)),
    ),
  ];
  if (!others.length) return [];
  // An ancestor of a base commit is in the base too, so reducing first loses no foreign tip.
  const tips = (await hostGit(mirror, ["merge-base", "--independent", ...others], LONG)).stdout
    .split("\n")
    .filter(Boolean);
  const foreign: string[] = [];
  for (const c of tips) {
    const inBase = await hostGit(mirror, ["merge-base", "--is-ancestor", c, o.baseRef], {
      ok: [0, 1],
    });
    if (inBase.code === 1) foreign.push(c);
    if (foreign.length >= o.limit) break;
  }
  return foreign;
}

/**
 * Where the PR's diff starts. No foreign commit: `mergeBase`, as before. Otherwise a tree that is
 * `mergeBase` with each foreign commit merged in, so the diff to `sha` holds only the PR's own
 * commits. A conflict, more than `MAX_MERGED_IN` foreign commits or a git failure fall back to
 * `mergeBase` with scope `all`: this never fails the checkout.
 */
export async function diffScopeOf(
  hostGit: HostGit,
  log: Logger,
  mirror: string,
  o: { baseBranch: string; mergeBase: string; sha: string },
): Promise<DiffScope> {
  const own = (from: string, mergedIn: string[]): DiffScope => ({ from, scope: "own", mergedIn });
  const all = (mergedIn: string[]): DiffScope => ({
    from: o.mergeBase,
    scope: "all",
    mergedIn,
    ...(mergedIn.length ? { scopeNote: SCOPE_ALL_NOTE } : {}),
  });
  let foreign: string[] = [];
  try {
    foreign = await foreignOf(hostGit, mirror, {
      baseRef: `refs/heads/${o.baseBranch}`,
      mergeBase: o.mergeBase,
      sha: o.sha,
      limit: MAX_MERGED_IN_LISTED + 1,
    });
    const listed = foreign.slice(0, MAX_MERGED_IN_LISTED);
    if (!foreign.length) return own(o.mergeBase, []);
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
    return all(foreign.slice(0, MAX_MERGED_IN_LISTED));
  }
}
