// `github.fix` (contract §2.3, §3; design §6.9; github-autofix design §2.1). The gate, in the
// contract's order, then an untrusted Claude run on a pinned EDIT checkout of the reviewed head, on
// `agent/fix-<pr>-<sha12>` (pushed as `polvo/fix-<pr>-<sha12>`). The agent can only read and edit files there. After it ends, the host
// commits its edits as one commit with an `Auto-Run:` trailer and runs the repo's declared checks
// in the sandbox (no network, no secrets) on the reviewed head (the baseline, cached per head) and
// on the fix commit (`fix-checks.ts`, `checks.ts`). A check the fix broke sends the work back: a
// new edit run from the reviewed head with the failing output as data, up to `attempts` runs. Then the host re-reads
// the PR and publishes a stacked PR into the PR's own branch through `publishFix`, or, for a fix
// that still breaks a check, nothing (small fixes) or a draft (`all` and `answered` scopes, the
// "Review and fix issues" preset). In development mode (no sandbox), or with no checks declared,
// the PR opens as a draft that says no checks ran. With `landFixes: "own_prs"` in that preset, a
// fix whose checks are all green, on a PR the bot opened from a branch Polvo's server named
// (`polvo/*`, `agent/*`), lands on that branch as one commit instead (design §2.2, `deliver.ts`);
// everywhere else it stays a stacked PR. The `answered` scope (design §2.4) fixes the questions
// the trigger fired with, each with the owner's answer as marked data, on the PR's current head
// (`headSha`), and marks them fixed only once the fix is delivered; a round that failed asks them
// again (`settleAnswers`); one refused before it started fires again later (`deferAnswers`). The
// checkout is removed whatever happens. Every outcome is a ledger
// row; a fix row keeps the findings it acted on, so the PR's history marks only those as fixed.
//
// Cheaper tries (github-loop design §2.3–2.6): a later try runs only the commands the last one
// failed, then the rest to confirm (`runChecks`); tries stop when every command left fails exactly
// as it did with the last try; a try with only type and lint errors to fix runs on `retryModel`
// (`modelForTry`); and under `landFixes: "same_repo"` a fix that does not land opens no PR: it
// is thrown away and one comment on the PR says why (`stopWithoutPr`).
// GitHub CI (github-loop design §4.1, `fix-ci.ts`): every "Review and fix issues" try gets the
// head's failed CI jobs as marked data; the `ci` scope fixes only those, and needs CI red to start.
// Where GitHub CI checks what lands and GitHub did not start it on the head, or its workflow runs
// could not be read there, the fix waits for CI (`ci_not_run`, `ci-pause.ts`) before anything is taken.
import {
  findGhRunOfNode,
  getGhDaily,
  getGhIdentity,
  getGhPr,
  getGhRun,
  insertGhRun,
  updateGhRun,
  type GhRun,
} from "@polvo/db/github";
import { claimGhQuota, isUniqueViolation } from "@polvo/db";
import {
  Audit,
  Budget,
  ManagedWorkspaces,
  Runs,
  Sandbox,
  type NodeResult,
  type NodeRunContext,
  type WaitRef,
} from "@polvo/kernel";
import {
  githubFixBranch,
  githubFixCheckoutBranch,
  type GithubFixNodeConfig,
  type GithubFixNodeOutput,
  type GithubRunReason,
} from "@polvo/shared";

import { isGithubError, type GhPull } from "./api.js";
import {
  baselineFailures,
  cachedBaseline,
  checkFailuresPrompt,
  checksOutcome,
  failsTheSame,
  failuresOf,
  ledgerChecks,
  markEnv,
  saveBaseline,
  type CheckFailure,
} from "./checks.js";
import { isFork, PLUGIN_ID, shortError } from "./common.js";
import { TOKEN_SLOT } from "./connection.js";
import {
  actedOn,
  cannotPush,
  ciGated,
  isGreen,
  landedText,
  landing,
  NOT_LANDED_DEPENDENCIES,
  NOT_LANDED_SAME_REPO,
  resolves,
  roundsText,
  sayLanded,
  sayRoundsUsed,
  sayFixStop,
  sayStopped,
  stopPatch,
  sidePrAllowed,
} from "./deliver.js";
import { ciBlockFor, nothingToFix } from "./fix-ci.js";
import { ciPaused, sayCiPaused } from "./ci-pause.js";
import { answer, approvedFor, findingsInScope, isTerminal, startError } from "./fix-result.js";
export { findingsInScope } from "./fix-result.js";
import { cloneUrlOf } from "./env.js";
import { claimHead } from "./head-claim.js";
import { brokenWords, failedAsBefore, headCiGreen, names, priorRows, retryIndices, runChecks, stuckChecks, type Checks } from "./fix-checks.js";
export { modelForTry } from "./fix-checks.js";
import { modelForTry } from "./fix-checks.js";
import { guardFix } from "./fix-patch.js";
import { buildFixPr, buildFixReply, CI_CHECKS, DEV_MODE_CHECKS, fixCommitMessage, fixTitle, NO_CHECKS, type FixPrChecks } from "./markdown.js";
import { fixPrompt } from "./prompt.js";
import { answersFor, deferAnswers, settleAnswers, type AnsweredFinding } from "./questions.js";
import { CURSOR_REFUSED, UNTRUSTED_HARNESSES } from "./review.js";
import { emitRun, markOf, pauseOf, redactorOf, withApi, type Scope } from "./scope.js";
import { dayOf } from "./store.js";

