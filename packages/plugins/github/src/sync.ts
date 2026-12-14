// `github.sync` (github-loop design §4.3): brings a pull request up to date with its base, never by
// a rebase and never forced. The gate is the fix's (pause, fork, pinned head, budget, the PR's own
// branch, `landFixes` not `never`, and under `own_prs` only Polvo's own pull requests), with its
// own cap (`syncsPerPr`, `gh_prs.syncs`). Then:
// - behind, no conflict: GitHub's update-branch with the expected head. GitHub writes the merge;
//   no sandbox, no agent. The trigger reviews the new head.
// - conflicted: an untrusted edit run on the head with the base merged in (`PinnedCheckout.merge`;
//   a conflict in a lockfile, CI or agent configuration is refused there, before any run). The
//   agent resolves the markers; the host commits the two-parent merge (refused while a marker is
//   left), runs the repo's checks against the head as baseline (a try that broke one goes again,
//   up to `attempts`), and lands it with `publishFix` merge: parents exactly [head, base], every
//   guarded path as the base has it, a leased fast-forward of the head. Counts as a fix run of the
//   day. What cannot be resolved this way escalates (`base_conflict`) with one comment on the PR.
// - a head the loop may not push to (#414, `holdOf`: the default, a protected or a version branch,
//   whatever `landFixes` says): nothing lands on it. Behind: a merge pull request into it and one
//   comment linking it (`sync-into.ts`); in conflict, or held only by the time the merge would
//   land: one comment naming the conflict. No `needs-human` stop.
// Where GitHub CI checks what lands and GitHub did not start it on the head, or its workflow runs
// could not be read there, the sync waits for CI (`ci_not_run`, `ci-pause.ts`); the CI watch starts
// it again once CI runs.
// Every outcome is a `kind: "sync"` ledger row.
import { busyReason, sayBusy, sayFree } from "./busy.js";
import {
  findGhRunOfNode,
  getGhIdentity,
  getGhRun,
  insertGhRun,
  updateGhRun,
  type GhRun,
} from "@polvo/db/github";
import { claimGhSync, isUniqueViolation } from "@polvo/db";
import { Audit, Budget, ManagedWorkspaces, Runs, type NodeResult, type NodeRunContext, type WaitRef } from "@polvo/kernel";
import type { GithubRunReason, GithubSyncNodeConfig, GithubSyncNodeOutput } from "@polvo/shared";

import { isGithubError, type GhPull } from "./api.js";
import { checkFailuresPrompt, checksOutcome, failuresOf, ledgerChecks, saveBaseline, type CheckFailure } from "./checks.js";
import { ciPaused } from "./ci-pause.js";
import { isFork, PLUGIN_ID, shortError } from "./common.js";
import { TOKEN_SLOT } from "./connection.js";
import { cannotPush, ciGated, holdOf, isOwnBranch, openedByPolvo, pushRefusedAsProtected, sayStop, type HeadHold } from "./deliver.js";
import { cloneUrlOf } from "./env.js";
import { names, runChecks } from "./fix-checks.js";
import { claimHead } from "./head-claim.js";
import { runTrailer } from "./mark.js";
import { FIX_ESTIMATE_MICROUSD } from "./fix.js";
import { syncPrompt } from "./prompt.js";
import { UNTRUSTED_HARNESSES } from "./review.js";
import { botIdOrNull, emitRun, markOf, pauseOf, withApi, type Scope } from "./scope.js";
import { dayOf } from "./store.js";
import { conflictComment, conflictKeys, conflictText, mergeInto, mergePrComment, mergePrText, sayOnce } from "./sync-into.js";

type Ctx = NodeRunContext<GithubSyncNodeConfig>;
type Result = NodeResult<GithubSyncNodeOutput>;
type Patch = Parameters<typeof updateGhRun>[2];
type Ended = "fixed" | "skipped" | "escalated" | "failed";

/** The sync checkout's local branch, `agent/sync-<pr>-<sha12>`. */
export const syncCheckoutBranch = (prNumber: number, headSha: string) => `agent/sync-${prNumber}-${headSha.slice(0, 12)}`;

