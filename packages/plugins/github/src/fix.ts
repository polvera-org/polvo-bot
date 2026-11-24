// `github.fix` (contract §2.3, §3; design §6.9; github-autofix design §2.1). The gate, in the
// contract's order, then an untrusted Claude run on a pinned EDIT checkout of the reviewed head, on
// `agent/fix-<pr>-<sha12>` (pushed as `polvo/fix-<pr>-<sha12>`). The agent can only read and edit files there. After it ends, the host
// commits its edits as one commit with a `Polvo-Run:` trailer and runs the repo's declared checks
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
import {
  findGhRunOfNode,
  getGhDaily,
  getGhIdentity,
  getGhPr,
  getGhRun,
  insertGhRun,
  takeGhQuota,
  updateGhRun,
  type GhRun,
} from "@polvo/db/github";
import { isUniqueViolation } from "@polvo/db";
import {
  Approvals,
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
  githubFindingsSchema,
  githubFixBranch,
  githubFixCheckoutBranch,
  type GithubFinding,
  type GithubFixNodeConfig,
  type GithubFixNodeOutput,
  type GithubRunReason,
} from "@polvo/shared";

import { isGithubError, type GhPull } from "./api.js";
import {
  baselineFailures,
  cachedBaseline,
  checkFailuresPrompt,
  checkResultSchema,
  checksOutcome,
  failuresOf,
  failsTheSame,
  ledgerChecks,
  markEnv,
  mechanicalOnly,
  sameFailure,
  saveBaseline,
  stepName,
  type CheckFailure,
  type CheckRow,
} from "./checks.js";
import { TOKEN_SLOT } from "./connection.js";
import {
  actedOn,
  cannotPush,
  isGreen,
  landedText,
  landing,
  resolves,
  roundsText,
  sayLanded,
  sayRoundsUsed,
  sayStopped,
  sidePrAllowed,
} from "./deliver.js";
import { cloneUrlOf } from "./env.js";
import { runChecks } from "./fix-checks.js";
import { buildFixPr, buildFixReply, DEV_MODE_CHECKS, fixCommitMessage, fixTitle, NO_CHECKS, type FixPrChecks } from "./markdown.js";
import { fixPrompt } from "./prompt.js";
import { answersFor, deferAnswers, settleAnswers, type AnsweredFinding } from "./questions.js";
import { CURSOR_REFUSED, errorText, isFork, PLUGIN_ID, UNTRUSTED_HARNESSES } from "./review.js";
import { emitRun, markOf, pauseOf, redactorOf, withApi, type Scope } from "./scope.js";
import { dayOf } from "./store.js";

type Ctx = NodeRunContext<GithubFixNodeConfig>;
type Result = NodeResult<GithubFixNodeOutput>;
type Patch = Parameters<typeof updateGhRun>[2];
type Ended = "fixed" | "skipped" | "escalated" | "failed";

/** What one edit run of a fix is assumed to cost when the budget is asked (micro-USD). */
export const FIX_ESTIMATE_MICROUSD = 500_000;
const CURSOR_REFUSED_FIX = CURSOR_REFUSED.replace("reviews", "fixes");

/** The findings a fix of this scope would act on. `all`: every finding that is not a question. */
export function findingsInScope(review: GhRun, scope: GithubFixNodeConfig["findings"]): GithubFinding[] {
  const parsed = githubFindingsSchema.safeParse(review.findings);
  if (!parsed.success) return [];
  const severities: GithubFinding["severity"][] =
    scope === "minor" ? ["minor"] : scope === "all" ? ["minor", "major"] : ["needs_human"];
  return parsed.data.findings.filter((f) => severities.includes(f.severity));
}

const isTerminal = (r: GhRun) => !["queued", "running"].includes(r.state);