type Ctx = NodeRunContext<GithubFixNodeConfig>;
type Result = NodeResult<GithubFixNodeOutput>;
type Patch = Parameters<typeof updateGhRun>[2];
type Ended = "fixed" | "skipped" | "escalated" | "failed";

/** What one edit run of a fix is assumed to cost when the budget is asked (micro-USD). */
export const FIX_ESTIMATE_MICROUSD = 500_000;
const CURSOR_REFUSED_FIX = CURSOR_REFUSED.replace("reviews", "fixes");

class Fix {
  constructor(
    readonly s: Scope,
    readonly ctx: Ctx,
    /** The review, with `headSha` the head this fix is made on (the config's, else the review's). */
    readonly review: GhRun,
    /** `answered` scope: the questions with their answers. */
    readonly answered: AnsweredFinding[] = [],
  ) {}

  get findings() {
    if (this.ctx.config.findings === "answered") return this.answered.map((a) => a.finding);
    return findingsInScope(this.review, this.ctx.config.findings);
  }

  /** The ledger row's fixed fields. A fork stays a fork: the schema allows it only as skipped/fork. */
  base(fromFork = this.review.fromFork) {
    const r = this.review;
    const n = this.findings.length;
    const minorScope = this.ctx.config.findings === "minor" || this.ctx.config.findings === "all";
    return {
      kind: "fix",
      source: "automation",
      harness: this.ctx.config.harness,
      fullName: r.fullName,
      prNumber: r.prNumber,
      prTitle: r.prTitle,
      prUrl: r.prUrl,
      headSha: r.headSha,
      fromFork,
      reviewRunId: r.id,
      ...{ attemptsMax: this.ctx.config.attempts, roundsMax: this.ctx.config.fixPrsPerPr },
      reviewUrl: r.reviewUrl,
      minor: minorScope ? n : 0,
      needsHuman: minorScope ? 0 : n,
      automationId: this.ctx.automation.id,
      automationRunId: this.ctx.automationRunId,
      nodeId: this.ctx.nodeId,
    };
  }

  async record(row: Parameters<typeof insertGhRun>[1]): Promise<GhRun> {
    const saved = await insertGhRun(this.s.space, row);
    emitRun(this.s, saved);
    return saved;
  }

  /** A gate refusal: one terminal row. A retry of the same node finds it again. */
  async end(state: "skipped" | "failed" | "escalated", reason: GithubRunReason, message: string, fromFork?: boolean): Promise<Result> {
    try {
      const row = await this.record({ ...this.base(fromFork), state, reason, message, finishedAt: this.s.deps.now(), ...stopPatch(this.base().needsHuman, state) });
      await this.audit("github.run.skip", row, { reason });
      if (state === "escalated") await sayFixStop(this, row);
      await deferAnswers(this.s, row, this.answered.map((a) => a.question.id));
      return answer(row);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const prior = await earlier(this.s, this.ctx);
      if (!prior) throw err;
      return answer(prior);
    }
  }

  async audit(action: string, row: GhRun, extra: Record<string, unknown> = {}): Promise<void> {
    await this.ctx.services.maybe(Audit)?.write(this.s.space, {
      actor: { kind: "automation", automationId: this.ctx.automation.id },
      action,
      target: `${row.fullName}#${row.prNumber}`,
      detail: {
        repo: row.fullName,
        pr: row.prNumber,
        sha: row.headSha,
        ledgerId: row.id,
        automationRunId: this.ctx.automationRunId,
        ...extra,
      },
    });
  }
}

/**
 * The fix of `review` on `head`. For `answered`, the config's questions on this PR in `states`:
 * `answered` at the gate, and `fixed` too once the fix took them.
 */
const fixOf = async (s: Scope, ctx: Ctx, review: GhRun, head: string, states: string[]): Promise<Fix> =>
  new Fix(s, ctx, { ...review, headSha: head.toLowerCase() }, await answersFor(s, ctx.config, review, states));

const earlier = (s: Scope, ctx: Ctx) =>
  findGhRunOfNode(s.space, { automationRunId: ctx.automationRunId, nodeId: ctx.nodeId, kind: "fix" });


/** Reads the PR, or the gate's answer for why it cannot. */
async function readPull(f: Fix): Promise<GhPull | Result> {
  const r = f.review;
  try {
    return await withApi(f.s, (api) => api.pull(r.fullName, r.prNumber));
  } catch (err) {
    if (isGithubError(err) && err.kind === "not_found")
      return f.end("skipped", "stale_head", "The pull request is gone, or the token cannot see it.");
    if (isGithubError(err) && (err.kind === "unauthorized" || err.kind === "forbidden"))
      return f.end("failed", "token_problem", err.message);
    if (err instanceof Error && err.name === "NoToken") return f.end("failed", "token_problem", err.message);
    throw err;
  }
}