/** A fix of the head is queued or running: the sync does not start beside it. */
export const FIX_ON_HEAD = "A fix of this head is running; the head it leaves is looked at again.";

/** Marks the one comment a base sync that stopped leaves on the PR. */
const SYNC_MARKER_PREFIX = "<!-- polvo:sync run=";
export const syncMarker = (ledgerId: string) => `${SYNC_MARKER_PREFIX}${ledgerId} -->`;

const isTerminal = (r: GhRun) => !["queued", "running"].includes(r.state);

/** The node's answer for a ledger row. */
function answer(row: GhRun): Result {
  if (!isTerminal(row)) {
    if (!row.runId) return { status: "failed", error: "The sync never started.", reason: "error" };
    return { status: "waiting", wait: { kind: "run", ref: row.runId }, ...(row.sessionId ? { sessionId: row.sessionId } : {}), runId: row.runId };
  }
  return {
    status: "succeeded",
    port: row.state === "fixed" ? "synced" : "not_synced",
    output: { syncId: row.id, state: row.state as Ended, reason: row.reason, headSha: row.state === "fixed" ? syncedHead(row) : null },
    summary: row.message ?? row.state,
    ...(row.costUsd ? { costMicrousd: Math.round(row.costUsd * 1e6) } : {}),
    ...(row.sessionId ? { sessionId: row.sessionId } : {}),
    ...(row.runId ? { runId: row.runId } : {}),
  };
}

/** The landed merge's sha, kept in the ledger's message (`Merged … as <sha>.`), or null. */
function syncedHead(row: GhRun): string | null {
  return /\bas ([0-9a-f]{40})\./.exec(row.message ?? "")?.[1] ?? null;
}

class Sync {
  constructor(
    readonly s: Scope,
    readonly ctx: Ctx,
    readonly pr: { prTitle: string; prUrl: string },
  ) {}

  get cfg() {
    return this.ctx.config;
  }

  /** What `runChecks` reads: the PR, and the head the baseline runs on. */
  get review() {
    return { fullName: this.cfg.repo, prNumber: this.cfg.prNumber, headSha: this.cfg.headSha.toLowerCase() };
  }

  base() {
    return {
      kind: "sync",
      source: "automation",
      harness: this.cfg.harness,
      fullName: this.cfg.repo,
      prNumber: this.cfg.prNumber,
      prTitle: this.pr.prTitle,
      prUrl: this.pr.prUrl,
      headSha: this.cfg.headSha.toLowerCase(),
      fromFork: false,
      automationId: this.ctx.automation.id,
      automationRunId: this.ctx.automationRunId,
      nodeId: this.ctx.nodeId,
      attemptsMax: this.cfg.attempts,
    };
  }

  /** `said`: what the PR is told once the row is there, instead of the stop of an escalation. */
  async end(
    state: Ended,
    reason: GithubRunReason | null,
    message: string,
    o: { patch?: Patch; said?: (row: GhRun) => Promise<void> } = {},
  ): Promise<Result> {
    try {
      const row = await insertGhRun(this.s.space, { ...this.base(), state, reason, message, finishedAt: this.s.deps.now(), ...(state === "escalated" ? { needsHuman: 1 } : {}), ...o.patch });
      emitRun(this.s, row);
      await this.audit(state === "fixed" ? "github.sync.merge_pr" : "github.run.skip", row, { reason });
      if (o.said) await o.said(row);
      else if (state === "escalated") await sayStuck(this, row.id, message);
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
      detail: { repo: row.fullName, pr: row.prNumber, sha: row.headSha, ledgerId: row.id, automationRunId: this.ctx.automationRunId, ...extra },
    });
  }
}

const earlier = (s: Scope, ctx: Ctx) =>
  findGhRunOfNode(s.space, { automationRunId: ctx.automationRunId, nodeId: ctx.nodeId, kind: "sync" });

/**
 * The one comment on the PR when a sync stops short (`base_conflict` and the like): the ledger's
 * words, which are host words and paths from git, never output. A retry finds its marker; under
 * `own_prs`, any earlier sync comment on the PR counts.
 */