/** The node's answer for a ledger row. */
function answer(row: GhRun): Result {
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
      reviewUrl: r.reviewUrl,
      minor: minorScope ? n : 0,
      needsHuman: minorScope ? 0 : n,
      automationId: this.ctx.automation.id,
      automationRunId: this.ctx.automationRunId,
      nodeId: this.ctx.nodeId,
    };
  }

  async record(row: Parameters<typeof insertGhRun>[1]): Promise<GhRun> {
    const saved = await this.s.deps.store.run(this.s.space, (db) => insertGhRun(db, row));
    emitRun(this.s, saved);
    return saved;
  }

  /** A gate refusal: one terminal row. A retry of the same node finds it again. */
  async end(state: "skipped" | "failed" | "escalated", reason: GithubRunReason, message: string, fromFork?: boolean): Promise<Result> {
    try {
      const row = await this.record({ ...this.base(fromFork), state, reason, message, finishedAt: this.s.deps.now() });
      await this.audit("github.run.skip", row, { reason });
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
  s.deps.store.run(s.space, (db) =>
    findGhRunOfNode(db, { automationRunId: ctx.automationRunId, nodeId: ctx.nodeId, kind: "fix" }),
  );

/** `findings: "approved"`: the review's escalation was approved, for this review. */
async function approvedFor(ctx: Ctx, review: GhRun): Promise<boolean> {
  if (!review.approvalId) return false;
  const approval = await ctx.services
    .get(Approvals)
    .get(ctx.space, review.approvalId)
    .catch(() => null);
  if (!approval || approval.status !== "approved") return false;
  const binding = approval.binding as { reviewId?: unknown; headSha?: unknown } | null;
  return binding?.reviewId === review.id && binding.headSha === review.headSha;
}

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
    const row = await s.deps.store.run(s.space, async (db) =>
      (await updateGhRun(db, prior.id, { state: "failed", reason: "checkout_failed", message: "The fix was interrupted before it started.", finishedAt: s.deps.now() })) ?? prior,
    );
    emitRun(s, row);
    return answer(row);
  }
  const review = await s.deps.store.run(s.space, (db) => getGhRun(db, ctx.config.reviewId));
  if (!review || review.kind !== "review")
    return { status: "failed", error: "That review is not in the ledger.", reason: "error" };
  const cfg = ctx.config;
  const f = await fixOf(s, ctx, review, cfg.headSha ?? review.headSha, ["answered"]);

  if (!UNTRUSTED_HARNESSES.includes(cfg.harness)) return f.end("failed", "harness_error", CURSOR_REFUSED_FIX);
  if (await pauseOf(s, review.fullName)) return f.end("skipped", "paused", "GitHub runs are paused.");
  if (review.fromFork) return f.end("skipped", "fork", "This PR comes from a fork, so it gets a review only.");
  if (cfg.findings === "approved" && !(await approvedFor(ctx, review)))
    return f.end("skipped", "nothing_to_fix", "Nothing was approved for a fix on this review.");
  if (f.findings.length === 0) return f.end("skipped", "nothing_to_fix", "Nothing to fix.");

  const read = await readPull(f);
  if (!("number" in read)) return read;
  const pull = read;
  if (isFork(pull)) return f.end("skipped", "fork", "This PR comes from a fork, so it gets a review only.", true);
  if (pull.state !== "open" || pull.head.sha.toLowerCase() !== f.review.headSha)
    return f.end("skipped", "stale_head", "The pull request moved on after the review; the fix waits for the next one.");

  const day = dayOf(s.deps.now(), s.space.timezone);
  const { pr, daily } = await s.deps.store.run(s.space, async (db) => ({
    pr: await getGhPr(db, review.fullName, review.prNumber),
    daily: await getGhDaily(db, review.fullName, day),
  }));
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
      `polvo opens fix PRs only into a pull request's own working branch, and ${pull.head.ref} is ${pull.head.ref === target.repoDefault ? "the default" : "a protected"} branch.`,
    );

  // `noChecks: "refuse"`: no fix without checks, except in development mode, where none ever run.
  const ready = ctx.services.maybe(Sandbox)?.available();
  const devMode = ready !== undefined && !ready.ok && ready.kind === "development";
  if (cfg.checks.length === 0 && cfg.noChecks === "refuse" && !devMode)
    return f.end("escalated", "checks_failed", "This automation fixes only with checks, and the repo declares none. Add them on the GitHub screen.");

  const budget = await ctx.services.get(Budget).check(s.space, { agentId: cfg.agentId, estimateMicrousd: FIX_ESTIMATE_MICROUSD });
  if (!budget.ok) return f.end("skipped", "budget", "The budget for this agent or the space is used up.");
  return launch(f);
}

/**
 * The model of try `attempt` (design §2.5): `retryModel` for a later try whose failures are all
 * type or lint errors (`mechanicalOnly`), when it is set; else `model` (absent: the agent's).
 */
