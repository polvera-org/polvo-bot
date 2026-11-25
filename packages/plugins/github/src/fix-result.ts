// The pure parts of `github.fix` (`fix.ts`): which findings a scope takes, the node's answer for a
// ledger row, an approval's binding, and a failed run start in the ledger's words.
import type { GhRun } from "@polvo/db/github";
import { Approvals, type NodeResult, type NodeRunContext } from "@polvo/kernel";
import {
  githubFindingsSchema,
  type GithubFinding,
  type GithubFixNodeConfig,
  type GithubFixNodeOutput,
  type GithubRunReason,
} from "@polvo/shared";

import { shortError } from "./common.js";

type Ctx = NodeRunContext<GithubFixNodeConfig>;
type Result = NodeResult<GithubFixNodeOutput>;
type Ended = "fixed" | "skipped" | "escalated" | "failed";

/** The findings a fix of this scope would act on. `all`: every finding that is not a question. */
export function findingsInScope(review: GhRun, scope: GithubFixNodeConfig["findings"]): GithubFinding[] {
  const parsed = githubFindingsSchema.safeParse(review.findings);
  // `ci`: what to fix is GitHub CI's failed jobs, not a finding.
  if (!parsed.success || scope === "ci") return [];
  const severities: GithubFinding["severity"][] =
    scope === "minor" ? ["minor"] : scope === "all" ? ["minor", "major"] : ["needs_human"];
  return parsed.data.findings.filter((f) => severities.includes(f.severity));
}

export const isTerminal = (r: GhRun) => !["queued", "running"].includes(r.state);

/** The node's answer for a ledger row. */
export function answer(row: GhRun): Result {
  if (!isTerminal(row)) {
    if (!row.runId) return { status: "failed", error: "The fix never started.", reason: "error" };
    return {
      status: "waiting",
      wait: { kind: "run", ref: row.runId },
      ...(row.sessionId ? { sessionId: row.sessionId } : {}),
      runId: row.runId,
    };
  }
  return {
    status: "succeeded",
    port: row.state === "fixed" ? "fixed" : "not_fixed",
    output: {
      fixId: row.id,
      state: row.state as Ended,
      reason: row.reason,
      fixPrUrl: row.fixPrUrl,
      branch: row.fixBranch,
    },
    summary: row.message ?? row.state,
    ...(row.costUsd ? { costMicrousd: Math.round(row.costUsd * 1e6) } : {}),
    ...(row.sessionId ? { sessionId: row.sessionId } : {}),
    ...(row.runId ? { runId: row.runId } : {}),
  };
}

/** `findings: "approved"`: the review's escalation was approved, for this review. */
export async function approvedFor(ctx: Ctx, review: GhRun): Promise<boolean> {
  if (!review.approvalId) return false;
  const approval = await ctx.services
    .get(Approvals)
    .get(ctx.space, review.approvalId)
    .catch((err: unknown) => {
      ctx.log.warn({ err, approvalId: review.approvalId }, "github: could not read the review's approval; nothing counts as approved");
      return null;
    });
  if (!approval || approval.status !== "approved") return false;
  const binding = approval.binding as { reviewId?: unknown; headSha?: unknown } | null;
  return binding?.reviewId === review.id && binding.headSha === review.headSha;
}

/** Maps a failed `Runs.start` to the ledger's words. */
export function startError(err: unknown): { state: "skipped" | "failed"; reason: GithubRunReason; message: string } {
  const code = (err as { code?: string }).code;
  if (code === "conflict" && /stale/i.test(shortError(err)))
    return { state: "skipped", reason: "stale_head", message: "The pull request moved on before the fix started." };
  if (code === "unavailable" || code === "harness_unavailable") return { state: "failed", reason: "harness_error", message: shortError(err) };
  return { state: "failed", reason: "checkout_failed", message: shortError(err) };
}