async function sayStuck(y: Sync, ledgerId: string, why: string): Promise<void> {
  const { s, cfg } = y;
  // Under `own_prs` every head of a PR polvo did not open stops the same way: say it once per PR.
  const marker = cfg.landFixes === "own_prs" ? SYNC_MARKER_PREFIX : syncMarker(ledgerId);
  const body = [
    "### Base not merged",
    "",
    `[auto-fix] could not bring this pull request up to date with its base: ${why}`,
    "",
    "Update the branch on GitHub, or merge the base and resolve the conflicts yourself. [auto-fix] never rebases or force-pushes.",
    "",
    syncMarker(ledgerId),
  ].join("\n");
  // One comment, and the needs-human label (soak1 re-run defect 3).
  await sayStop(s, y.ctx, { fullName: cfg.repo, prNumber: cfg.prNumber }, { marker, body });
}

/**
 * Whether this pull request's branch is one a sync may change, as a fix may land on it. Null: yes.
 * `hold`: a head the loop never pushes to (#414), whatever `landFixes` says; it gets a merge pull
 * request into it instead, which needs a token that may push all the same.
 */
async function mayChange(y: Sync, pull: GhPull): Promise<{ refused: string } | { hold: HeadHold } | null> {
  const { s, cfg } = y;
  const ask = "Update it on GitHub.";
  const repo = await withApi(s, (api) => api.repo(cfg.repo));
  if (await cannotPush(s, repo)) return { refused: `the token cannot push to this repository. ${ask}` };
  const branch = await withApi(s, (api) => api.branch(cfg.repo, pull.head.ref));
  const hold = holdOf(pull.head.ref, repo, branch);
  if (hold) return { hold };
  if (cfg.landFixes === "never") return { refused: `this automation does not change pull request branches. ${ask}` };
  if (cfg.landFixes === "own_prs") {
    const bot = await botIdOrNull(s);
    const own = bot !== null && pull.user?.id === bot && isOwnBranch(pull.head.ref) && (await openedByPolvo(s, cfg.repo, pull));
    if (!own) return { refused: `[auto-fix] changes only the pull requests it opened. ${ask}` };
  }
  return null;
}

/** The held head and the base, as `sync-into.ts` reads them. */
const intoOf = (y: Sync, pull: GhPull, hold: HeadHold) => ({ repo: y.cfg.repo, prNumber: y.cfg.prNumber, baseSha: y.cfg.baseSha.toLowerCase(), pull, hold });

/** A held head in conflict with its base: a skipped row and one comment naming it, once per head. */
const conflictSaid = (y: Sync, pull: GhPull, hold: HeadHold) => async (row: GhRun) =>
  sayOnce(y.s, y.ctx.log, y.cfg, {
    keys: conflictKeys(row.headSha, SYNC_MARKER_PREFIX),
    body: conflictComment(intoOf(y, pull, hold), row.headSha, syncMarker(row.id)),
  });

/** A held head (#414): the merge pull request into it when it is only behind, else the comment. */
async function syncHeld(y: Sync, pull: GhPull, state: "behind" | "dirty", hold: HeadHold): Promise<Result> {
  const into = intoOf(y, pull, hold);
  if (state === "dirty") return y.end("skipped", null, conflictText(into), { said: conflictSaid(y, pull, hold) });
  let merge;
  try {
    merge = await mergeInto(y.s, into);
  } catch (err) {
    if (isGithubError(err) && (err.kind === "unauthorized" || err.kind === "forbidden")) return y.end("failed", "token_problem", err.message);
    return y.end("failed", "push_failed", `GitHub did not open the merge PR into ${pull.head.ref}: ${shortError(err)}`);
  }
  const opened = merge.kind === "opened" ? merge.number : null;
  return y.end("fixed", null, mergePrText(into, merge), {
    patch: { delivered: "stacked", fixPrUrl: merge.url },
    // Linked once, when it opens: a merge PR moved forward was linked then.
    ...(opened !== null
      ? { said: (row: GhRun) => sayOnce(y.s, y.ctx.log, y.cfg, { keys: [syncMarker(row.id)], body: mergePrComment(into, opened, syncMarker(row.id)) }) }
      : {}),
  });
}

