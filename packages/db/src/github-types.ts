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
    "ci_not_run",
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
