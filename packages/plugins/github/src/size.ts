// The review's size limit (`maxDiffLines`, optional: absent means no limit). A head over it is
// skipped as `too_large`, with the numbers in the ledger, and the PR gets one short comment per
// head, the way the per-PR review cap says so once (`review.ts` `sayReviewsUsed`).
import { listGhRuns, type GhRun } from "@polvo/db/github";

import { buildTooLarge, LARGE_MARKER_RE } from "./markdown.js";
import { botIdOrNull, withApi, type Scope } from "./scope.js";

const count = (n: number) => n.toLocaleString("en-US");

/** The ledger's words for a `too_large` skip, and the queue's "Last stop". */
export const tooLargeText = (lines: number, limit: number) =>
  `${count(lines)} changed lines, over the ${count(limit)} limit. Raise the limit in the automation's settings or split the pull request.`;

/**
 * One comment on the PR for this head. Nothing when an earlier `too_large` row of the same head
 * exists (an owner's re-run, a re-poll) or the comment is there already. Never fails the review;
 * a failure is logged.
 */
export async function sayTooLarge(
  s: Scope,
  o: { repo: string; prNumber: number; row: GhRun; lines: number; limit: number },
): Promise<void> {
  try {
    const runs = await listGhRuns(s.space, { fullName: o.repo, prNumber: o.prNumber, limit: 100 });
    const head = runs.filter((r) => r.kind === "review" && r.reason === "too_large" && r.headSha === o.row.headSha);
    const before = (r: GhRun) =>
      r.createdAt < o.row.createdAt || (r.createdAt.getTime() === o.row.createdAt.getTime() && r.id < o.row.id);
    if (head.some((r) => r.id !== o.row.id && before(r))) return;
    const ids = new Set(head.map((r) => r.id));
    const bot = await botIdOrNull(s);
    const said = await withApi(s, (api) => api.comments(o.repo, o.prNumber));
    if (said.some((k) => k.user?.id === bot && ids.has(LARGE_MARKER_RE.exec(k.body ?? "")?.[1] ?? ""))) return;
    const body = buildTooLarge({ lines: count(o.lines), limit: count(o.limit), ledgerId: o.row.id });
    await withApi(s, (api) => api.comment(o.repo, o.prNumber, body));
  } catch (err) {
    s.ctx.log.warn({ err, repo: o.repo, pr: o.prNumber, sha: o.row.headSha }, "github: could not say the pull request is too large to review");
  }
}