/** The gate, then GitHub's update-branch or the edit run that resolves the conflicts. */
export async function runSync(s: Scope, ctx: Ctx): Promise<Result> {
  const prior = await earlier(s, ctx);
  if (prior) {
    if (prior.runId || isTerminal(prior)) return answer(prior);
    const row = (await updateGhRun(s.space, prior.id, { state: "failed", reason: "checkout_failed", message: "The sync was interrupted before it started.", finishedAt: s.deps.now() })) ?? prior;
    emitRun(s, row);
    return answer(row);
  }
  const cfg = ctx.config;
  let pull: GhPull;
  try {
    pull = await withApi(s, (api) => api.pull(cfg.repo, cfg.prNumber));
  } catch (err) {
    const y = new Sync(s, ctx, { prTitle: `#${cfg.prNumber}`, prUrl: `https://github.com/${cfg.repo}/pull/${cfg.prNumber}` });
    if (isGithubError(err) && err.kind === "not_found") return y.end("skipped", "stale_head", "The pull request is gone, or the token cannot see it.");
    if (isGithubError(err) && (err.kind === "unauthorized" || err.kind === "forbidden")) return y.end("failed", "token_problem", err.message);
    throw err;
  }
  const y = new Sync(s, ctx, { prTitle: pull.title, prUrl: pull.html_url });
  const head = cfg.headSha.toLowerCase();
  if (!UNTRUSTED_HARNESSES.includes(cfg.harness)) return y.end("failed", "harness_error", "Base syncs run only on Claude Code.");
  if (await pauseOf(s, cfg.repo)) return y.end("skipped", "paused", "GitHub runs are paused.");
  if (isFork(pull)) return y.end("skipped", "fork", "This PR comes from a fork, so it gets a review only.");
  if (pull.state !== "open" || pull.head.sha.toLowerCase() !== head)
    return y.end("skipped", "stale_head", "The pull request moved on; the next head is looked at again.");
  const state = pull.mergeable_state;
  if (state !== "behind" && state !== "dirty")
    return y.end("skipped", "nothing_to_fix", "The pull request is not behind its base and has no conflict with it.");
  // A branch someone else is working on is hands off (#456): no sync; reviews go on.
  const busy = await busyReason(s, { repo: cfg.repo, prNumber: cfg.prNumber, headRef: pull.head.ref, headSha: head });
  if (busy) return y.end("skipped", "stale_head", busy).finally(() => sayBusy(s, ctx.log, { repo: cfg.repo, prNumber: cfg.prNumber }, busy));
  await sayFree(s, ctx.log, { repo: cfg.repo, prNumber: cfg.prNumber });
  let gate: Awaited<ReturnType<typeof mayChange>>;
  try {
    gate = await mayChange(y, pull);
  } catch (err) {
    if (isGithubError(err) && (err.kind === "unauthorized" || err.kind === "forbidden")) return y.end("failed", "token_problem", err.message);
    throw err;
  }
  // Nothing lands on a held head, so its CI does not hold the merge pull request back.
  if (gate && "hold" in gate) return syncHeld(y, pull, state, gate.hold);
  // GitHub CI checks the merge and did not run on this head, or cannot be read there: the sync
  // waits for it (`ci-pause.ts`).
  const pause = await ciPaused(s, cfg, { fullName: cfg.repo, prNumber: cfg.prNumber, headSha: head }, ctx.log);
  if (pause) return y.end("skipped", "ci_not_run", pause.text);
  if (gate) return y.end("escalated", "base_conflict", `${state === "dirty" ? "It conflicts with its base" : "It is behind its base"}, and ${gate.refused}`);
  if (state === "dirty") {
    const budget = await ctx.services.get(Budget).check(s.space, { agentId: cfg.agentId, estimateMicrousd: FIX_ESTIMATE_MICROUSD });
    if (!budget.ok) return y.end("skipped", "budget", "The budget for this agent or the space is used up.");
  }
  return launch(y, pull, state);
}