/** The gate (contract §2.3, with step 0 of design §10.8), then the run. */
export async function runFix(s: Scope, ctx: Ctx): Promise<Result> {
  const prior = await earlier(s, ctx);
  if (prior) {
    if (prior.runId || isTerminal(prior)) return answer(prior);
    const row = (await updateGhRun(s.space, prior.id, { state: "failed", reason: "checkout_failed", message: "The fix was interrupted before it started.", finishedAt: s.deps.now() })) ?? prior;
    emitRun(s, row);
    return answer(row);
  }
  const review = await getGhRun(s.space, ctx.config.reviewId);
  if (!review || review.kind !== "review")
    return { status: "failed", error: "That review is not in the ledger.", reason: "error" };
  const cfg = ctx.config;
  const f = await fixOf(s, ctx, review, cfg.headSha ?? review.headSha, ["answered"]);

  if (!UNTRUSTED_HARNESSES.includes(cfg.harness)) return f.end("failed", "harness_error", CURSOR_REFUSED_FIX);
  if (await pauseOf(s, review.fullName)) return f.end("skipped", "paused", "GitHub runs are paused.");
  if (review.fromFork) return f.end("skipped", "fork", "This PR comes from a fork, so it gets a review only.");
  // GitHub CI checks what lands and did not run on this head, or cannot be read there: the fix
  // waits, nothing taken (`ci-pause.ts`).
  const pause = resolves(cfg) ? await ciPaused(s, cfg, f.review, ctx.log) : null;
  if (pause) return f.end("skipped", "ci_not_run", pause.text).finally(() => sayCiPaused(s, ctx.log, f.review, pause));
  if (cfg.findings === "approved" && !(await approvedFor(ctx, review)))
    return f.end("skipped", "nothing_to_fix", "Nothing was approved for a fix on this review.");
  const nothing = await nothingToFix(f);
  if (nothing) return f.end("skipped", "nothing_to_fix", nothing);

  const read = await readPull(f);
  if (!("number" in read)) return read;
  const pull = read;
  if (isFork(pull)) return f.end("skipped", "fork", "This PR comes from a fork, so it gets a review only.", true);
  if (pull.state !== "open" || pull.head.sha.toLowerCase() !== f.review.headSha)
    return f.end("skipped", "stale_head", "The pull request moved on after the review; the fix waits for the next one.");

  const day = dayOf(s.deps.now(), s.space.timezone);
  const { pr, daily } = {
    pr: await getGhPr(s.space, review.fullName, review.prNumber),
    daily: await getGhDaily(s.space, review.fullName, day),
  };
  if ((pr?.fixPrs ?? 0) >= cfg.fixPrsPerPr)
    return resolves(cfg) ? roundsUsed(f) : f.end("skipped", "pr_cap", `This pull request had its ${cfg.fixPrsPerPr} fix runs.`);
  if (daily.fixes >= cfg.fixesPerDay)
    return f.end("skipped", "daily_cap", `Today's ${cfg.fixesPerDay} fix runs for this repo are used. More tomorrow.`);

  let target: { repoDefault: string; protected: boolean };
  try {
    const repo = await withApi(s, (api) => api.repo(review.fullName));
    if (await cannotPush(s, repo))
      return f.end("failed", "token_problem", "The token can't push to this repository. On GitHub, give it Contents: Read and write.");
    const branch = await withApi(s, (api) => api.branch(review.fullName, pull.head.ref));
    target = { repoDefault: repo.default_branch, protected: branch.protected };
  } catch (err) {
    if (isGithubError(err) && (err.kind === "unauthorized" || err.kind === "forbidden"))
      return f.end("failed", "token_problem", err.message);
    throw err;
  }
  if (pull.head.ref === target.repoDefault || target.protected)
    return f.end(
      "escalated",
      "fix_refused",
      `[auto-fix] opens fix PRs only into a pull request's own working branch, and ${pull.head.ref} is ${pull.head.ref === target.repoDefault ? "the default" : "a protected"} branch.`,
    );

  // `noChecks: "refuse"`: no fix without checks, except in development mode, where none ever run.
  const ready = ctx.services.maybe(Sandbox)?.available();
  const devMode = ready !== undefined && !ready.ok && ready.kind === "development";
  if (cfg.checks.length === 0 && cfg.noChecks === "refuse" && !devMode && !(resolves(cfg) && (await ciGated(s, cfg, review.fullName))))
    return f.end("escalated", "checks_failed", "This automation fixes only with checks, and the repo declares none. Add them on the GitHub screen.");

  const budget = await ctx.services.get(Budget).check(s.space, { agentId: cfg.agentId, estimateMicrousd: FIX_ESTIMATE_MICROUSD });
  if (!budget.ok) return f.end("skipped", "budget", "The budget for this agent or the space is used up.");
  return launch(f);
}

