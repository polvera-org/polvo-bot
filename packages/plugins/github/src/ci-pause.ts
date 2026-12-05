// Fixes wait for GitHub CI (owner decision of 2026-11-26). Where GitHub CI, not polvo's sandbox,
// checks what a fix lands (`ciGated`), a head whose CI GitHub did not start (`not_run`: the
// account's Actions billing or spending limit) still gets its review, but no fix and no base sync:
// either would land with no check at all. The same holds for a head whose workflow runs could not
// be read (`unknown`, issue #57): nobody would see what CI says of what landed. The fix and sync
// gates refuse with `ci_not_run` (the one reason for both; the row's message says which) before
// any round, try or day's fix is taken (`ciPaused`), and the fix says so once per head on the pull
// request (`sayCiPaused`). The work goes on by itself once CI on that head runs, or can be read:
// the CI watch fires the paused fix or sync again (`pausedWork`, once per paused row), and answers
// whose fix waited are held in the trigger until then (`answersWaitForCi`). Where polvo's sandbox
// checks the fixes, a fix is checked anyway and nothing waits.
import { getGhPr, listGhRuns, setGhPrCi, type GhPr, type GhRun } from "@polvo/db/github";
import type { NodeRunContext } from "@polvo/kernel";
import type { GithubChecksMode, GithubLandFixes } from "@polvo/shared";

import { ciOfHead, CI_UNREADABLE_RETRY_MS, unreadToStore, type CiState } from "./ci.js";
import { ciGated } from "./deliver.js";
import { findingsInScope } from "./fix-result.js";
import { CI_NOT_RUN, ciUnreadableWords } from "./loop.js";
import { unreadableAs } from "./reads.js";
import { withApi, type Scope } from "./scope.js";

/** What a fix or sync that waits for CI says, on the Review page and on the pull request. */
export const CI_PAUSED = "Fixes are paused until CI runs.";
/** The same for a head whose workflow runs could not be read: CI may have run, unseen. */
export const CI_PAUSED_UNREAD = "Fixes are paused until CI on this commit can be read.";
/** The ledger's words for a fix or sync refused `ci_not_run` on a head GitHub did not start CI on. */
export const CI_PAUSED_TEXT = `${CI_PAUSED} ${CI_NOT_RUN}`;

/** Why a fix or sync waits for CI, and the words for the ledger row and the pull request. */
export interface CiPause {
  state: "not_run" | "unknown";
  text: string;
}

/** `unread`: what the read of the head left unread (`CiUnread[]`, or `gh_prs.ci_unread` as stored). */
const pauseFor = (state: CiPause["state"], unread: unknown): CiPause =>
  state === "not_run" ? { state, text: CI_PAUSED_TEXT } : { state, text: `${CI_PAUSED_UNREAD} ${ciUnreadableWords(unread)}` };

/** The marker of the one "waiting for CI" comment on a head. */
export const ciPausedMarker = (sha: string) => `<!-- polvo:ci-paused sha=${sha} -->`;

type Log = Pick<NodeRunContext<unknown>, "log">["log"];
interface Head {
  fullName: string;
  prNumber: number;
  headSha: string;
}

/**
 * Whether a fix or sync of `head` waits for CI, and why: GitHub CI gates this automation's fixes
 * (`ciGated`) and GitHub did not start CI on that head (`not_run`), or its workflow runs could not
 * be read (`unknown`). Null: it goes on. The CI watch's state is taken when it read this head and
 * CI there had finished. Otherwise (the fix starts right after the review, before the watch read
 * the new head, or while it last read it pending) CI is read here, once: a head GitHub did not
 * start fails within seconds, well before a review ends. A `not_run` or `unknown` read here is
 * kept as the watch keeps it (read again in 15 minutes), so the Review page says it at once. Only
 * a read that throws (a rate limit, GitHub down) does not hold a fix back: the fix goes on as it
 * did before.
 */
export async function ciPaused(
  s: Scope,
  cfg: { checksMode?: GithubChecksMode | undefined; landFixes: GithubLandFixes },
  head: Head,
  log: Log,
): Promise<CiPause | null> {
  if (!(await ciGated(s, cfg, head.fullName))) return null;
  const sha = head.headSha.toLowerCase();
  const pr = await getGhPr(s.space, head.fullName, head.prNumber);
  if (pr?.ciSha === sha && pr.ciState !== "pending")
    return pr.ciState === "not_run" || pr.ciState === "unknown" ? pauseFor(pr.ciState, pr.ciUnread) : null;
  const at = { repo: head.fullName, pr: head.prNumber, sha };
  let ci: CiState;
  try {
    ci = await ciOfHead(s, head.fullName, sha, pr?.headSha === sha ? pr.firstSeenHeadAt : null, head.prNumber);
  } catch (err) {
    log.warn({ err, ...at }, "github: could not read CI before the fix; it goes on");
    return null;
  }
  if (ci.state !== "not_run" && ci.state !== "unknown") return null;
  const now = s.deps.now();
  await setGhPrCi(s.space, head.fullName, head.prNumber, sha, {
    ciSha: sha,
    ciState: ci.state,
    ciCheckedAt: now,
    ciNextAt: new Date(now.getTime() + CI_UNREADABLE_RETRY_MS),
    ciUnread: unreadToStore(ci),
  });
  if (ci.state === "not_run") log.info({ ...at, jobs: ci.failed.length }, "github: GitHub did not start CI on this head (no job ran); fixes wait for it");
  else log.warn({ ...at, unreadable: ci.unreadable ?? [], unread: ci.unread ?? [] }, "github: CI unreadable on this head (its workflow runs could not be read); fixes wait for it");
  return pauseFor(ci.state, ci.unread);
}