/** Claims the row, takes the quota, then the update-branch or the edit run. */
async function launch(y: Sync, pull: GhPull, state: "behind" | "dirty"): Promise<Result> {
  const { s, ctx, cfg } = y;
  let row: GhRun | null = null;
  try {
    // Never beside a fix of the same head (`head-claim.ts`): one of the two would be wasted.
    const claim = await claimHead(s, { repo: cfg.repo, prNumber: cfg.prNumber, headSha: cfg.headSha, kind: "sync" }, () =>
      insertGhRun(s.space, { ...y.base(), state: "queued" }),
    );
    if ("claimed" in claim) {
      row = claim.claimed;
      emitRun(s, row);
    }
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const prior = await earlier(s, ctx);
    if (!prior) throw err;
    return answer(prior);
  }
  if (!row) return y.end("skipped", "stale_head", FIX_ON_HEAD);
  const settle = (state: Ended, reason: GithubRunReason | null, message: string, patch: Patch = {}) =>
    settleRow(y, row, { state, reason, message, patch });
  const day = dayOf(s.deps.now(), s.space.timezone);
  const refused = await claimGhSync(s.space, {
    fullName: cfg.repo,
    prNumber: cfg.prNumber,
    perPr: cfg.syncsPerPr,
    ...(state === "dirty" ? { daily: { day, perDay: cfg.fixesPerDay } } : {}),
  });
  if (refused === "sync_cap") return settle("skipped", "sync_cap", `This pull request had its ${cfg.syncsPerPr} base syncs.`);
  if (refused) return settle("skipped", "daily_cap", `Today's ${cfg.fixesPerDay} fix runs for this repo are used. More tomorrow.`);

  if (state === "behind") {
    try {
      await withApi(s, (api) => api.updateBranch(cfg.repo, cfg.prNumber, pull.head.sha.toLowerCase()));
    } catch (err) {
      if (isGithubError(err) && (err.kind === "unauthorized" || err.kind === "forbidden")) return settle("failed", "token_problem", err.message);
      return settle("failed", "push_failed", `GitHub did not update the branch: ${shortError(err)}`);
    }
    await y.audit("github.sync.update_branch", row, { base: pull.base.ref });
    return settle("fixed", null, `Asked GitHub to update ${pull.head.ref} from ${pull.base.ref}.`, { delivered: "landed" });
  }
  try {
    const started = await startTry(y, pull, { attempt: 1, failures: [] });
    const running = (await updateGhRun(s.space, row.id, { state: "running", runId: started.runId, sessionId: started.sessionId, startedAt: s.deps.now(), attempts: 1 })) ?? row;
    emitRun(s, running);
    return answer(running);
  } catch (err) {
    return settle(...startFailure(err));
  }
}

/** A failed `Runs.start`, in the ledger's words. */
function startFailure(err: unknown): [Ended, GithubRunReason, string] {
  const e = err as { code?: string; detail?: { reason?: string } };
  if (e.code === "refused" && e.detail?.reason === "merge_refused")
    return ["escalated", "base_conflict", `${shortError(err)}. A person resolves these.`];
  if (e.code === "conflict" && /stale/i.test(shortError(err)))
    return ["skipped", "stale_head", "The pull request or its base moved before the sync started."];
  return ["failed", "checkout_failed", shortError(err)];
}

async function settleRow(
  y: Sync,
  row: GhRun,
  o: { state: Ended; reason: GithubRunReason | null; message: string; patch?: Patch; said?: (row: GhRun) => Promise<void> },
): Promise<Result> {
  const { s } = y;
  const { state, reason, message, patch = {} } = o;
  const done = (await updateGhRun(s.space, row.id, { state, reason, message, finishedAt: s.deps.now(), ...(state === "escalated" ? { needsHuman: 1 } : {}), ...patch })) ??
    (await getGhRun(s.space, row.id));
  if (!done) throw new Error("The sync's ledger row is gone.");
  emitRun(s, done);
  if (state !== "fixed") await y.audit("github.run.skip", done, { reason });
  if (o.said) await o.said(done);
  else if (state === "escalated") await sayStuck(y, done.id, message);
  return answer(done);
}