export function modelForTry(
  cfg: Pick<GithubFixNodeConfig, "model" | "retryModel">,
  attempt: number,
  failures: readonly Pick<CheckFailure, "failing">[],
): string | undefined {
  if (attempt >= 2 && cfg.retryModel && failures.length && failures.every((x) => mechanicalOnly(x.failing))) return cfg.retryModel;
  return cfg.model;
}

/** The edit run of try `attempt` (1-based), on a fresh pinned checkout of the reviewed head. */
async function startAttempt(f: Fix, o: { workspaceId: string; attempt: number; failures: CheckFailure[] }) {
  const { s, ctx, review } = f;
  const cfg = ctx.config;
  const branch = githubFixCheckoutBranch(review.prNumber, review.headSha);
  // The pull request's own base, fetched with the pin: its diff is against it, and the checks'
  // copy finds the base's commit (`fix-checks.ts`).
  const pr = await s.deps.store.run(s.space, (db) => getGhPr(db, review.fullName, review.prNumber));
  const prompt = fixPrompt({
    repo: review.fullName,
    prNumber: review.prNumber,
    headSha: review.headSha,
    branch,
    findings: f.findings,
    scope: cfg.findings,
    checks: checkFailuresPrompt(o.failures),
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

/** Maps a failed `Runs.start` to the ledger's words. */
function startError(err: unknown): { state: "skipped" | "failed"; reason: GithubRunReason; message: string } {
  const code = (err as { code?: string }).code;
  if (code === "conflict" && /stale/i.test(errorText(err)))
    return { state: "skipped", reason: "stale_head", message: "The pull request moved on before the fix started." };
  if (code === "unavailable" || code === "harness_unavailable") return { state: "failed", reason: "harness_error", message: errorText(err) };
  return { state: "failed", reason: "checkout_failed", message: errorText(err) };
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

class QuotaRefused extends Error {
  constructor(readonly reason: "daily_cap" | "pr_cap") {
    super(reason);
  }
}

/** Claims the node's row, takes the quota in one transaction, pins the edit checkout, starts the run. */
async function launch(f: Fix): Promise<Result> {
  const { s, ctx, review } = f;
  const cfg = ctx.config;
  const branch = githubFixBranch(review.prNumber, review.headSha);
  let row: GhRun;
  try {
    row = await f.record({ ...f.base(), state: "queued", fixBranch: branch, findings: actedOn(review, f.findings) });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const prior = await earlier(s, ctx);
    if (!prior) throw err;
    return answer(prior);
  }
  let took = false;
  const settle = async (state: Ended, reason: GithubRunReason | null, message: string, patch: Patch = {}) => {
    const done = await s.deps.store.run(s.space, async (db) =>
      (await updateGhRun(db, row.id, { state, reason, message, finishedAt: s.deps.now(), ...patch })) ?? (await getGhRun(db, row.id)),
    );
    if (!done) throw new Error("The fix's ledger row is gone.");
    emitRun(s, done);
    // A round that was taken gives its answers back; a refused quota puts them off (`deferAnswers`).
    await (took ? settleAnswers : deferAnswers)(s, done, f.answered.map((a) => a.question.id));
    return answer(done);
  };
  const refused = await s.deps.store
    .tx(s.space, async (db) => {
      const r = await takeGhQuota(db, {
        fullName: review.fullName,
        prNumber: review.prNumber,
        day: dayOf(s.deps.now(), s.space.timezone),
        kind: "fix",
        perDay: cfg.fixesPerDay,
        perPr: cfg.fixPrsPerPr,
      });
      if (r) throw new QuotaRefused(r);
      return null;
    })
    .catch((err: unknown) => {
      if (err instanceof QuotaRefused) return err.reason;
      throw err;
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
    return settle("failed", "checkout_failed", `The repository could not be prepared: ${errorText(err)}`);
  }
  // "Review and fix issues" with a red baseline already known for this head: the first try gets it.
  let failures: CheckFailure[] = [];
  if (resolves(cfg) && cfg.checks.length) {
    const baseline = await cachedBaseline(s, { fullName: review.fullName, headSha: review.headSha, commands: cfg.checks });
    if (baseline) failures = baselineFailures(baseline);
  }
  try {
    const started = await startAttempt(f, { workspaceId, attempt: 1, failures });
    const running = await s.deps.store.run(s.space, async (db) =>
      (await updateGhRun(db, row.id, { state: "running", runId: started.runId, sessionId: started.sessionId, startedAt: s.deps.now(), attempts: 1 })) ?? row,
    );
    emitRun(s, running);
    return answer(running);
  } catch (err) {
    const e = startError(err);
    return settle(e.state, e.reason, e.message);
  }
}

/** After the run: commit, checks, re-pin, publish. `waiting` while the run is still going. */
export async function resumeFix(s: Scope, ctx: Ctx, wait: WaitRef): Promise<Result> {
  if (wait.kind !== "run") return { status: "failed", error: `cannot resume from a ${wait.kind} wait`, reason: "error" };
  const row = await earlier(s, ctx);
  if (!row) return { status: "failed", error: "The fix's ledger row is gone.", reason: "error" };
  if (isTerminal(row) || !row.runId) return answer(row);
  const review = await s.deps.store.run(s.space, (db) => getGhRun(db, row.reviewRunId ?? ctx.config.reviewId));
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
      ctx.log.warn({ err: errorText(err) }, "github: could not remove a fix checkout");
    });
  const settle = async (state: Ended, reason: GithubRunReason | null, message: string, patch: Patch = {}) => {
    await discard();
    const done = await s.deps.store.run(s.space, async (db) =>
      (await updateGhRun(db, row.id, { state, reason, message, costUsd, finishedAt: s.deps.now(), ...patch })) ??
      (await getGhRun(db, row.id)),
    );
    if (!done) throw new Error("The fix's ledger row is gone.");
    emitRun(s, done);
    if (state !== "fixed") await f.audit("github.run.skip", done, { reason });
    await settleAnswers(s, done, f.answered.map((a) => a.question.id));
    return answer(done);
  };

  if (outcome.state !== "succeeded")
    return settle("failed", "harness_error", `The fix run ended ${outcome.state}${outcome.endReason ? ` (${outcome.endReason})` : ""}.`);
  if (await pauseOf(s, review.fullName)) return settle("skipped", "paused", "Paused before the fix was published.");

  // 1. Commit: the agent cannot, the host does, as the bot when it is known (contract §3.3).
  let committed: { sha: string | null };
  try {
    const identity = await s.deps.store.run(s.space, (db) => getGhIdentity(db));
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
    return settle("escalated", "fix_refused", `The fix could not be committed: ${errorText(err)}`);
  }
  if (!committed.sha) return settle("escalated", "fix_refused", "The Fixer changed nothing, so there is nothing to publish.");

  // 2. Checks, in the sandbox: the baseline, then the fix commit; none in development mode. A
  // later try runs what the last one left failing first (design §2.4).
  const resolve = resolves(cfg);
  const prior = attempt >= 2 ? priorRows(row.checks) : [];
  const checks = await runChecks(f, sessionId, committed.sha, attempt >= 2 ? retryIndices(prior, cfg.checks, resolve) : undefined);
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
    ? ` ${names(verdict.env)} ${verdict.env.length === 1 ? "fails" : "fail"} only in Polvo's sandbox (GitHub's CI is green on this head), so ${verdict.env.length === 1 ? "it was" : "they were"} not held against the fix.`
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
    return settle("failed", "push_failed", `The pull request could not be read before publishing: ${errorText(err)}`);
  }
  if (isFork(pull)) return settle("skipped", "stale_head", "The pull request changed hands; the fix was thrown away.");
  if (pull.state !== "open" || pull.head.sha.toLowerCase() !== review.headSha)
    return settle("skipped", "stale_head", "The pull request moved on while the fix ran; the fix was thrown away.");

  // 5. Deliver. Landing first (design §2.2): only "Review and fix issues" with `landFixes` on, all
  // checks green, the bot's own PR on a branch Polvo's server named; anything else is a stacked
  // PR into the PR's own branch (G8), a draft when no check ran or a broken check stayed broken.
  let land = await landing(f, pull, checks.kind === "ran" && isGreen(rows));
  if (land.kind === "refuse") return settle("escalated", "fix_refused", land.message, { attempts: attempt, ...ledger });
  /** Set when the engine would not land the fix (review M3) and it went out as a stacked PR. */
  let notLanded: string | null = null;
  const draft = checks.kind !== "ran" || brokenAfterTries;
  const prChecks: FixPrChecks =
    checks.kind === "ran" ? { kind: "ran", rows, tries: attempt, brokenAfterTries } : { kind: checks.kind };
  const bodyOf = (o: { landed?: { sha: string; branch: string }; stopped?: string } = {}) =>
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
    if (checks.kind !== "ran") return stopWithoutPr("checks_failed", `The fix was not added to ${pull.head.ref}: ${checks.kind === "dev_mode" ? DEV_MODE_CHECKS : NO_CHECKS}`);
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
    if (e.code === "refused") return settle("escalated", "fix_refused", errorText(err));
    return settle("failed", "push_failed", errorText(err));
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
      }).catch((err: unknown) => ctx.log.warn({ err: errorText(err) }, "github: could not record the landed head's checks"));
    await sayLanded(f, bodyOf({ landed: { sha: published.pushedSha, branch: pull.head.ref } }));
    const repaired = names(rows.filter((r) => r.verdict === "repaired"));
    return settle("fixed", null, `${landedText(published.pushedSha, pull.head.ref, repaired)}${envText}`, {
      attempts: attempt,
      delivered: "landed",
      ...ledger,
    });
  }
  await f.audit("github.fix.push", row, { branch: row.fixBranch, pushedSha: published.pushedSha });
  if (published.prUrl) await f.audit("github.fix.pr", row, { fixPr: published.prUrl, draft });
  await withApi(s, (api) =>
    api.comment(review.fullName, review.prNumber, buildFixReply({ fixPrNumber: published.prNumber, draft, ledgerId: row.id })),
  ).catch((err: unknown) => ctx.log.warn({ err: errorText(err) }, "github: could not link the fix PR on the review"));
  const opened = `${published.prUrl
    ? `Opened ${draft ? "a draft " : ""}fix PR${published.prNumber ? ` #${published.prNumber}` : ""}.`
    : `Pushed ${row.fixBranch ?? "the fix branch"}; the pull request could not be opened.`}${notLanded ? ` ${notLanded}` : ""}`;
  const patch: Patch = { fixPrUrl: published.prUrl, attempts: attempt, delivered: draft ? "draft" : "stacked", ...ledger };
  if (checks.kind === "dev_mode") return settle("fixed", null, `${opened} ${DEV_MODE_CHECKS}`, patch);
  if (checks.kind === "none") return settle("fixed", null, `${opened} ${NO_CHECKS}`, patch);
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

