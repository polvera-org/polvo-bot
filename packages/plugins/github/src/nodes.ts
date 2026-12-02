// The automation nodes (contract §2): the `github.pull_request` trigger, the review, escalate and
// fix actions, and the comment, label and list steps made from their tools.
import { findGhRunOfNode, type GhRun } from "@polvo/db/github";
import {
  DEFAULT_NODE_POLICY,
  defineNode,
  nodeFromTool,
  type NodeResult,
  type NodeRunContext,
  type NodeType,
  type ToolDef,
} from "@polvo/kernel";
import {
  GITHUB_ESCALATE_PORTS,
  GITHUB_FIX_PORTS,
  GITHUB_NODE_TYPES,
  GITHUB_REVIEW_PORTS,
  GITHUB_SYNC_PORTS,
  githubEscalateNodeConfig,
  githubEscalateNodeOutput,
  githubFindingsSchema,
  githubFixNodeConfig,
  githubFixNodeOutput,
  githubPullRequestPayload,
  githubPullRequestTriggerConfig,
  githubReviewNodeConfig,
  githubReviewNodeOutput,
  githubSyncNodeConfig,
  githubSyncNodeOutput,
  type GithubReviewNodeConfig,
  type GithubReviewNodeOutput,
} from "@polvo/shared";

import { resumeEscalate, runEscalate } from "./escalate.js";
import { countFindings } from "./findings.js";
import { resumeFix, runFix } from "./fix.js";
import { finishReview, startReview, type ReviewStep } from "./review.js";
import type { Scope } from "./scope.js";
import { resumeSync, runSync } from "./sync.js";
import { armPullRequest } from "./trigger.js";

const MIN = 60_000;

/** The scope of the space the node runs in; null when the plugin is off there. */
export type ScopeOf = (spaceId: string) => Scope | null;

const FIX_SUMMARY = {
  minor: "Fix the small things",
  approved: "Fix what I approved",
  all: "Fix what the review found",
  answered: "Fix what I answered",
  ci: "Fix what CI found",
} as const;

const off = { status: "failed", error: "The GitHub plugin is switched off in this space.", reason: "error" } as const;

/** The review's `major` findings: version 2 only, read from the findings the row kept. */
function majorOf(row: GhRun): number {
  const parsed = githubFindingsSchema.safeParse(row.findings);
  return parsed.success ? countFindings(parsed.data).major : 0;
}

export function reviewOutput(row: GhRun): GithubReviewNodeOutput {
  const major = majorOf(row);
  return githubReviewNodeOutput.parse({
    reviewId: row.id,
    repo: row.fullName,
    prNumber: row.prNumber,
    headSha: row.headSha,
    fromFork: row.fromFork,
    skipReason: row.state === "skipped" ? row.reason : null,
    minor: row.minor,
    major,
    fixable: row.minor + major,
    needsHuman: row.needsHuman,
    reviewUrl: row.reviewUrl,
    sessionId: row.sessionId,
  });
}

/** A ledger row as the node's answer: posted/escalated → `reviewed`, skipped → `skipped`, failed → failed. */
export function reviewResult(step: ReviewStep): NodeResult<GithubReviewNodeOutput> {
  const row = step.row;
  if (step.kind === "waiting") {
    if (!row.runId) return { status: "failed", error: "The review never started.", reason: "error" };
    return {
      status: "waiting",
      wait: { kind: "run", ref: row.runId },
      ...(row.sessionId ? { sessionId: row.sessionId } : {}),
      runId: row.runId,
    };
  }
  if (row.state === "failed")
    return { status: "failed", error: row.message ?? row.reason ?? "The review failed.", reason: "error" };
  return {
    status: "succeeded",
    port: row.state === "skipped" ? "skipped" : "reviewed",
    output: reviewOutput(row),
    summary: row.message ?? row.state,
    ...(row.costUsd ? { costMicrousd: Math.round(row.costUsd * 1e6) } : {}),
    ...(row.sessionId ? { sessionId: row.sessionId } : {}),
    ...(row.runId ? { runId: row.runId } : {}),
  };
}

const automationOrigin = (ctx: NodeRunContext<unknown>) => ({
  kind: "automation" as const,
  automationId: ctx.automation.id,
  automationRunId: ctx.automationRunId,
  nodeId: ctx.nodeId,
});

function reviewNode(scopeOf: ScopeOf): NodeType<GithubReviewNodeConfig, GithubReviewNodeOutput> {
  return defineNode({
    type: GITHUB_NODE_TYPES.review,
    kind: "action",
    label: "Review a pull request",
    description:
      "The Reviewer reads the pull request's head commit and posts one comment review. It never approves, requests changes or merges.",
    config: githubReviewNodeConfig,
    output: githubReviewNodeOutput,
    ports: [...GITHUB_REVIEW_PORTS],
    policy: { ...DEFAULT_NODE_POLICY, retries: 0, timeoutMs: 45 * MIN },
    summarize: (c) => `Review ${c.repo} PRs`,
    async run(ctx) {
      const s = scopeOf(ctx.space.id);
      if (!s) return off;
      const trigger = githubPullRequestPayload.safeParse(ctx.trigger);
      const step = await startReview(s, ctx.services, {
        repo: ctx.config.repo,
        prNumber: ctx.config.prNumber,
        headSha: ctx.config.headSha,
        agentId: ctx.config.agentId,
        harness: ctx.config.harness,
        ...(ctx.config.model ? { model: ctx.config.model } : {}),
        reviewsPerDay: ctx.config.reviewsPerDay,
        reviewsPerPr: ctx.config.reviewsPerPr,
        forkReviewsPerDay: ctx.config.forkReviewsPerDay,
        // Absent: no size limit (the switch "Skip large pull requests" is off).
        ...(ctx.config.maxDiffLines !== undefined ? { maxDiffLines: ctx.config.maxDiffLines } : {}),
        origin: automationOrigin(ctx),
        idempotencyKey: ctx.idempotencyKey,
        // A trigger that fired on a draft had `includeDrafts` on.
        allowDraft: trigger.success && trigger.data.draft,
        rubric: ctx.config.rubric,
        answerers: ctx.config.answerers,
      });
      return reviewResult(step);
    },
    async resume(ctx, wait) {
      const s = scopeOf(ctx.space.id);
      if (!s) return off;
      if (wait.kind !== "run")
        return { status: "failed", error: `cannot resume from a ${wait.kind} wait`, reason: "error" };
      const row = await findGhRunOfNode(s.space, { automationRunId: ctx.automationRunId, nodeId: ctx.nodeId, kind: "review" });
      if (!row) return { status: "failed", error: "The review's ledger row is gone.", reason: "error" };
      return reviewResult(await finishReview(s, ctx.services, row.id, ctx.config.rubric));
    },
  });
}