/** The repo's managed workspace (one per repo), as the fix's. */
const workspaceOf = (y: Sync) =>
  y.ctx.services.get(ManagedWorkspaces).ensure(y.s.space, {
    pluginId: PLUGIN_ID,
    key: y.cfg.repo,
    name: y.cfg.repo,
    cloneUrl: cloneUrlOf(y.s.deps.env(), y.cfg.repo),
    credentialSlot: TOKEN_SLOT,
  });

/**
 * Try `attempt`: an untrusted edit run on the head with the base merged in, pinned at both. The
 * base commit is the trigger's (`baseSha`): the engine refuses it as stale when the base branch
 * moved on, and it is the merge commit's second parent when it lands.
 */
async function startTry(y: Sync, pull: GhPull, o: { attempt: number; failures: CheckFailure[] }) {
  const { s, ctx, cfg } = y;
  const head = pull.head.sha.toLowerCase();
  const baseSha = cfg.baseSha.toLowerCase();
  const branch = syncCheckoutBranch(cfg.prNumber, head);
  const { workspaceId } = await workspaceOf(y);
  return ctx.services.get(Runs).start(s.space, {
    agentId: cfg.agentId,
    prompt: syncPrompt({ repo: cfg.repo, prNumber: cfg.prNumber, headSha: head, baseRef: pull.base.ref, baseSha, branch, checks: checkFailuresPrompt(o.failures) }),
    origin: { kind: "automation", automationId: ctx.automation.id, automationRunId: ctx.automationRunId, nodeId: ctx.nodeId },
    harness: cfg.harness,
    ...(cfg.model ? { model: cfg.model } : {}),
    title: o.attempt === 1 ? `Merge ${pull.base.ref} into ${cfg.repo}#${cfg.prNumber}` : `Merge ${pull.base.ref} into ${cfg.repo}#${cfg.prNumber}, try ${o.attempt}`,
    idempotencyKey: o.attempt === 1 ? `${ctx.idempotencyKey}:github-sync` : `${ctx.idempotencyKey}:github-sync:${o.attempt}`,
    checkout: {
      workspaceId,
      fetchRef: `refs/pull/${cfg.prNumber}/head`,
      sha: head,
      mode: "edit",
      branch,
      baseRef: pull.base.ref,
      merge: { sha: baseSha },
    },
    profile: "untrusted",
  });
}

/** After the run: the merge commit, the checks, another try or the landing. */
export async function resumeSync(s: Scope, ctx: Ctx, wait: WaitRef): Promise<Result> {
  if (wait.kind !== "run") return { status: "failed", error: `cannot resume from a ${wait.kind} wait`, reason: "error" };
  const row = await earlier(s, ctx);
  if (!row) return { status: "failed", error: "The sync's ledger row is gone.", reason: "error" };
  if (isTerminal(row) || !row.runId) return answer(row);
  const outcome = await ctx.services.get(Runs).wait(s.space, row.runId, { timeoutMs: 0 });
  if (!outcome) return answer(row);
  return finish(new Sync(s, ctx, row), row, outcome);
}

