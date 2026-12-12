// A fix's tries (`fix.ts` drives): the edit run of one try on a fresh pinned checkout of the
// reviewed head, the failing checks a try is given, and the next try after a check the fix broke
// or a commit the guard sent back (`fix-patch.ts`). Each try is a new untrusted run in the repo's
// managed workspace.
import { getGhPr, getGhRun, updateGhRun, type GhRun } from "@polvo/db/github";
import { Budget, ManagedWorkspaces, Runs, type NodeResult } from "@polvo/kernel";
import { githubFixCheckoutBranch, type GithubFixNodeOutput } from "@polvo/shared";

import type { GhPull } from "./api.js";
import {
  baselineFailures,
  cachedBaseline,
  checkFailuresPrompt,
  checksOutcome,
  failsTheSame,
  failuresOf,
  type CheckFailure,
} from "./checks.js";
import { PLUGIN_ID } from "./common.js";
import { TOKEN_SLOT } from "./connection.js";
import { contextOf, type PrContext } from "./context.js";
import { resolves, sayFixStop, type FixScope } from "./deliver.js";
import { cloneUrlOf } from "./env.js";
import { modelForTry, priorRows } from "./fix-checks.js";
import { ciBlockFor } from "./fix-ci.js";
import { answer, isTerminal, startError } from "./fix-result.js";
import { fixPrompt } from "./prompt.js";
import { settleAnswers, type AnsweredFinding } from "./questions.js";
import { unreadableAs } from "./reads.js";
import { botIdOrNull, emitRun, pauseOf, stackedOnOf, withApi } from "./scope.js";

type Result = NodeResult<GithubFixNodeOutput>;
type Patch = Parameters<typeof updateGhRun>[2];
/** What a try reads of a fix in progress (`fix.ts`'s `Fix`). */
export type TryScope = FixScope & { answered: AnsweredFinding[] };

/** What one edit run of a fix is assumed to cost when the budget is asked (micro-USD). */
export const FIX_ESTIMATE_MICROUSD = 500_000;

/**
 * The base's `AGENTS.md` and the linked issues (#259). The PR's body is not stored (`gh_prs`): the
 * first try has the pull the gate read; a later try reads it again. The rules come from `baseRef`,
 * the stored base the checkout fetches, so they belong to the base the diff is against even when
 * the pull request was retargeted since; the pull's own base only when none is stored. A read
 * that fails gives no context, and the try starts.
 */
async function contextFor(
  f: TryScope,
  pull: GhPull | undefined,
  baseRef: string | undefined,
): Promise<PrContext | undefined> {
  const { s, review } = f;
  const read =
    pull ??
    (await withApi(s, (api) => api.pull(review.fullName, review.prNumber)).catch(
      unreadableAs(s, { source: "pull request", repo: review.fullName, pr: review.prNumber }, null),
    ));
  if (!read) return undefined;
  return contextOf(s, {
    repo: review.fullName,
    baseRef: baseRef || read.base.ref,
    body: read.body ?? "",
    bot: await botIdOrNull(s),
  });
}

/** The edit run of try `attempt` (1-based), on a fresh pinned checkout of the reviewed head. */
export async function startAttempt(
  f: TryScope,
  // `pull`: the first try's, read at the gate. Absent: read again for the context.
  o: { workspaceId: string; attempt: number; failures: CheckFailure[]; guard?: string; pull?: GhPull },
) {
  const { s, ctx, review } = f;
  const cfg = ctx.config;
  const branch = githubFixCheckoutBranch(review.prNumber, review.headSha);
  // The pull request's own base, fetched with the pin: its diff is against it, and the checks'
  // copy finds the base's commit (`fix-checks.ts`).
  const pr = await getGhPr(s.space, review.fullName, review.prNumber);
  const prompt = fixPrompt({
    repo: review.fullName,
    prNumber: review.prNumber,
    headSha: review.headSha,
    branch,
    findings: f.findings,
    scope: cfg.findings,
    checks: checkFailuresPrompt(o.failures),
    ci: await ciBlockFor(f),
    guard: o.guard,
    context: await contextFor(f, o.pull, pr?.baseRef),
    ...(f.answered.length
      ? { answers: f.answered.map((a) => ({ askedOn: a.askedOn, comments: a.comments })) }
      : {}),
  });
  const model = modelForTry(cfg, o.attempt, o.failures);
  return ctx.services.get(Runs).start(s.space, {
    agentId: cfg.agentId,
    prompt,
    origin: {
      kind: "automation",
      automationId: ctx.automation.id,
      automationRunId: ctx.automationRunId,
      nodeId: ctx.nodeId,
    },
    harness: cfg.harness,
    ...(model ? { model } : {}),
    title:
      o.attempt === 1
        ? `Fix ${review.fullName}#${review.prNumber}`
        : `Fix ${review.fullName}#${review.prNumber}, try ${o.attempt}`,
    // A new run per try (an untrusted session takes no second run); the first keeps its old key.
    idempotencyKey:
      o.attempt === 1
        ? `${ctx.idempotencyKey}:github-fix`
        : `${ctx.idempotencyKey}:github-fix:${o.attempt}`,
    checkout: {
      workspaceId: o.workspaceId,
      fetchRef: `refs/pull/${review.prNumber}/head`,
      sha: review.headSha,
      mode: "edit",
      branch,
      ...(pr?.baseRef ? { baseRef: pr.baseRef } : {}),
      ...(await stackedOnOf(s, review.fullName, { prNumber: review.prNumber, baseRef: pr?.baseRef })),
    },
    profile: "untrusted",
  });
}

