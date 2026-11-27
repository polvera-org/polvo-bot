// Where one open PR's review loop stands (github-loop design §6): derived from the plugin's tables,
// nothing stored but `gh_runs.attempts_max` / `rounds_max`. Pure, so the precedence is testable.
import type { GhPr, GhQuestion, GhRun } from "@polvo/db/github";

import { PERMISSION_NAMES } from "./connection.js";

/** What the loop waits on, first match wins (see `loopOf`). */
export type LoopWait = "sync" | "review" | "fix" | "answer" | "ci" | "ready" | "owner" | "idle";

export interface LoopState {
  waitingOn: LoopWait;
  /** Fix rounds used on the PR, of how many (null until a fix row says). */
  round: { used: number; of: number | null };
  /** The running fix or sync's try. */
  tries: { k: number; of: number | null } | null;
  ci: string | null;
  /** The newest run that stopped short: escalated, failed, or a review skip the owner must act on. */
  lastStop: { reason: string | null; message: string | null; at: Date } | null;
  /** A fix or base sync of the head waits for GitHub CI, which GitHub did not start (`ci_not_run`). */
  fixesPaused: boolean;
}

/** The permission the review loop needs to read a head's workflow runs, as GitHub's token page names it. */
export const ACTIONS_READ = `${PERMISSION_NAMES.actions}: Read`;

/**
 * The loop entry's CI line when the head's workflow runs could not be read (`unknown` in `ci.ts`):
 * what the loop waits for, and the permission to grant.
 */
export const CI_UNREADABLE = `The GitHub token cannot read this commit's workflow runs. The review loop waits until the token has ${ACTIONS_READ}.`;

/** CI in words when GitHub started none of the head's failed jobs (`not_run` in `ci.ts`). */
export const CI_NOT_RUN =
  "GitHub did not start CI for this commit (no job ran). Check the repository's Actions billing or spending limit, then re-run CI.";

const live = (r: GhRun) => r.state === "queued" || r.state === "running";

/**
 * Review skips that stop the loop until a person acts: `too_large` (raise the limit or split the
 * PR) and `pr_cap` (the PR's reviews are used; new commits are not reviewed). Every other skip
 * clears by itself or is no stop at all: `daily_cap` (tomorrow), `budget` (the budget refills or
 * is raised elsewhere), `paused` (the owner's own switch), `stale_head` (a newer head comes),
 * `duplicate` (the head's earlier outcome stands), `own_commit` (polvo's own head), `draft` (the
 * PR's author marks it ready, and that fires a review). A fix or sync skipped `ci_not_run` is no
 * review skip: it waits for CI, and the entry waits on the owner through CI itself (`ciStuck`).
 */
export const OWNER_SKIPS: ReadonlySet<string> = new Set(["too_large", "pr_cap"]);

const ownerSkip = (r: GhRun) => r.state === "skipped" && r.kind === "review" && OWNER_SKIPS.has(r.reason ?? "");
const stopped = (r: GhRun) => r.state === "escalated" || r.state === "failed" || ownerSkip(r);

/**
 * GitHub started none of the head's jobs (`not_run`): read on this very head. A new head keeps the
 * last head's state until the CI watch reads it, and one it does not watch (a draft) never is.
 */
const notRun = (pr: GhPr) => pr.ciState === "not_run" && pr.ciSha === pr.headSha;

/**
 * CI on the head that polvo will do nothing more about, so only a person can move it: GitHub
 * started none of its jobs (billing, a spending limit), or it is red and the head's one CI fix
 * was already started (`ciFiredSha`). Seen live: a clean re-review after a CI fix that changed
 * nothing left the entry "in progress, waiting on a new commit" for good.
 */
const ciStuck = (pr: GhPr) => notRun(pr) || (pr.ciState === "red" && pr.ciFiredSha === pr.headSha);

/** The head's newest fix or sync waits for CI that GitHub did not start on it (`ci-pause.ts`). */
const paused = (pr: GhPr, runs: GhRun[]) =>
  notRun(pr) && runs.find((r) => (r.kind === "fix" || r.kind === "sync") && r.headSha === pr.headSha)?.reason === "ci_not_run";

/**
 * `runs` newest first. Precedence: running sync → sync; running review → review; running fix →
 * fix; an open question → answer; the newest run is a review skip the owner must act on → owner;
 * CI pending or unreadable → ci; ready on the head → ready; the newest run stopped short, or CI
 * stuck (`ciStuck`) → owner;
 * else idle. A `duplicate` skip is not "the newest run": the head's earlier outcome stands.
 */
export function loopOf(pr: GhPr, runs: GhRun[], questions: GhQuestion[]): LoopState {
  const running = (kind: GhRun["kind"]) => runs.find((r) => r.kind === kind && live(r));
  const sync = running("sync");
  const review = running("review");
  const fix = running("fix");
  const done = runs.find((r) => !live(r) && r.reason !== "duplicate");
  const stop = runs.find(stopped) ?? null;
  const held = done !== undefined && stop === done;
  const heldSkip = done !== undefined && held && ownerSkip(done);
  const waitingOn: LoopWait = sync
    ? "sync"
    : review
      ? "review"
      : fix
        ? "fix"
        : questions.some((q) => q.state === "asked")
          ? "answer"
          : heldSkip
            ? "owner"
            : pr.ciState === "pending" || pr.ciState === "unknown"
              ? "ci"
              : pr.readySha !== null && pr.readySha === pr.headSha
                ? "ready"
                : held || ciStuck(pr)
                  ? "owner"
                  : "idle";
  const trying = sync ?? fix;
  return {
    waitingOn,
    round: { used: pr.fixPrs, of: runs.find((r) => r.kind === "fix" && r.roundsMax !== null)?.roundsMax ?? null },
    tries: trying ? { k: Math.max(1, trying.attempts), of: trying.attemptsMax } : null,
    ci: pr.ciState === "unknown" ? CI_UNREADABLE : pr.ciState === "not_run" ? (notRun(pr) ? CI_NOT_RUN : null) : pr.ciState,
    lastStop: stop ? { reason: stop.reason, message: stop.message, at: stop.finishedAt ?? stop.createdAt } : null,
    fixesPaused: paused(pr, runs),
  };
}