async function finish(y: Sync, row: GhRun, outcome: { state: string; endReason: string | null; costMicrousd: number }): Promise<Result> {
  const { s, ctx, cfg } = y;
  const managed = ctx.services.get(ManagedWorkspaces);
  const sessionId = row.sessionId!;
  const attempt = Math.max(1, row.attempts);
  const costUsd = (row.costUsd ?? 0) + outcome.costMicrousd / 1e6;
  const discard = () =>
    managed.discardFix(s.space, { pluginId: PLUGIN_ID, sessionId }).catch((err: unknown) => {
      ctx.log.warn({ err, repo: cfg.repo, pr: cfg.prNumber, sessionId }, "github: could not remove a sync checkout");
    });
  const settle = async (state: Ended, reason: GithubRunReason | null, message: string, patch: Patch = {}, said?: (row: GhRun) => Promise<void>) => {
    await discard();
    return settleRow(y, row, { state, reason, message, patch: { costUsd, attempts: attempt, ...patch }, ...(said ? { said } : {}) });
  };
  // The head became one the loop may not push to while the run went (#414): the merge is thrown
  // away and the conflict is the owner's, said once, as when it was held from the start.
  const heldNow = (pull: GhPull, hold: HeadHold, ledger: Patch) =>
    settle("skipped", null, conflictText({ pull, hold }), ledger, conflictSaid(y, pull, hold));
  if (outcome.state !== "succeeded")
    return settle("failed", "harness_error", `The sync run ended ${outcome.state}${outcome.endReason ? ` (${outcome.endReason})` : ""}.`);
  if (await pauseOf(s, cfg.repo)) return settle("skipped", "paused", "Paused before the merge was pushed.");

  // 1. The merge commit, as the bot when it is known. Refused while a marker is left.
  let sha: string;
  try {
    const identity = await getGhIdentity(s.space);
    const mark = markOf(s, { repo: cfg.repo, ledgerId: row.id, parentSha: row.headSha });
    const committed = await managed.commitFix(s.space, {
      pluginId: PLUGIN_ID,
      sessionId,
      message: `Merge the base into #${cfg.prNumber}\n\n${runTrailer(row.id, mark)}`,
      ...(identity?.userId && identity.login ? { author: { name: identity.login, email: `${identity.userId}+${identity.login}@users.noreply.github.com` } } : {}),
    });
    if (!committed.sha) return settle("escalated", "base_conflict", "The merge could not be committed.");
    sha = committed.sha;
  } catch (err) {
    return settle("escalated", "base_conflict", `The conflicts were not resolved: ${shortError(err)}`);
  }

  // 2. Checks against the head: a merge may leave a check failing as it failed before, never break
  // one. With `checksMode: "ci"` none: the merge lands and GitHub CI on the pull request decides.
  const ci = await ciGated(s, cfg, cfg.repo);
  const checks = ci ? null : await runChecks(y, sessionId, sha);
  if (checks?.kind === "failed") return settle("escalated", "checks_failed", checks.message);
  if (checks && checks.kind !== "ran") return settle("escalated", "base_conflict", "No checks could run on the merge, so it was not pushed.");
  const verdict = checks ? checksOutcome(checks.rows, false) : null;
  const ledger = checks ? { checks: ledgerChecks(checks.rows) } : {};
  const broken = verdict ? [...verdict.broken, ...verdict.regressed] : [];
  if (broken.length) {
    if (attempt < cfg.attempts) {
      const next = await nextTry(y, row, { attempt: attempt + 1, failures: failuresOf(broken), costUsd, ledger, discard });
      if (next) return next;
    }
    return settle("escalated", "base_conflict", `The merge broke ${names(broken)}, after ${attempt} ${attempt === 1 ? "try" : "tries"}; nothing was pushed.`, ledger);
  }

  // 3. Re-pin, then land: a leased fast-forward of the head to the merge, never forced.
  let pull: GhPull;
  try {
    pull = await withApi(s, (api) => api.pull(cfg.repo, cfg.prNumber));
  } catch (err) {
    return settle("failed", "push_failed", `The pull request could not be read before pushing: ${shortError(err)}`, ledger);
  }
  if (isFork(pull) || pull.state !== "open" || pull.head.sha.toLowerCase() !== row.headSha)
    return settle("skipped", "stale_head", "The pull request moved on while the sync ran; the merge was thrown away.", ledger);
  const busy = await busyReason(s, { repo: cfg.repo, prNumber: cfg.prNumber, headRef: pull.head.ref, headSha: row.headSha });
  if (busy) {
    const dropped = `${busy} The merge was dropped, nothing was pushed.`;
    await sayBusy(s, ctx.log, { repo: cfg.repo, prNumber: cfg.prNumber }, dropped);
    return settle("skipped", "stale_head", dropped, ledger);
  }
  const may = await mayChange(y, pull).catch((err: unknown) => ({ refused: `its branch could not be read (${shortError(err)}).` }));
  if (may && "hold" in may) return heldNow(pull, may.hold, ledger);
  if (may) return settle("escalated", "base_conflict", `The merge was not pushed: ${may.refused}`, ledger);
  const repo = await withApi(s, (api) => api.repo(cfg.repo));
  let pushed: string;
  try {
    const out = await managed.publishFix(s.space, {
      sessionId,
      base: pull.head.ref,
      title: "",
      body: "",
      expectHeadSha: row.headSha,
      mode: "land",
      defaultBranch: repo.default_branch,
      ...(cfg.landFixes === "same_repo" ? { anyBranch: true } : {}),
      merge: { baseSha: cfg.baseSha.toLowerCase(), baseRef: pull.base.ref },
    });
    pushed = out.pushedSha.toLowerCase();
  } catch (err) {
    const e = err as { code?: string; detail?: { reason?: string } };
    if (e.detail?.reason === "head_moved") return settle("skipped", "stale_head", "The pull request moved on while the sync ran; the merge was thrown away.", ledger);
    // GitHub protects the head where its branch read did not say so (a ruleset).
    if (pushRefusedAsProtected(err)) return heldNow(pull, "protected", ledger);
    if (e.code === "refused") return settle("escalated", "base_conflict", `The merge was not pushed: ${shortError(err)}`, ledger);
    return settle("failed", "push_failed", shortError(err), ledger);
  }
  await y.audit("github.sync.land", row, { branch: pull.head.ref, pushedSha: pushed });
  // The merge is the head now, and these are its checks.
  if (checks)
    await saveBaseline(s, { fullName: cfg.repo, headSha: pushed, commands: cfg.checks, results: checks.rows.map((r) => r.secondRun ?? r.fix) }).catch((err: unknown) =>
      ctx.log.warn({ err, repo: cfg.repo, pr: cfg.prNumber, sha: pushed }, "github: could not record the merge's checks"),
    );
  const gate = ci ? " GitHub CI on the pull request checks it." : "";
  return settle("fixed", null, `Merged ${pull.base.ref} into ${pull.head.ref} as ${pushed}.${gate}`, { delivered: "landed", ...ledger });
}