/** The repo's managed workspace (one per repo), made on first use. */
export const workspaceOf = (f: FixScope) =>
  f.ctx.services.get(ManagedWorkspaces).ensure(f.s.space, {
    pluginId: PLUGIN_ID,
    key: f.review.fullName,
    name: f.review.fullName,
    cloneUrl: cloneUrlOf(f.s.deps.env(), f.review.fullName),
    credentialSlot: TOKEN_SLOT,
  });

/** "Review and fix issues" with a red baseline already known for this head: what the first try gets. */
export async function firstFailures(f: FixScope): Promise<CheckFailure[]> {
  const { s, ctx, review } = f;
  const cfg = ctx.config;
  if (!resolves(cfg) || !cfg.checks.length) return [];
  const baseline = await cachedBaseline(s, {
    fullName: review.fullName,
    headSha: review.headSha,
    commands: cfg.checks,
  });
  return baseline ? baselineFailures(baseline) : [];
}

/**
 * The failing checks the try that just ended was given: what the last checked try left to fix (the
 * rows `nextAttempt` saved, less those that failed the same way before and after it, as `finish`
 * hands on), else what the first try gets. A try the guard sends back passes them on with its block.
 */
export async function failuresGiven(f: FixScope, row: GhRun): Promise<CheckFailure[]> {
  const prior = priorRows(row.checks);
  if (!prior.length) return firstFailures(f);
  const left = checksOutcome(
    prior.map((r) => ({ ...r, secondRun: null })),
    resolves(f.ctx.config),
  ).toFix.filter((r) => !failsTheSame(r));
  return failuresOf(left);
}

/**
 * The next try: the last one's checkout goes, a new edit run starts from the reviewed head with
 * the failing checks as data, and the node waits on it. Null when it cannot (paused, no budget):
 * the caller ends with what the last try gave.
 */
export async function nextAttempt(
  f: TryScope,
  // `guard`: `guardPrompt`'s block, what the last try removed that a fix may not (`fix-patch.ts`).
  o: {
    row: GhRun;
    attempt: number;
    failures: CheckFailure[];
    guard?: string;
    costUsd: number;
    ledger: Patch;
    discard: () => Promise<void>;
  },
): Promise<Result | null> {
  const { s, ctx, review } = f;
  if (await pauseOf(s, review.fullName)) return null;
  const budget = await ctx.services
    .get(Budget)
    .check(s.space, { agentId: ctx.config.agentId, estimateMicrousd: FIX_ESTIMATE_MICROUSD });
  if (!budget.ok) return null;
  await o.discard();
  const save = async (patch: Patch) => {
    const saved =
      (await updateGhRun(s.space, o.row.id, { costUsd: o.costUsd, ...o.ledger, ...patch })) ??
      (await getGhRun(s.space, o.row.id));
    if (!saved) throw new Error("The fix's ledger row is gone.");
    emitRun(s, saved);
    if (isTerminal(saved))
      await settleAnswers(
        s,
        saved,
        f.answered.map((a) => a.question.id),
      );
    if (saved.state === "escalated" || saved.state === "failed") await sayFixStop(f, saved);
    return answer(saved);
  };
  try {
    const { workspaceId } = await workspaceOf(f);
    const started = await startAttempt(f, {
      workspaceId,
      attempt: o.attempt,
      failures: o.failures,
      guard: o.guard,
    });
    return await save({
      runId: started.runId,
      sessionId: started.sessionId,
      attempts: o.attempt,
      message: `Try ${o.attempt} of ${ctx.config.attempts}: ${o.guard ? "the last try removed tests or permission checks" : `${o.failures.map((x) => `\`${x.command.slice(0, 120)}\``).join(", ")} failed with the last try`}.`,
    });
  } catch (err) {
    const e = startError(err);
    return save({ state: e.state, reason: e.reason, message: e.message, finishedAt: s.deps.now() });
  }
}
