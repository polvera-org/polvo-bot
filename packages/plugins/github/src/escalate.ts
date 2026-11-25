// `github.escalate` (contract §2.4): the needs-human findings go on the PR as one marked comment
// with the configured label, and to the owner as an approval with an automation origin. Approve
// means "fix it" (the graph's `approved` port, wired to `github.fix`); deny means "leave it".
// Slack, when it is on, already shows approvals through `approval.requested`.
import { getGhRun, setGhRunApproval, type GhRun } from "@polvo/db/github";
import {
  Approvals,
  Audit,
  type NodeResult,
  type NodeRunContext,
  type WaitRef,
} from "@polvo/kernel";
import {
  githubFindingsSchema,
  type GithubEscalateNodeConfig,
  type GithubEscalateNodeOutput,
  type GithubFinding,
} from "@polvo/shared";

import { buildEscalation, escalateMarker } from "./markdown.js";
import { unreadableAs } from "./reads.js";
import { botUserId, emitRun, pauseOf, redactorOf, withApi, type Scope } from "./scope.js";

type Ctx = NodeRunContext<GithubEscalateNodeConfig>;
type Result = NodeResult<GithubEscalateNodeOutput>;

const needsHumanOf = (row: GhRun): GithubFinding[] => {
  const parsed = githubFindingsSchema.safeParse(row.findings);
  return parsed.success ? parsed.data.findings.filter((f) => f.severity === "needs_human") : [];
};

/** The approval card's words. `action` is host text only; the titles are untrusted and say so. */
export function approvalCard(row: GhRun, findings: GithubFinding[], commentUrl: string | null) {
  const titles = findings.map((f) => f.title.replace(/\s+/g, " ").slice(0, 120)).join("; ");
  const summary = `From the review, unverified: ${titles}`;
  return {
    action: `Fix on ${row.fullName}#${row.prNumber}`,
    summary: summary.length > 400 ? `${summary.slice(0, 399)}…` : summary,
    details: [
      { label: "Pull request", value: row.prUrl },
      ...(commentUrl ? [{ label: "Comment", value: commentUrl }] : []),
      { label: "Head commit", value: row.headSha.slice(0, 12) },
    ],
    binding: { reviewId: row.id, repo: row.fullName, prNumber: row.prNumber, headSha: row.headSha },
  };
}

const denied = (row: GhRun, decision: "denied" | "expired", commentUrl: string | null, summary: string): Result => ({
  status: "succeeded",
  port: "denied",
  // No approval was asked: the review's id stands in (the output schema needs a uuid).
  output: { approvalId: row.approvalId ?? row.id, decision, commentUrl },
  summary,
});

/**
 * polvo's escalation comment on the PR: the review's marker AND written by the bot's account
 * (R-10). The marker alone is public (it is in the posted review), so anyone could post it first.
 */
async function findComment(s: Scope, row: GhRun): Promise<string | null> {
  const marker = escalateMarker(row.id);
  const bot = await botUserId(s);
  const comments = await withApi(s, (api) => api.comments(row.fullName, row.prNumber));
  return comments.find((c) => c.user?.id === bot && (c.body ?? "").includes(marker))?.html_url ?? null;
}

/** Posts the comment (once, found again by its marker) and the label. */
async function postOnPr(s: Scope, ctx: Ctx, row: GhRun, findings: GithubFinding[]): Promise<string | null> {
  let url = await findComment(s, row);
  if (!url) {
    const body = buildEscalation({ findings, reviewId: row.id, redact: redactorOf(ctx.services) });
    url = (await withApi(s, (api) => api.comment(row.fullName, row.prNumber, body))).html_url;
  }
  await withApi(s, (api) => api.addLabels(row.fullName, row.prNumber, [ctx.config.label]));
  return url;
}

export async function runEscalate(s: Scope, ctx: Ctx): Promise<Result> {
  const row = await getGhRun(s.space, ctx.config.reviewId);
  if (!row || row.kind !== "review") return { status: "failed", error: "That review is not in the ledger.", reason: "error" };
  if (row.approvalId) return { status: "waiting", wait: { kind: "approval", ref: row.approvalId } };
  const findings = needsHumanOf(row);
  if (findings.length === 0) return denied(row, "denied", null, "Nothing needs a person.");
  if (await pauseOf(s, row.fullName)) return denied(row, "denied", null, "GitHub runs are paused; nothing was asked.");
  const commentUrl = await postOnPr(s, ctx, row, findings);
  const card = approvalCard(row, findings, commentUrl);
  const { approvalId } = await ctx.services.get(Approvals).request(ctx.space, {
    origin: { kind: "automation", automationId: ctx.automation.id, automationRunId: ctx.automationRunId, nodeId: ctx.nodeId },
    ...card,
    expiresInMs: ctx.config.waitHours * 3_600_000,
  });
  await setGhRunApproval(s.space, row.id, approvalId);
  emitRun(s, { ...row, approvalId });
  await ctx.services.maybe(Audit)?.write(ctx.space, {
    actor: { kind: "automation", automationId: ctx.automation.id },
    action: "github.escalate",
    target: `${row.fullName}#${row.prNumber}`,
    detail: { repo: row.fullName, pr: row.prNumber, sha: row.headSha, ledgerId: row.id, approvalId, automationRunId: ctx.automationRunId },
  });
  return { status: "waiting", wait: { kind: "approval", ref: approvalId }, summary: `Asked about ${findings.length} finding${findings.length === 1 ? "" : "s"}.` };
}

export async function resumeEscalate(s: Scope, ctx: Ctx, wait: WaitRef): Promise<Result> {
  if (wait.kind !== "approval") return { status: "failed", error: `cannot resume from a ${wait.kind} wait`, reason: "error" };
  const approval = await ctx.services.get(Approvals).get(ctx.space, wait.ref);
  if (approval.status === "pending") return { status: "waiting", wait };
  const row = await getGhRun(s.space, ctx.config.reviewId);
  if (!row) return { status: "failed", error: "That review is not in the ledger.", reason: "error" };
  const commentUrl = await findComment(s, row).catch(
    unreadableAs(s, { source: "comments", repo: row.fullName, pr: row.prNumber, sha: row.headSha }, null),
  );
  if (approval.status === "approved")
    return {
      status: "succeeded",
      port: "approved",
      output: { approvalId: approval.id, decision: "approved", commentUrl },
      summary: "The owner said: fix it.",
    };
  return denied(
    { ...row, approvalId: approval.id },
    approval.status === "expired" ? "expired" : "denied",
    commentUrl,
    approval.status === "expired" ? "Nobody answered in time." : "The owner said: leave it.",
  );
}