/**
 * Another try from the head, with the checks the last one broke as data. Null: it cannot start.
 * A try whose run will not start ends the row as `settleRow` does: its audit entry, and the comment
 * on the PR when it escalates (github-loop review #3).
 */
async function nextTry(
  y: Sync,
  row: GhRun,
  o: { attempt: number; failures: CheckFailure[]; costUsd: number; ledger: Patch; discard: () => Promise<void> },
): Promise<Result | null> {
  const { s, ctx, cfg } = y;
  if (await pauseOf(s, cfg.repo)) return null;
  const budget = await ctx.services.get(Budget).check(s.space, { agentId: cfg.agentId, estimateMicrousd: FIX_ESTIMATE_MICROUSD });
  if (!budget.ok) return null;
  let pull: GhPull;
  try {
    pull = await withApi(s, (api) => api.pull(cfg.repo, cfg.prNumber));
  } catch (err) {
    ctx.log.warn({ err, repo: cfg.repo, pr: cfg.prNumber }, "github: could not read the pull request for another sync try; the sync ends");
    return null;
  }
  if (pull.head.sha.toLowerCase() !== row.headSha) return null;
  await o.discard();
  const save = async (patch: Patch) => {
    const saved = (await updateGhRun(s.space, row.id, { costUsd: o.costUsd, ...o.ledger, ...patch })) ?? (await getGhRun(s.space, row.id));
    if (!saved) throw new Error("The sync's ledger row is gone.");
    emitRun(s, saved);
    return answer(saved);
  };
  try {
    const started = await startTry(y, pull, { attempt: o.attempt, failures: o.failures });
    return await save({ runId: started.runId, sessionId: started.sessionId, attempts: o.attempt, message: `Try ${o.attempt} of ${cfg.attempts}: the merge broke ${o.failures.map((x) => `\`${x.command.slice(0, 120)}\``).join(", ")}.` });
  } catch (err) {
    const [state, reason, message] = startFailure(err);
    return settleRow(y, row, { state, reason, message, patch: { costUsd: o.costUsd, ...o.ledger } });
  }
}
