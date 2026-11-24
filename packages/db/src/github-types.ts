/**
 * The GitHub plugin's closed value sets (`gh_` tables). The state and reason lists mirror
 * `@polvo/shared`'s `GITHUB_RUN_*` (this package does not import shared);
 * `packages/plugins/github/test/store.test.ts` checks that they agree.
 */

export const GH_RUN_KINDS = ["review", "fix", "sync"] as const;
export const GH_RUN_STATES = [
  "queued",
  "running",
  "posted",
  "fixed",
  "escalated",
  "skipped",
  "failed",
] as const;
/** `manual`: a re-run the owner asked for; shown as `automation`, exempt from the duplicate rule. */
export const GH_RUN_SOURCES = ["automation", "tool", "manual"] as const;
export const GH_RUN_REASONS = {
  skipped: [
    "own_commit",
    "fork",
    "duplicate",
    "stale_head",
    "paused",
    "daily_cap",
    "pr_cap",
    "budget",
    "draft",
    "too_large",
    "nothing_to_fix",
    "rounds_used",
    "sync_cap",
  ],
  failed: [
    "checkout_failed",
    "harness_error",
    "invalid_output",
    "post_failed",
    "push_failed",
    "token_problem",
  ],
  escalated: [
    "needs_human",
    "checks_failed",
    "fix_refused",
    "checks_baseline_red",
    "attempts_used",
    "base_conflict",
  ],
} as const;
/** How a fix reached GitHub: a stacked PR, a commit on the PR's own branch, or a draft PR. */
export const GH_FIX_DELIVERIES = ["stacked", "landed", "draft"] as const;
/** A `needs_human` finding posted as its own review thread (design §2.4). */
export const GH_QUESTION_STATES = ["asked", "answered", "dropped", "fixed", "stale"] as const;
export const GH_POLL_OUTCOMES = ["ok", "not_modified", "rate_limited", "error"] as const;