/** The edit run of try `attempt` (1-based), on a fresh pinned checkout of the reviewed head. */
async function startAttempt(f: Fix, o: { workspaceId: string; attempt: number; failures: CheckFailure[]; guard?: string }) {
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
    ...(f.answered.length ? { answers: f.answered.map((a) => ({ askedOn: a.askedOn, comments: a.comments })) } : {}),
  });
  const model = modelForTry(cfg, o.attempt, o.failures);
  return ctx.services.get(Runs).start(s.space, {
    agentId: cfg.agentId,
    prompt,
    origin: { kind: "automation", automationId: ctx.automation.id, automationRunId: ctx.automationRunId, nodeId: ctx.nodeId },
    harness: cfg.harness,
    ...(model ? { model } : {}),
    title: o.attempt === 1 ? `Fix ${review.fullName}#${review.prNumber}` : `Fix ${review.fullName}#${review.prNumber}, try ${o.attempt}`,
    // A new run per try (an untrusted session takes no second run); the first keeps its old key.
    idempotencyKey: o.attempt === 1 ? `${ctx.idempotencyKey}:github-fix` : `${ctx.idempotencyKey}:github-fix:${o.attempt}`,
    checkout: {
      workspaceId: o.workspaceId,
      fetchRef: `refs/pull/${review.prNumber}/head`,
      sha: review.headSha,
      mode: "edit",
      branch,
      ...(pr?.baseRef ? { baseRef: pr.baseRef } : {}),
    },
    profile: "untrusted",
  });
}


/** The repo's managed workspace (one per repo), made on first use. */
const workspaceOf = (f: Fix) =>
  f.ctx.services.get(ManagedWorkspaces).ensure(f.s.space, {
    pluginId: PLUGIN_ID,
    key: f.review.fullName,
    name: f.review.fullName,
    cloneUrl: cloneUrlOf(f.s.deps.env(), f.review.fullName),
    credentialSlot: TOKEN_SLOT,
  });

/** Claims the node's row, takes the quota in one transaction, pins the edit checkout, starts the run. */
async function launch(f: Fix): Promise<Result> {
  const { s, ctx, review } = f;
  const cfg = ctx.config;
  const branch = githubFixBranch(review.prNumber, review.headSha);
  let row: GhRun | null = null;
  try {
    // Never beside a base sync of the same head (`head-claim.ts`): one of the two would be wasted.
    const claim = await claimHead(s, { repo: review.fullName, prNumber: review.prNumber, headSha: review.headSha, kind: "fix" }, () =>
      f.record({ ...f.base(), state: "queued", fixBranch: branch, findings: actedOn(review, f.findings) }),
    );
    if ("claimed" in claim) row = claim.claimed;
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const prior = await earlier(s, ctx);
    if (!prior) throw err;
    return answer(prior);
  }
  if (!row) return f.end("skipped", "stale_head", SYNC_ON_HEAD);
  let took = false;
  const settle = async (state: Ended, reason: GithubRunReason | null, message: string, patch: Patch = {}) => {
    const done = (await updateGhRun(s.space, row.id, { state, reason, message, finishedAt: s.deps.now(), ...stopPatch(f.base().needsHuman, state), ...patch })) ?? (await getGhRun(s.space, row.id));
    if (!done) throw new Error("The fix's ledger row is gone.");
    emitRun(s, done);
    if (state === "escalated" || (took && state === "failed")) await sayFixStop(f, done);
    // A round that was taken gives its answers back; a refused quota puts them off (`deferAnswers`).
    await (took ? settleAnswers : deferAnswers)(s, done, f.answered.map((a) => a.question.id));
    return answer(done);
  };
  const refused = await claimGhQuota(s.space, {
    fullName: review.fullName,
    prNumber: review.prNumber,
    day: dayOf(s.deps.now(), s.space.timezone),
    kind: "fix",
    perDay: cfg.fixesPerDay,
    perPr: cfg.fixPrsPerPr,
  });
  // "Review and fix issues" at its rounds: the loop stops here, and says what is left, once.
  if (refused === "pr_cap" && resolves(cfg))
    return settle("skipped", "rounds_used", roundsText(f)).finally(() => sayRoundsUsed(f, row.id));
  if (refused)
    return settle(
      "skipped",
      refused,
      refused === "daily_cap"
        ? `Today's ${cfg.fixesPerDay} fix runs for this repo are used. More tomorrow.`
        : `This pull request had its ${cfg.fixPrsPerPr} fix runs.`,
    );

  took = true;
  let workspaceId: string;
  try {
    ({ workspaceId } = await workspaceOf(f));
  } catch (err) {
    return settle("failed", "checkout_failed", `The repository could not be prepared: ${shortError(err)}`);
  }
  try {
    const started = await startAttempt(f, { workspaceId, attempt: 1, failures: await firstFailures(f) });
    const running = (await updateGhRun(s.space, row.id, { state: "running", runId: started.runId, sessionId: started.sessionId, startedAt: s.deps.now(), attempts: 1 })) ?? row;
    emitRun(s, running);
    return answer(running);
  } catch (err) {
    const e = startError(err);
    return settle(e.state, e.reason, e.message);
  }
}