/**
 * Whether GitHub's CI is green on the reviewed head (the sandbox-environment rule, `markEnv`).
 * STUB until CI is read: s1-ci adds `ciOf` (`ci.ts`) and s2-base wires it here as
 * `(await ciOf(f.s, f.review.fullName, f.review.headSha)).state === "green"`. Until then nothing
 * is marked `env`, which is today's behaviour.
 */
function headCiGreen(_f: Fix): Promise<boolean> {
  return Promise.resolve(false);
}

/** The last try's rows, as `nextAttempt` saved them in `gh_runs.checks`; [] when none parse. */
function priorRows(saved: unknown): Pick<CheckRow, "command" | "install" | "verdict" | "fix" | "baseline" | "diff">[] {
  if (!Array.isArray(saved)) return [];
  return saved.flatMap((x: unknown) => {
    const r = x as Partial<CheckRow> | null;
    const fix = checkResultSchema.safeParse(r?.fix);
    const baseline = checkResultSchema.safeParse(r?.baseline);
    if (!r || typeof r.command !== "string" || typeof r.verdict !== "string" || !fix.success || !baseline.success) return [];
    return [{ command: r.command, install: r.install === true, verdict: r.verdict, fix: fix.data, baseline: baseline.data, diff: r.diff ?? null }];
  });
}