/** `CI_PAUSED_TEXT` as a pause, for a caller that has only the head. */
const NOT_RUN: CiPause = { state: "not_run", text: CI_PAUSED_TEXT };

/** The one comment on a pull request whose fix waits for CI on `sha`. */
export const buildCiPaused = (sha: string, pause: CiPause = NOT_RUN) =>
  [
    "### [auto-fix] waiting for CI",
    "",
    pause.text,
    "",
    pause.state === "unknown"
      ? "The review stands. Once [auto-fix] can read CI on this commit, it goes on with the fix by itself. A new commit is reviewed as usual."
      : "The review stands. Once CI runs on this commit, [auto-fix] goes on with the fix by itself. A new commit is reviewed as usual.",
    "",
    ciPausedMarker(sha),
  ].join("\n");

/**
 * Says on the pull request, once per head, that its fix waits for CI and why. A retry, or a second
 * fix of the same head, finds the marker and posts nothing. No label: nothing is asked of a person
 * that the loop entry does not already say. A failure is only logged.
 */
export async function sayCiPaused(s: Scope, log: Log, head: Head, pause: CiPause = NOT_RUN): Promise<void> {
  const sha = head.headSha.toLowerCase();
  const at = { repo: head.fullName, pr: head.prNumber };
  const said = await withApi(s, (api) => api.comments(head.fullName, head.prNumber)).catch(unreadableAs(s, { ...at, source: "comments" }, null));
  if (!said || said.some((k) => (k.body ?? "").includes(ciPausedMarker(sha)))) return;
  await withApi(s, (api) => api.comment(head.fullName, head.prNumber, buildCiPaused(sha, pause))).catch((err: unknown) =>
    log.warn({ err, ...at }, "github: could not say the fix waits for CI"),
  );
}

const waited = (r: GhRun | undefined): r is GhRun => r?.state === "skipped" && r.reason === "ci_not_run";
const done = (r: GhRun) => r.state === "posted" || r.state === "escalated";

/**
 * What waited for CI on `headSha` and may go on now that CI there ran, or could be read (`runs` newest first). Every
 * fix of the head waited (none ran) and its newest review has findings to fix: that review is
 * fixed (`fix`). Else the head's newest base sync waited: the sync goes again (`sync`). `rowId` is
 * the newest refused row, which keys the firing: once per pause. A fix of answers is not here: its
 * answers wait in the trigger (`answersWaitForCi`).
 */
export function pausedWork(runs: GhRun[], headSha: string): { kind: "fix"; rowId: string; reviewId: string } | { kind: "sync"; rowId: string } | null {
  const onHead = runs.filter((r) => r.headSha === headSha);
  const fixes = onHead.filter((r) => r.kind === "fix");
  const fix = fixes[0];
  const review = onHead.find((r) => r.kind === "review" && done(r));
  if (waited(fix) && fixes.every(waited) && review && findingsInScope(review, "all").length > 0)
    return { kind: "fix", rowId: fix.id, reviewId: review.id };
  const sync = onHead.find((r) => r.kind === "sync");
  return waited(sync) ? { kind: "sync", rowId: sync.id } : null;
}

/**
 * Answers whose fix waited for CI stay with the trigger while CI on the PR's head has not run:
 * GitHub did not start it, its workflow runs could not be read, or a re-run of it is still going. `deferAnswers` put them back
 * (`DEFERRED_REFUSALS`); without this they would fire, and be refused, at every debounce. Only
 * while the PR's newest fix is such a refusal, so a repo whose fixes do not wait never holds them.
 */
export async function answersWaitForCi(s: Scope, pr: GhPr): Promise<boolean> {
  if (pr.ciSha !== pr.headSha || (pr.ciState !== "not_run" && pr.ciState !== "unknown" && pr.ciState !== "pending")) return false;
  const runs = await listGhRuns(s.space, { fullName: pr.fullName, prNumber: pr.number, limit: 50 });
  return waited(runs.find((r) => r.kind === "fix"));
}
