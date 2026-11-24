// Where one open PR's review loop stands (github-loop design §6): derived from the plugin's tables,
// nothing stored but `gh_runs.attempts_max` / `rounds_max`. Pure, so the precedence is testable.
import type { GhPr, GhQuestion, GhRun } from "@polvo/db/github";

/** What the loop waits on, first match wins (see `loopOf`). */
export type LoopWait = "sync" | "review" | "fix" | "answer" | "ci" | "ready" | "owner" | "idle";

export interface LoopState {
  waitingOn: LoopWait;
  /** Fix rounds used on the PR, of how many (null until a fix row says). */
  round: { used: number; of: number | null };
  /** The running fix or sync's try. */
  tries: { k: number; of: number | null } | null;
  ci: string | null;
  /** The newest run that stopped short: escalated or failed. */
  lastStop: { reason: string | null; message: string | null; at: Date } | null;
}

/** The loop entry's CI line when no CI source could be read. */
export const CI_UNREADABLE = "CI unreadable — token lacks Actions: Read";

const live = (r: GhRun) => r.state === "queued" || r.state === "running";

/**
 * `runs` newest first. Precedence: running sync → sync; running review → review; running fix →
 * fix; an open question → answer; CI pending or unreadable → ci; ready on the head → ready; the newest run
 * stopped short → owner; else idle.
 */
export function loopOf(pr: GhPr, runs: GhRun[], questions: GhQuestion[]): LoopState {
  const running = (kind: GhRun["kind"]) => runs.find((r) => r.kind === kind && live(r));
  const sync = running("sync");
  const review = running("review");
  const fix = running("fix");
  const done = runs.find((r) => !live(r));
  const stop = runs.find((r) => r.state === "escalated" || r.state === "failed") ?? null;
  const waitingOn: LoopWait = sync
    ? "sync"
    : review
      ? "review"
      : fix
        ? "fix"
        : questions.some((q) => q.state === "asked")
          ? "answer"
          : pr.ciState === "pending" || pr.ciState === "unknown"
            ? "ci"
            : pr.readySha !== null && pr.readySha === pr.headSha
              ? "ready"
              : done && stop === done
                ? "owner"
                : "idle";
  const trying = sync ?? fix;
  return {
    waitingOn,
    round: { used: pr.fixPrs, of: runs.find((r) => r.kind === "fix" && r.roundsMax !== null)?.roundsMax ?? null },
    tries: trying ? { k: Math.max(1, trying.attempts), of: trying.attemptsMax } : null,
    ci: pr.ciState === "unknown" ? CI_UNREADABLE : pr.ciState,
    lastStop: stop ? { reason: stop.reason, message: stop.message, at: stop.finishedAt ?? stop.createdAt } : null,
  };
}