/**
 * The commands a later try runs first (design §2.4): what the last try left to fix, as indices
 * into `commands`. Undefined (run everything) when the install was among them or nothing maps.
 */
function retryIndices(prior: ReturnType<typeof priorRows>, commands: readonly string[], resolve: boolean): number[] | undefined {
  const left = checksOutcome(prior.map((r) => ({ ...r, secondRun: null })), resolve).toFix.filter((r) => !failsTheSame(r));
  if (!left.length || left.some((r) => r.install)) return undefined;
  const idx = [...new Set(left.map((r) => commands.indexOf(r.command)))].filter((i) => i >= 0);
  return idx.length ? idx : undefined;
}

/** A row that failed with this try exactly as it did with the last one (design §2.3). */
const failedAsBefore = (r: CheckRow, prior: ReturnType<typeof priorRows>) => {
  const last = prior.find((p) => p.command === r.command && p.install === r.install);
  return last !== undefined && sameFailure(last.fix, r.fix);
};

/**
 * What the fix broke, in words: whole commands, and what newly fails in commands that already
 * failed. `ids`: name those (read from check output: the app's ledger only, never GitHub).
 */
function brokenWords(v: { broken: CheckRow[]; regressed: CheckRow[] }, ids: boolean): string {
  const parts: string[] = [];
  if (v.broken.length) parts.push(`${names(v.broken)} passed before this fix and failed with it`);
  for (const r of v.regressed) {
    const n = r.diff!.newlyFailing;
    const shown = ids ? `: ${n.slice(0, 3).map((x) => `\`${x.slice(0, 120)}\``).join(", ")}${n.length > 3 ? ", …" : ""}` : "";
    parts.push(`${names([r])} already failed, and with this fix ${n.length} more ${n.length === 1 ? "thing fails" : "things fail"} in it${shown}`);
  }
  return parts.join("; ");
}

/**
 * The already failing checks that failed the same way before and after the last try
 * (`failsTheSame`). The first try counts too, shown the failure or not: a check red on the reviewed
 * head that fails the same way with the fix most often cannot run in the sandbox, and three more
 * tries would only spend the budget on it (a live run did exactly that).
 */
function stuckChecks(alreadyFailing: CheckRow[]): CheckRow[] {
  return alreadyFailing.filter(failsTheSame);
}

/** Why a fix that could have landed went out as a PR instead (review M3). */
export const NOT_LANDED_DEPENDENCIES =
  "It changes dependencies or a lockfile, so it was not added to the branch: an install could run code nobody checked. Merge the fix PR yourself if it is right.";
/** The same under `landFixes: "same_repo"`, where no fix PR opens (design §2.6). */
export const NOT_LANDED_SAME_REPO =
  "The fix changes dependencies or a lockfile, so it was not added to the branch: an install could run code nobody checked.";

/** The fix gate at `fixPrsPerPr` for "Review and fix issues": the loop stops, and says so once. */
async function roundsUsed(f: Fix): Promise<Result> {
  const out = await f.end("skipped", "rounds_used", roundsText(f));
  if (out.status === "succeeded") await sayRoundsUsed(f, out.output.fixId);
  return out;
}

const names = (rows: CheckRow[]) => rows.map((r) => (r.install ? stepName(r) : `\`${r.command.slice(0, 120)}\``)).join(", ");
const capitalize = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * The next try: the last one's checkout goes, a new edit run starts from the reviewed head with
 * the failing checks as data, and the node waits on it. Null when it cannot (paused, no budget):
 * the caller ends with what the last try gave.
 */