/** "Review and fix issues" with a red baseline already known for this head: what the first try gets. */
async function firstFailures(f: Fix): Promise<CheckFailure[]> {
  const { s, ctx, review } = f;
  const cfg = ctx.config;
  if (!resolves(cfg) || !cfg.checks.length) return [];
  const baseline = await cachedBaseline(s, { fullName: review.fullName, headSha: review.headSha, commands: cfg.checks });
  return baseline ? baselineFailures(baseline) : [];
}

/**
 * The failing checks the try that just ended was given: what the last checked try left to fix (the
 * rows `nextAttempt` saved, less those that failed the same way before and after it, as `finish`
 * hands on), else what the first try gets. A try the guard sends back passes them on with its block.
 */
async function failuresGiven(f: Fix, row: GhRun): Promise<CheckFailure[]> {
  const prior = priorRows(row.checks);
  if (!prior.length) return firstFailures(f);
  const left = checksOutcome(prior.map((r) => ({ ...r, secondRun: null })), resolves(f.ctx.config)).toFix.filter((r) => !failsTheSame(r));
  return failuresOf(left);
}

/** After the run: commit, checks, re-pin, publish. `waiting` while the run is still going. */
export async function resumeFix(s: Scope, ctx: Ctx, wait: WaitRef): Promise<Result> {
  if (wait.kind !== "run") return { status: "failed", error: `cannot resume from a ${wait.kind} wait`, reason: "error" };
  const row = await earlier(s, ctx);
  if (!row) return { status: "failed", error: "The fix's ledger row is gone.", reason: "error" };
  if (isTerminal(row) || !row.runId) return answer(row);
  const review = await getGhRun(s.space, row.reviewRunId ?? ctx.config.reviewId);
  if (!review) return { status: "failed", error: "That review is not in the ledger.", reason: "error" };
  const outcome = await ctx.services.get(Runs).wait(s.space, row.runId, { timeoutMs: 0 });
  if (!outcome) return answer(row);
  return finish(await fixOf(s, ctx, review, row.headSha, ["answered", "fixed"]), row, outcome);
}

