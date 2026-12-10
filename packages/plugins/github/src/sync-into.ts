// A base sync on a head the loop may not push to (#414; `HeadHold` in `deliver.ts`: the default, a
// protected or a version branch, such as the head of a release pull request). Nothing is merged on
// the head. Behind with no conflict: a merge pull request INTO the head, the shape of #226's fix
// pull request: a branch of polvo's own (`githubSyncBranch`) at the base commit the sync was
// given, a pull request from it into the head, and one comment on the pull request linking it.
// One per pull request: an open one is moved forward to the base (never forced) instead of a
// second, and left as it is when that is no fast-forward. In conflict: no pull request, one
// comment naming the two branches, once per head. No `needs-human` stop either way; the loop never
// merges what it opens. `sync.ts` writes the ledger rows.
import { githubSyncBranch } from "@polvo/shared";

import { isGithubError, type GhPull } from "./api.js";
import { HOLD_WORDS, type HeadHold } from "./deliver.js";
import { code } from "./markdown.js";
import { unreadableAs } from "./reads.js";
import { withApi, type Scope } from "./scope.js";

/** What became of the merge pull request: opened now, moved up to the base, at it already, or left. */
export type MergePr = { kind: "opened" | "moved" | "current" | "left"; number: number; url: string };

type Into = { repo: string; prNumber: number; baseSha: string; pull: GhPull; hold: HeadHold };

const short = (sha: string) => sha.slice(0, 12);

/** The merge pull request's title and body: GitHub text, no product name. */
export const mergePrTitle = (o: Pick<Into, "pull">) => `Merge ${o.pull.base.ref} into ${o.pull.head.ref}`;

export function mergePrBody(o: Into): string {
  const [base, head] = [code(o.pull.base.ref), code(o.pull.head.ref)];
  return [
    `Merges ${base} into ${head}, the branch of #${o.prNumber}, which is ${HOLD_WORDS[o.hold]}: [auto-fix] does not push to it. This branch is ${base} as of ${code(short(o.baseSha))}; [auto-fix] moves it forward when ${base} moves on.`,
    "",
    `Merge it with a merge commit, so the commits of ${base} keep their history in ${head}. Merging it brings #${o.prNumber} up to date with its base. [auto-fix] never merges it.`,
  ].join("\n");
}

/**
 * The merge pull request for this pull request's head and base: the open one from
 * `githubSyncBranch` into the head, moved up to `baseSha`, or a new one. Throws GitHub's error.
 */
export async function mergeInto(s: Scope, o: Into): Promise<MergePr> {
  const branch = githubSyncBranch(o.prNumber);
  const into = o.pull.head.ref;
  const open = (await withApi(s, (api) => api.pullsByHead(o.repo, branch))).find(
    (p) => p.state === "open" && p.base.ref === into && p.head.repo?.full_name === o.repo,
  );
  if (open) {
    const at = { number: open.number, url: open.html_url };
    if (open.head.sha.toLowerCase() === o.baseSha) return { kind: "current", ...at };
    try {
      await withApi(s, (api) => api.moveBranch(o.repo, branch, o.baseSha));
      return { kind: "moved", ...at };
    } catch (err) {
      // No fast-forward: a person moved it, or the base was rewritten. Never forced.
      if (isGithubError(err) && err.kind === "invalid") return { kind: "left", ...at };
      throw err;
    }
  }
  try {
    await withApi(s, (api) => api.createBranch(o.repo, branch, o.baseSha));
  } catch (err) {
    // Left from a merge pull request closed before: moved forward, or GitHub's refusal stands.
    if (!isGithubError(err) || err.kind !== "invalid") throw err;
    await withApi(s, (api) => api.moveBranch(o.repo, branch, o.baseSha));
  }
  const pr = await withApi(s, (api) => api.openPull(o.repo, { title: mergePrTitle(o), head: branch, base: into, body: mergePrBody(o) }));
  return { kind: "opened", number: pr.number, url: pr.html_url };
}

/** The ledger's words for the merge pull request. */
export function mergePrText(o: Into, m: MergePr): string {
  const [base, head, at] = [o.pull.base.ref, o.pull.head.ref, short(o.baseSha)];
  if (m.kind === "opened") return `Opened merge PR #${m.number} of ${base} into ${head}, ${HOLD_WORDS[o.hold]} [auto-fix] does not push to, at ${at}.`;
  if (m.kind === "moved") return `Moved merge PR #${m.number} into ${head} up to ${base} at ${at}.`;
  if (m.kind === "current") return `Merge PR #${m.number} into ${head} already holds ${base} at ${at}.`;
  return `Merge PR #${m.number} into ${head} is open; its branch could not move up to ${base} at ${at} without a force, so it was left as it is.`;
}

/** The one comment on the pull request linking the merge pull request it opened. */
export const mergePrComment = (o: Into, number: number, marker: string) =>
  [
    "### Base merge pull request",
    "",
    `[auto-fix] does not push to ${code(o.pull.head.ref)}, this pull request's branch: it is ${HOLD_WORDS[o.hold]}. It opened #${number} to merge ${code(o.pull.base.ref)} into ${code(o.pull.head.ref)}. Merging it brings this pull request up to date with its base. [auto-fix] never merges it.`,
    "",
    marker,
  ].join("\n");

const CONFLICT_HEADING = "### Base conflicts with this branch";

/** The ledger's words for a held head in conflict with its base. */
export const conflictText = (o: Pick<Into, "pull" | "hold">) =>
  `${o.pull.base.ref} conflicts with ${o.pull.head.ref}, ${HOLD_WORDS[o.hold]} [auto-fix] does not push to, so no merge PR was opened. Merge ${o.pull.base.ref} into ${o.pull.head.ref} and resolve the conflicts by hand.`;

export const conflictComment = (o: Pick<Into, "pull" | "hold" | "baseSha">, headSha: string, marker: string) =>
  [
    CONFLICT_HEADING,
    "",
    `[auto-fix] does not push to ${code(o.pull.head.ref)}, this pull request's branch: it is ${HOLD_WORDS[o.hold]}. ${code(o.pull.base.ref)} at ${code(short(o.baseSha))} conflicts with ${code(o.pull.head.ref)} at ${code(short(headSha))}, so it opened no pull request to merge it in. Merge ${code(o.pull.base.ref)} into ${code(o.pull.head.ref)} and resolve the conflicts yourself.`,
    "",
    marker,
  ].join("\n");

/**
 * Posts `body` on the pull request unless a comment already holds every one of `keys` (a retry,
 * or the same conflict on this head). No label. A failure is only logged.
 */
export async function sayOnce(
  s: Scope,
  log: { warn: (o: object, msg: string) => void },
  pr: { repo: string; prNumber: number },
  o: { keys: string[]; body: string },
): Promise<void> {
  const at = { repo: pr.repo, pr: pr.prNumber };
  const said = await withApi(s, (api) => api.comments(pr.repo, pr.prNumber)).catch(unreadableAs(s, { ...at, source: "comments" }, null));
  if (!said || said.some((k) => o.keys.every((key) => (k.body ?? "").includes(key)))) return;
  await withApi(s, (api) => api.comment(pr.repo, pr.prNumber, o.body)).catch((err: unknown) =>
    log.warn({ err, ...at }, "github: could not comment on the base sync of a held head"),
  );
}

/** What marks a conflict comment for this head: said once per head, whatever the base. */
export const conflictKeys = (headSha: string, markerPrefix: string) => [CONFLICT_HEADING, markerPrefix, short(headSha)];
