// `github.fix` (contract §2.3, §3). This step registers the node with its full schema and the
// first gates, so the bundled graphs validate and fork PRs are refused from day one. The fix flow
// itself (pinned edit checkout, commit folding, sandboxed checks, re-pin, `publishFix`) is
// `github-fix`'s: it replaces `fixFlow` below. Until then a fix that passes the gates ends
// `failed/harness_error` with "Auto fix is not built yet."
import { getGhRun, insertGhRun, type GhRun } from "@polvo/db/github";
import type { NodeResult, NodeRunContext } from "@polvo/kernel";
import {
  githubFindingsSchema,
  type GithubFixNodeConfig,
  type GithubFixNodeOutput,
  type GithubRunReason,
} from "@polvo/shared";

import { emitRun, pauseOf, type Scope } from "./scope.js";

type Ctx = NodeRunContext<GithubFixNodeConfig>;
type Result = NodeResult<GithubFixNodeOutput>;

export const FIX_NOT_BUILT = "Auto fix is not built yet.";

/** The findings a fix of this scope would act on. */
export function findingsInScope(review: GhRun, scope: GithubFixNodeConfig["findings"]) {
  const parsed = githubFindingsSchema.safeParse(review.findings);
  if (!parsed.success) return [];
  return parsed.data.findings.filter((f) => f.severity === (scope === "minor" ? "minor" : "needs_human"));
}

/** Writes the fix's ledger row and answers the node with it. */
async function settle(
  s: Scope,
  ctx: Ctx,
  review: GhRun,
  o: { state: "skipped" | "failed"; reason: GithubRunReason; message: string },
): Promise<Result> {
  const row = await s.deps.store.run(s.space, (db) =>
    insertGhRun(db, {
      kind: "fix",
      state: o.state,
      reason: o.reason,
      message: o.message,
      source: "automation",
      harness: ctx.config.harness,
      fullName: review.fullName,
      prNumber: review.prNumber,
      prTitle: review.prTitle,
      prUrl: review.prUrl,
      headSha: review.headSha,
      fromFork: review.fromFork,
      reviewRunId: review.id,
      automationId: ctx.automation.id,
      automationRunId: ctx.automationRunId,
      nodeId: ctx.nodeId,
      finishedAt: s.deps.now(),
    }),
  );
  emitRun(s, row);
  return {
    status: "succeeded",
    port: "not_fixed",
    output: { fixId: row.id, state: o.state, reason: o.reason, fixPrUrl: null, branch: null },
    summary: o.message,
  };
}

/**
 * The gates this step owns, in the contract's order: paused, fork, nothing to fix. `github-fix`
 * adds stale head, the caps, the token's `contents: write`, the budget and the `approved` rule.
 */
export async function runFix(s: Scope, ctx: Ctx): Promise<Result> {
  const review = await s.deps.store.run(s.space, (db) => getGhRun(db, ctx.config.reviewId));
  if (!review || review.kind !== "review")
    return { status: "failed", error: "That review is not in the ledger.", reason: "error" };
  if (await pauseOf(s, review.fullName))
    return settle(s, ctx, review, { state: "skipped", reason: "paused", message: "GitHub runs are paused." });
  if (review.fromFork)
    return settle(s, ctx, review, {
      state: "skipped",
      reason: "fork",
      message: "This PR comes from a fork, so it gets a review only.",
    });
  if (findingsInScope(review, ctx.config.findings).length === 0)
    return settle(s, ctx, review, { state: "skipped", reason: "nothing_to_fix", message: "Nothing to fix." });
  return fixFlow(s, ctx, review);
}

/** Seam for `github-fix`: the fix run after the gates. */
export function fixFlow(s: Scope, ctx: Ctx, review: GhRun): Promise<Result> {
  return settle(s, ctx, review, { state: "failed", reason: "harness_error", message: FIX_NOT_BUILT });
}