async function finish(
  f: Fix,
  row: GhRun,
  outcome: { state: string; endReason: string | null; costMicrousd: number },
): Promise<Result> {
  const { s, ctx, review } = f;
  const cfg = ctx.config;
  const managed = ctx.services.get(ManagedWorkspaces);
  const sessionId = row.sessionId!;
  const attempt = Math.max(1, row.attempts);
  // Every try's run is paid for: the row carries the earlier ones.
  const costUsd = (row.costUsd ?? 0) + outcome.costMicrousd / 1e6;
  const discard = () =>
    managed.discardFix(s.space, { pluginId: PLUGIN_ID, sessionId }).catch((err: unknown) => {
      ctx.log.warn({ err, repo: review.fullName, pr: review.prNumber, sessionId }, "github: could not remove a fix checkout");
    });
  const settle = async (state: Ended, reason: GithubRunReason | null, message: string, patch: Patch = {}) => {
    await discard();
    const done = (await updateGhRun(s.space, row.id, { state, reason, message, costUsd, finishedAt: s.deps.now(), ...stopPatch(f.base().needsHuman, state), ...patch })) ??
      (await getGhRun(s.space, row.id));
    if (!done) throw new Error("The fix's ledger row is gone.");
    emitRun(s, done);
    if (state !== "fixed") await f.audit("github.run.skip", done, { reason });
    if (state === "escalated" || state === "failed") await sayFixStop(f, done);
    await settleAnswers(s, done, f.answered.map((a) => a.question.id));
    return answer(done);
  };

  if (outcome.state !== "succeeded")
    return settle("failed", "harness_error", `The fix run ended ${outcome.state}${outcome.endReason ? ` (${outcome.endReason})` : ""}.`);
  if (await pauseOf(s, review.fullName)) return settle("skipped", "paused", "Paused before the fix was published.");

  // 1. Commit: the agent cannot, the host does, as the bot when it is known (contract §3.3).
  let committed: { sha: string | null };
  try {
    const identity = await getGhIdentity(s.space);
    committed = await managed.commitFix(s.space, {
      pluginId: PLUGIN_ID,
      sessionId,
      // The mark binds the trailer to this install, this run and the reviewed head (R-05).
      message: fixCommitMessage(review.prNumber, row.id, markOf(s, { repo: review.fullName, ledgerId: row.id, parentSha: review.headSha })),
      ...(identity?.userId && identity.login
        ? { author: { name: identity.login, email: `${identity.userId}+${identity.login}@users.noreply.github.com` } }
        : {}),
    });
  } catch (err) {
    return settle("escalated", "fix_refused", `The fix could not be committed: ${shortError(err)}`);
  }
  if (!committed.sha) return settle("escalated", "fix_refused", "The Fixer changed nothing, so there is nothing to publish.");

  // 1b. The guard (`fix-patch.ts`): before the checks, what the fix commit removed that it may not.
  // The next try gets the guard's block and the failing checks this try was given: it must still
  // fix them, without removing them.
  const guard = await guardFix(f, {
    ledgerId: row.id,
    sessionId,
    attempt,
    retry: async (block) => nextAttempt(f, { row, attempt: attempt + 1, failures: await failuresGiven(f, row), guard: block, costUsd, ledger: {}, discard }),
  });
  if (guard.kind === "retried") return guard.result;
  if (guard.kind === "stop") return settle("escalated", "fix_refused", guard.message, { attempts: attempt });

  // 2. Checks, in the sandbox: the baseline, then the fix commit; none in development mode. A
  // later try runs what the last one left failing first (design §2.4). With `checksMode: "ci"`
  // none: the fix lands and GitHub CI on the pull request is the gate; red CI is the next round.
  const resolve = resolves(cfg);
  const prior = attempt >= 2 ? priorRows(row.checks) : [];
  const ci = resolve && (await ciGated(s, cfg, review.fullName));
  const only = attempt >= 2 ? retryIndices(prior, cfg.checks, resolve) : undefined;
  const checks: Checks | { kind: "ci" } = ci ? { kind: "ci" } : await runChecks(f, sessionId, committed.sha, only);
  if (checks.kind === "failed") return settle("escalated", "checks_failed", checks.message, { attempts: attempt });
  // A check red in the sandbox on the head while GitHub's CI is green there fails only here.
  const rows =
    checks.kind === "ran" ? markEnv(checks.rows, checks.rows.some((r) => r.verdict === "already_failing") && (await headCiGreen(f))) : [];
  const verdict = checks.kind === "ran" ? checksOutcome(rows, resolve) : null;
  const ledger = checks.kind === "ran" ? { checks: ledgerChecks(rows) } : {};

  // 3. A check the fix broke (or, for "Review and fix issues", one still failing): another try.
  // One that failed the same way before and after a try is not handed on again: most often it
  // cannot run here at all, and no edit makes it pass. Nor is anything when every command left
  // failed exactly as it did with the last try (design §2.3).
  const stuck = verdict ? stuckChecks(verdict.alreadyFailing) : [];
  const toFix = verdict ? verdict.toFix.filter((r) => !stuck.includes(r)) : [];
  const repeated = toFix.length > 0 && toFix.every((r) => failedAsBefore(r, prior));
  if (toFix.length && attempt < cfg.attempts && !repeated) {
    const next = await nextAttempt(f, { row, attempt: attempt + 1, failures: failuresOf(toFix), costUsd, ledger, discard });
    if (next) return next;
  }
  const brokenRows = verdict ? [...verdict.broken, ...verdict.regressed] : [];
  const brokenAfterTries = brokenRows.length > 0;
  const tries = `${attempt} ${attempt === 1 ? "try" : "tries"}`;
  const brokenText = brokenAfterTries ? `${brokenWords(verdict!, true)}, after ${tries}` : "";
  const repeatStop = repeated && attempt < cfg.attempts;
  const repeatText = repeatStop
    ? ` ${names(toFix)} failed the same way twice; stopped after try ${attempt} of ${cfg.attempts}.`
    : "";
  const envText = verdict?.env.length
    ? ` ${names(verdict.env)} ${verdict.env.length === 1 ? "fails" : "fail"} only in the fixer's sandbox (GitHub's CI is green on this head), so ${verdict.env.length === 1 ? "it was" : "they were"} not held against the fix.`
    : "";
  if (brokenAfterTries && !resolve)
    return settle("escalated", "attempts_used", `${brokenText}; nothing was pushed.${repeatText}`, { attempts: attempt, ...ledger });

  // 4. Re-pin: the PR must still point at the reviewed head.
  let pull: GhPull;
  try {
    pull = await withApi(s, (api) => api.pull(review.fullName, review.prNumber));
  } catch (err) {
    if (isGithubError(err) && (err.kind === "unauthorized" || err.kind === "forbidden"))
      return settle("failed", "token_problem", err.message);
    if (isGithubError(err) && err.kind === "not_found")
      return settle("skipped", "stale_head", "The pull request is gone; the fix was thrown away.");
    return settle("failed", "push_failed", `The pull request could not be read before publishing: ${shortError(err)}`);
  }
  if (isFork(pull)) return settle("skipped", "stale_head", "The pull request changed hands; the fix was thrown away.");
  if (pull.state !== "open" || pull.head.sha.toLowerCase() !== review.headSha)
    return settle("skipped", "stale_head", "The pull request moved on while the fix ran; the fix was thrown away.");

  // 5. Deliver. Landing first (design §2.2): only "Review and fix issues" with `landFixes` on, all
  // checks green, the bot's own PR on a branch Polvo's server named; anything else is a stacked
  // PR into the PR's own branch (G8), a draft when no check ran or a broken check stayed broken.
  let land = await landing(f, pull, ci || (checks.kind === "ran" && isGreen(rows)));
  if (land.kind === "refuse") return settle("escalated", "fix_refused", land.message, { attempts: attempt, ...ledger });
  /** Set when the engine would not land the fix (review M3) and it went out as a stacked PR. */
  let notLanded: string | null = null;
  const draft = checks.kind !== "ran" || brokenAfterTries;
  const prChecks: FixPrChecks =
    checks.kind === "ran" ? { kind: "ran", rows, tries: attempt, brokenAfterTries } : { kind: checks.kind };
  const bodyOf = (o: { landed?: { sha: string; branch: string; opened: boolean }; stopped?: string } = {}) =>
    buildFixPr({
      prNumber: review.prNumber,
      reviewUrl: review.reviewUrl,
      findings: f.findings,
      checks: prChecks,
      ledgerId: row.id,
      redact: redactorOf(ctx.services),
      ...o,
    });
  const already = verdict?.alreadyFailing ?? [];
  const stuckText = stuck.length
    ? ` ${names(stuck)} failed the same way before and after the fix, so ${stuck.length === 1 ? "it was" : "they were"} not tried again: the check environment looks broken (${stuck.length === 1 ? "it" : "they"} may not be able to run in the sandbox).`
    : "";
  // `landFixes: "same_repo"`: a fix that does not land opens no side PR (design §2.6). It is
  // thrown away, and one comment on the pull request says why.
  const stopWithoutPr = async (reason: GithubRunReason, why: string) => {
    await sayStopped(f, row.id, bodyOf({ stopped: why }));
    return settle("escalated", reason, `${why} Nothing was pushed.`, { attempts: attempt, ...ledger });
  };
  if (land.kind === "stacked" && !sidePrAllowed(cfg)) {
    const unchecked = checks.kind === "dev_mode" ? DEV_MODE_CHECKS : checks.kind === "ci" ? "its branch could not be read before landing." : NO_CHECKS;
    if (checks.kind !== "ran") return stopWithoutPr("checks_failed", `The fix was not added to ${pull.head.ref}: ${unchecked}`);
    // Posted on GitHub: host words only, never a test name read from the output.
    if (brokenAfterTries) return stopWithoutPr("attempts_used", `${capitalize(brokenWords(verdict!, false))}, after ${tries}.${repeatText}`);
    if (already.length && resolve)
      return stopWithoutPr("checks_baseline_red", `Already failing before this fix, and still after ${tries}: ${names(already)}.${stuckText}${repeatText}`);
    return stopWithoutPr("fix_refused", `The fix could not be added to ${pull.head.ref}.`);
  }
  const publish = () =>
    managed.publishFix(s.space, {
      sessionId,
      base: pull.head.ref,
      title: fixTitle(review.prNumber),
      body: land.kind === "land" ? "" : bodyOf(),
      expectHeadSha: review.headSha,
      ...(land.kind === "land" ? { mode: "land" as const, defaultBranch: land.defaultBranch, ...(land.anyBranch ? { anyBranch: true } : {}) } : draft ? { draft: true } : {}),
    });
  let published: { prUrl: string | null; prNumber: number | null; pushedSha: string } | null = null;
  try {
    try {
      published = await publish();
    } catch (err) {
      // A dependency or lockfile change never lands (review M3): it goes out as a stacked PR the
      // owner merges, which is the gate landing would skip; under `same_repo`, nowhere.
      if (land.kind !== "land" || (err as { detail?: { reason?: string } }).detail?.reason !== "dependencies") throw err;
      if (sidePrAllowed(cfg)) {
        notLanded = NOT_LANDED_DEPENDENCIES;
        land = { kind: "stacked" };
        published = await publish();
      }
    }
  } catch (err) {
    const e = err as { code?: string; detail?: { reason?: string } };
    if (e.detail?.reason === "head_moved")
      return settle("skipped", "stale_head", "The pull request moved on while the fix ran; the fix was thrown away.");
    // A landing push can error after the remote took the commit (a lost response, a timeout, a failed
    // read-back). The branch says which it was: when its head is the fix commit, the fix landed. The
    // branch ref is read, not the pull request, whose head GitHub updates some time after a push.
    const reached =
      land.kind === "land" && committed.sha
        ? await withApi(s, (api) => api.branchHead(review.fullName, pull.head.ref)).then(
            (head) => (head?.toLowerCase() === committed.sha!.toLowerCase() ? committed.sha : null),
            (readErr: unknown) => {
              ctx.log.warn({ err: readErr, repo: review.fullName, pr: review.prNumber }, "github: could not read the branch after the landing push errored");
              return null;
            },
          )
        : null;
    if (reached) {
      ctx.log.warn({ err, repo: review.fullName, pr: review.prNumber, sha: reached }, "github: the landing push errored after the remote accepted it");
      published = { prUrl: null, prNumber: null, pushedSha: reached };
    } else {
      if (e.code === "refused") return settle("escalated", "fix_refused", shortError(err));
      return settle("failed", "push_failed", shortError(err));
    }
  }
  if (!published) return stopWithoutPr("fix_refused", NOT_LANDED_SAME_REPO);
  if (land.kind === "land") {
    await f.audit("github.fix.land", row, { branch: pull.head.ref, pushedSha: published.pushedSha });
    // The landed commit is the one the checks ran on: they are its head's checks (ready, review m2),
    // and the next fix's baseline.
    if (checks.kind === "ran")
      await saveBaseline(s, {
        fullName: review.fullName,
        headSha: published.pushedSha.toLowerCase(),
        commands: ctx.config.checks,
        results: checks.rows.map((r) => r.secondRun ?? r.fix),
      }).catch((err: unknown) =>
        ctx.log.warn({ err, repo: review.fullName, pr: review.prNumber, sha: published.pushedSha }, "github: could not record the landed head's checks"),
      );
    await sayLanded(f, bodyOf({ landed: { sha: published.pushedSha, branch: pull.head.ref, opened: land.opened } }));
    const repaired = names(rows.filter((r) => r.verdict === "repaired"));
    return settle("fixed", null, `${landedText(published.pushedSha, pull.head.ref, repaired, ci)}${envText}`, {
      attempts: attempt,
      delivered: "landed",
      ...ledger,
    });
  }
  await f.audit("github.fix.push", row, { branch: row.fixBranch, pushedSha: published.pushedSha });
  if (published.prUrl) await f.audit("github.fix.pr", row, { fixPr: published.prUrl, draft });
  await withApi(s, (api) =>
    api.comment(review.fullName, review.prNumber, buildFixReply({ fixPrNumber: published.prNumber, draft, ledgerId: row.id })),
  ).catch((err: unknown) => ctx.log.warn({ err, repo: review.fullName, pr: review.prNumber }, "github: could not link the fix PR on the review"));
  const opened = `${published.prUrl
    ? `Opened ${draft ? "a draft " : ""}fix PR${published.prNumber ? ` #${published.prNumber}` : ""}.`
    : `Pushed ${row.fixBranch ?? "the fix branch"}; the pull request could not be opened.`}${notLanded ? ` ${notLanded}` : ""}`;
  const patch: Patch = { fixPrUrl: published.prUrl, attempts: attempt, delivered: draft ? "draft" : "stacked", ...ledger };
  if (checks.kind === "dev_mode") return settle("fixed", null, `${opened} ${DEV_MODE_CHECKS}`, patch);
  if (checks.kind === "none") return settle("fixed", null, `${opened} ${NO_CHECKS}`, patch);
  if (checks.kind === "ci") return settle("fixed", null, `${opened} ${CI_CHECKS}`, patch);
  if (brokenAfterTries) return settle("escalated", "attempts_used", `${opened} ${capitalize(brokenText)}.${repeatText}`, patch);
  if (already.length && resolve)
    return settle(
      "escalated",
      "checks_baseline_red",
      `${opened} Already failing before this fix, and still after ${tries}: ${names(already)}.${stuckText}${repeatText}`,
      patch,
    );
  if (already.length) return settle("fixed", null, `${opened} Already failing before this fix: ${names(already)}.${envText}`, patch);
  return settle("fixed", null, `${opened} Its checks passed.${envText}`, patch);
}