async function nextAttempt(
  f: Fix,
  o: { row: GhRun; attempt: number; failures: CheckFailure[]; costUsd: number; ledger: Patch; discard: () => Promise<void> },
): Promise<Result | null> {
  const { s, ctx, review } = f;
  if (await pauseOf(s, review.fullName)) return null;
  const budget = await ctx.services.get(Budget).check(s.space, { agentId: ctx.config.agentId, estimateMicrousd: FIX_ESTIMATE_MICROUSD });
  if (!budget.ok) return null;
  await o.discard();
  const save = async (patch: Patch) => {
    const saved = await s.deps.store.run(s.space, async (db) =>
      (await updateGhRun(db, o.row.id, { costUsd: o.costUsd, ...o.ledger, ...patch })) ?? (await getGhRun(db, o.row.id)),
    );
    if (!saved) throw new Error("The fix's ledger row is gone.");
    emitRun(s, saved);
    if (isTerminal(saved)) await settleAnswers(s, saved, f.answered.map((a) => a.question.id));
    return answer(saved);
  };
  try {
    const { workspaceId } = await workspaceOf(f);
    const started = await startAttempt(f, { workspaceId, attempt: o.attempt, failures: o.failures });
    return await save({
      runId: started.runId,
      sessionId: started.sessionId,
      attempts: o.attempt,
      message: `Try ${o.attempt} of ${ctx.config.attempts}: ${o.failures.map((x) => `\`${x.command.slice(0, 120)}\``).join(", ")} failed with the last try.`,
    });
  } catch (err) {
    const e = startError(err);
    return save({ state: e.state, reason: e.reason, message: e.message, finishedAt: s.deps.now() });
  }
}