/** Every node type of the plugin. `tools` are the plugin's tools, by name. */
export function buildNodes(scopeOf: ScopeOf, tools: Map<string, ToolDef>): NodeType[] {
  const tool = (name: string) => {
    const t = tools.get(name);
    if (!t) throw new Error(`github: tool ${name} is missing`);
    return t;
  };
  const nodes: NodeType<never, unknown>[] = [
    defineNode({
      type: GITHUB_NODE_TYPES.pullRequest,
      kind: "trigger",
      label: "A pull request changes",
      description:
        "Checks a repository's open pull requests and starts once for each new head commit, after pushes settle. Skips polvo's own commits.",
      config: githubPullRequestTriggerConfig,
      output: githubPullRequestPayload,
      summarize: (c) => `Pull requests on ${c.repo}`,
      arm: (tctx) => {
        const s = scopeOf(tctx.space.id);
        // The node is registered only while the plugin is on, so this is a definition read on its
        // own (the plugins page, a conformance check): there is nothing to watch.
        if (!s) return Promise.resolve({ dispose: () => undefined });
        return Promise.resolve(armPullRequest(s, tctx));
      },
    }) as NodeType<never, unknown>,
    reviewNode(scopeOf) as NodeType<never, unknown>,
    defineNode({
      type: GITHUB_NODE_TYPES.escalate,
      kind: "action",
      label: "Ask me about a review",
      description:
        "Posts the findings that need a person on the pull request, labels it, and asks you whether polvo should fix them.",
      config: githubEscalateNodeConfig,
      output: githubEscalateNodeOutput,
      ports: [...GITHUB_ESCALATE_PORTS],
      policy: { ...DEFAULT_NODE_POLICY, retries: 2, backoffMs: 30_000 },
      summarize: () => "Ask me about what needs a person",
      run: (ctx) => {
        const s = scopeOf(ctx.space.id);
        return s ? runEscalate(s, ctx) : Promise.resolve(off);
      },
      resume: (ctx, wait) => {
        const s = scopeOf(ctx.space.id);
        return s ? resumeEscalate(s, ctx, wait) : Promise.resolve(off);
      },
    }) as NodeType<never, unknown>,
    defineNode({
      type: GITHUB_NODE_TYPES.fix,
      kind: "action",
      label: "Fix a review's findings",
      description:
        "Fixes a review's findings on a new branch and opens a small pull request into the original. Never pushes to the author's branch.",
      config: githubFixNodeConfig,
      output: githubFixNodeOutput,
      ports: [...GITHUB_FIX_PORTS],
      policy: { ...DEFAULT_NODE_POLICY, retries: 0, timeoutMs: 60 * MIN },
      summarize: (c) => FIX_SUMMARY[c.findings],
      run: (ctx) => {
        const s = scopeOf(ctx.space.id);
        return s ? runFix(s, ctx) : Promise.resolve(off);
      },
      resume: (ctx, wait) => {
        const s = scopeOf(ctx.space.id);
        return s ? resumeFix(s, ctx, wait) : Promise.resolve(off);
      },
    }) as NodeType<never, unknown>,
    defineNode({
      type: GITHUB_NODE_TYPES.sync,
      kind: "action",
      label: "Bring a pull request up to date with its base",
      description:
        "Asks GitHub to update a branch that is only behind; resolves conflicts with the base in a checked merge commit. Never rebases or force-pushes.",
      config: githubSyncNodeConfig,
      output: githubSyncNodeOutput,
      ports: [...GITHUB_SYNC_PORTS],
      policy: { ...DEFAULT_NODE_POLICY, retries: 0, timeoutMs: 60 * MIN },
      summarize: () => "Merge the base in",
      run: (ctx) => {
        const s = scopeOf(ctx.space.id);
        return s ? runSync(s, ctx) : Promise.resolve(off);
      },
      resume: (ctx, wait) => {
        const s = scopeOf(ctx.space.id);
        return s ? resumeSync(s, ctx, wait) : Promise.resolve(off);
      },
    }) as NodeType<never, unknown>,
    nodeFromTool(tool("github_comment"), {
      type: GITHUB_NODE_TYPES.comment,
      label: "Comment on a pull request",
    }) as NodeType<never, unknown>,
    nodeFromTool(tool("github_label"), {
      type: GITHUB_NODE_TYPES.label,
      label: "Label a pull request",
    }) as NodeType<never, unknown>,
    nodeFromTool(tool("github_list_prs"), {
      type: GITHUB_NODE_TYPES.listPrs,
      label: "List pull requests",
    }) as NodeType<never, unknown>,
  ];
  return nodes;
}