/** A base sync of the head is queued or running: the fix does not start beside it. */
export const SYNC_ON_HEAD = "A base sync of this head is running; the fix waits for the head it leaves.";

/** The fix gate at `fixPrsPerPr` for "Review and fix issues": the loop stops, and says so once. */
async function roundsUsed(f: Fix): Promise<Result> {
  const out = await f.end("skipped", "rounds_used", roundsText(f));
  if (out.status === "succeeded") await sayRoundsUsed(f, out.output.fixId);
  return out;
}

const capitalize = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * The next try: the last one's checkout goes, a new edit run starts from the reviewed head with
 * the failing checks as data, and the node waits on it. Null when it cannot (paused, no budget):
 * the caller ends with what the last try gave.
 */
async function nextAttempt(
  f: Fix,
  // `guard`: `guardPrompt`'s block, what the last try removed that a fix may not (`fix-patch.ts`).
  o: { row: GhRun; attempt: number; failures: CheckFailure[]; guard?: string; costUsd: number; ledger: Patch; discard: () => Promise<void> },
): Promise<Result | null> {
  const { s, ctx, review } = f;
  if (await pauseOf(s, review.fullName)) return null;
  const budget = await ctx.services.get(Budget).check(s.space, { agentId: ctx.config.agentId, estimateMicrousd: FIX_ESTIMATE_MICROUSD });
  if (!budget.ok) return null;
  await o.discard();
  const save = async (patch: Patch) => {
    const saved = (await updateGhRun(s.space, o.row.id, { costUsd: o.costUsd, ...o.ledger, ...patch })) ?? (await getGhRun(s.space, o.row.id));
    if (!saved) throw new Error("The fix's ledger row is gone.");
    emitRun(s, saved);
    if (isTerminal(saved)) await settleAnswers(s, saved, f.answered.map((a) => a.question.id));
    if (saved.state === "escalated" || saved.state === "failed") await sayFixStop(f, saved);
    return answer(saved);
  };
  try {
    const { workspaceId } = await workspaceOf(f);
    const started = await startAttempt(f, { workspaceId, attempt: o.attempt, failures: o.failures, guard: o.guard });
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

