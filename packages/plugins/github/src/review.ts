// The review routine (contract §2.2), shared by the `github.review` node and the
// `github_review_pr` tool: the gate in order, the untrusted run on a pinned read checkout (G3),
// then the findings parsed, escaped and posted as ONE COMMENT review. Every outcome is a ledger row.
// The rubric (github-autofix design §2.5) picks the prompt and the findings version; the autonomous
// one also gets the ledger of earlier heads of the PR, so it does not raise a settled finding again.
// A fix commit that landed on the PR's own branch (design §2.2) is polvo's own head, but the
// autonomous rubric gives it one verifying review, counted against the caps like any other. The
// autonomous rubric puts each question in a thread of its own (`questions.ts`, design §2.4), and
// says once when the per-PR review cap stops it, and once when a clean review finds the PR ready
// to merge (`ready.ts`).
import {
  findGhRunForHead,
  findGhRunOfNode,
  getGhDaily,
  getGhPr,
  getGhRun,
  insertGhRun,
  listGhQuestions,
  listGhRepos,
  listGhRuns,
  seeGhPr,
  setGhPrRerun,
  updateGhRun,
  upsertGhRepo,
  type GhRun,
} from "@polvo/db/github";
import { claimGhQuota, isUniqueViolation } from "@polvo/db";
import {
  Audit,
  Budget,
  ManagedWorkspaces,
  Runs,
  type Origin,
  type ScopedServices as Services,
} from "@polvo/kernel";
import {
  GITHUB_DEFAULT_CAPS,
  GITHUB_FIX_BRANCH_RE,
  githubFindingsSchema,
  type GithubAnswerer,
  type GithubFindings,
  type GithubHarness,
  type GithubReviewRubric,
  type GithubRunReason,
} from "@polvo/shared";

import { isGithubError, type GhPull } from "./api.js";
import { isFork, PLUGIN_ID, shortError } from "./common.js";
import { contextOf, discussionOf } from "./context.js";
import { sayDailyCap } from "./daily-cap.js";
import { markedLedgerId } from "./mark.js";
import { cloneUrlOf } from "./env.js";
import { countFindings, droppedText, findingKeys, heldBackText, heldPermissionsText, parseFindings, scopeReReview } from "./findings.js";
import { buildReview, buildReviewsUsed, diffIndex, REVIEWS_MARKER_RE } from "./markdown.js";
import { LEDGER_LINES, reviewPrompt, type LedgerLine, type OpenLine } from "./prompt.js";
import { askQuestions } from "./questions.js";
import { sayReady } from "./ready.js";
import { sayTooLarge, tooLargeText } from "./size.js";
import { botIdOrNull, botUserId, emitRun, ownCommit, pauseOf, redactorOf, stackedOnOf, withApi, type Scope } from "./scope.js";
import { unreadableAs } from "./reads.js";
import { dayOf } from "./store.js";

export { isFork, PLUGIN_ID } from "./common.js";
/** Design §10.8: GitHub runs need a harness that implements the untrusted profile. */
export const UNTRUSTED_HARNESSES: readonly GithubHarness[] = ["claude"];
export const CURSOR_REFUSED =
  "Cursor can't run GitHub reviews safely yet. Pick Claude for this repo.";
/** What a review is assumed to cost when the budget is asked (micro-USD). */
export const REVIEW_ESTIMATE_MICROUSD = 300_000;
const ZERO_SHA = "0".repeat(40);

export interface ReviewRequest {
  repo: string;
  prNumber: number;
  /** Pinned head. Null (a tool): the PR's current head. */
  headSha: string | null;
  agentId: string;
  harness: GithubHarness;
  model?: string;
  reviewsPerDay: number;
  reviewsPerPr: number;
  /**
   * Reviews a day of pull requests from forks, counted apart: a fork's review never takes from
   * `reviewsPerDay` (#116). Absent: `GITHUB_DEFAULT_CAPS.forkReviewsPerDay`.
   */
  forkReviewsPerDay?: number;
  /** Absent: no size limit. Over it, the review is skipped (`too_large`) and the PR told once. */
  maxDiffLines?: number;
  origin: Origin;
  idempotencyKey: string;
  /** The trigger fired on a draft (its `includeDrafts` was on). */
  allowDraft: boolean;
  /** What the trigger said, used when the PR cannot be read. */
  hint?: { title: string; url: string; fromFork: boolean };
  /** Absent: `standard`. The tool always reviews with the standard rubric. */
  rubric?: GithubReviewRubric;
  /** "Who may answer" (#116): the reviewer reads their comments too, matched by id. Absent: none. */
  answerers?: GithubAnswerer[];
}

export type ReviewStep = { kind: "waiting"; row: GhRun } | { kind: "done"; row: GhRun };

const automationOf = (o: Origin) => (o.kind === "automation" ? o : null);

function message(reason: GithubRunReason, o: { day?: number; pr?: number; lines?: number; limit?: number; fork?: boolean } = {}): string {
  switch (reason) {
    case "paused":
      return "GitHub runs are paused.";
    case "stale_head":
      return "The pull request moved on before the review ran.";
    case "draft":
      return "The pull request is a draft.";
    case "own_commit":
      return "The head commit is polvo's own, so it isn't reviewed again.";
    case "duplicate":
      return "This commit already has a review from this automation.";
    case "pr_cap":
      return `This pull request had its ${o.pr ?? 0} reviews.`;
    case "daily_cap":
      return o.fork
        ? `Today's ${o.day ?? 0} reviews of pull requests from forks for this repo are used. More tomorrow.`
        : `Today's ${o.day ?? 0} reviews for this repo are used. More tomorrow.`;
    case "too_large":
      return tooLargeText(o.lines ?? 0, o.limit ?? 0);
    case "budget":
      return "The budget for this agent or the space is used up.";
    default:
      return reason;
  }
}

interface Ctx {
  s: Scope;
  services: Services;
  req: ReviewRequest;
  pull: GhPull | null;
}

/** The ledger row's fixed fields, from the PR when it was read. */
function baseRow(c: Ctx, source: "automation" | "tool" | "manual") {
  const a = automationOf(c.req.origin);
  const p = c.pull;
  return {
    kind: "review",
    source,
    harness: c.req.harness,
    fullName: c.req.repo,
    prNumber: c.req.prNumber,
    prTitle: p?.title ?? c.req.hint?.title ?? "",
    prUrl: p?.html_url ?? c.req.hint?.url ?? `${c.s.deps.env().gitBase}/${c.req.repo}/pull/${c.req.prNumber}`,
    headSha: (c.req.headSha ?? p?.head.sha ?? ZERO_SHA).toLowerCase(),
    fromFork: p ? isFork(p) : (c.req.hint?.fromFork ?? false),
    automationId: a?.automationId ?? null,
    automationRunId: a?.automationRunId ?? null,
    nodeId: a?.nodeId ?? null,
  };
}

async function record(c: Ctx, row: Parameters<typeof insertGhRun>[1]): Promise<GhRun> {
  const saved = await insertGhRun(c.s.space, row);
  emitRun(c.s, saved);
  return saved;
}

async function settle(c: Ctx, id: string, patch: Parameters<typeof updateGhRun>[2]): Promise<GhRun> {
  const row = (await updateGhRun(c.s.space, id, patch)) ?? (await getGhRun(c.s.space, id));
  if (!row) throw new Error("The review's ledger row is gone.");
  emitRun(c.s, row);
  return row;
}

const end = (c: Ctx, state: "skipped" | "failed", reason: GithubRunReason, text: string) =>
  record(c, { ...baseRow(c, "automation"), source: automationOf(c.req.origin) ? "automation" : "tool", state, reason, message: text, finishedAt: c.s.deps.now() }).then(
    (row): ReviewStep => ({ kind: "done", row }),
  );

/** A row this node wrote in an earlier attempt of the same automation run. */
async function earlier(c: Ctx): Promise<GhRun | null> {
  const a = automationOf(c.req.origin);
  if (!a) return null;
  return findGhRunOfNode(c.s.space, { automationRunId: a.automationRunId, nodeId: a.nodeId, kind: "review" });
}

/**
 * polvo's own head (R-05): the fix-branch name, or the bot's id AND this install's mark. Who opened
 * the PR does not count: with the owner's own token, the owner's PRs are still reviewed.
 */
async function ownHead(c: Ctx, pull: GhPull): Promise<boolean> {
  if (GITHUB_FIX_BRANCH_RE.test(pull.head.ref)) return true;
  return ownCommit(c.s, c.req.repo, pull.head.sha, await botUserId(c.s));
}

/**
 * The fix run that landed `sha` on PR `prNumber`'s own branch, or null. Only for a head already
 * known to be polvo's own (bot id AND valid mark): the mark names the fix run, whose row must say
 * it landed, on this PR, on the commit's only parent. Not a stacked fix branch.
 */
export async function landedFix(s: Scope, o: { repo: string; prNumber: number; headRef: string; sha: string }): Promise<GhRun | null> {
  if (GITHUB_FIX_BRANCH_RE.test(o.headRef)) return null;
  const commit = await withApi(s, (api) => api.commit(o.repo, o.sha));
  const id = markedLedgerId(commit);
  const parents = commit.parents ?? [];
  if (!id || parents.length !== 1 || !/^[0-9a-f-]{36}$/.test(id)) return null;
  const row = await getGhRun(s.space, id);
  const landed =
    row?.kind === "fix" &&
    row.delivered === "landed" &&
    row.fullName === o.repo &&
    row.prNumber === o.prNumber &&
    row.headSha === parents[0]!.sha.toLowerCase();
  return landed ? row : null;
}

/**
 * The trigger's side: a head polvo calls its own still fires when a fix landed it on this PR, so
 * the autonomous review can verify it. A ledger read first; GitHub is asked only when this PR has
 * a landed fix at all.
 */
export async function landedHead(s: Scope, pr: { fullName: string; number: number; headRef: string; headSha: string }): Promise<boolean> {
  const runs = await listGhRuns(s.space, { fullName: pr.fullName, prNumber: pr.number, limit: 100 });
  if (!runs.some((r) => r.kind === "fix" && r.delivered === "landed")) return false;
  const row = await landedFix(s, { repo: pr.fullName, prNumber: pr.number, headRef: pr.headRef, sha: pr.headSha }).catch((err: unknown) => {
    s.ctx.log.warn({ err, repo: pr.fullName, pr: pr.number, sha: pr.headSha }, "github: could not read whether a fix landed this head; treated as not");
    return null;
  });
  return row !== null;
}

/**
 * The daily cap a review of this pull request counts against: a fork's has its own (#116), so
 * outsiders' pull requests never use up the owner's reviews. At it, the review is skipped quietly:
 * a ledger row, no comment on the pull request (the owner's own cap says so, `sayCapped`).
 */
function dailyCap(req: ReviewRequest, pull: GhPull): { kind: "review" | "fork_review"; perDay: number; fork: boolean } {
  return isFork(pull)
    ? { kind: "fork_review", perDay: req.forkReviewsPerDay ?? GITHUB_DEFAULT_CAPS.forkReviewsPerDay, fork: true }
    : { kind: "review", perDay: req.reviewsPerDay, fork: false };
}

/** Gates 4 to 8. Null: go on. `source` may become `manual` (an owner's re-run). */
async function counters(c: Ctx, pull: GhPull): Promise<{ stop: ReviewStep } | { source: "automation" | "tool" | "manual" }> {
  const { s, req } = c;
  const a = automationOf(req.origin);
  let source: "automation" | "tool" | "manual" = a ? "automation" : "tool";
  const sha = pull.head.sha.toLowerCase();
  const day = dayOf(s.deps.now(), s.space.timezone);
  const { dup, pr, daily } = {
    dup: a
      ? await findGhRunForHead(s.space, { automationId: a.automationId, fullName: req.repo, prNumber: req.prNumber, headSha: sha, kind: "review" })
      : null,
    pr: await getGhPr(s.space, req.repo, req.prNumber),
    daily: await getGhDaily(s.space, req.repo, day),
  };
  if (dup) {
    if (pr?.rerunSha !== sha) return { stop: await end(c, "skipped", "duplicate", message("duplicate")) };
    source = "manual";
    await setGhPrRerun(s.space, req.repo, req.prNumber, null);
  }
  if ((pr?.reviews ?? 0) >= req.reviewsPerPr) {
    const stop = await end(c, "skipped", "pr_cap", message("pr_cap", { pr: req.reviewsPerPr }));
    await sayReviewsUsed(c, stop.row.id);
    return { stop };
  }
  const cap = dailyCap(req, pull);
  if ((cap.fork ? daily.forkReviews : daily.reviews) >= cap.perDay) {
    const stop = await end(c, "skipped", "daily_cap", message("daily_cap", { day: cap.perDay, fork: cap.fork }));
    await sayCapped(c, stop.row, cap);
    return { stop };
  }
  const lines = (pull.additions ?? 0) + (pull.deletions ?? 0);
  if (req.maxDiffLines !== undefined && lines > req.maxDiffLines) {
    const stop = await end(c, "skipped", "too_large", message("too_large", { lines, limit: req.maxDiffLines }));
    if (a) await sayTooLarge(s, { repo: req.repo, prNumber: req.prNumber, row: stop.row, lines, limit: req.maxDiffLines });
    return { stop };
  }
  const budget = await c.services.get(Budget).check(s.space, { agentId: req.agentId, estimateMicrousd: REVIEW_ESTIMATE_MICROUSD });
  if (!budget.ok) return { stop: await end(c, "skipped", "budget", message("budget")) };
  return { source };
}

/** Reads the PR, or ends the review with why it cannot. */
async function readPull(c: Ctx): Promise<GhPull | ReviewStep> {
  try {
    return await withApi(c.s, (api) => api.pull(c.req.repo, c.req.prNumber));
  } catch (err) {
    if (isGithubError(err) && err.kind === "not_found")
      return end(c, "skipped", "stale_head", "The pull request is gone, or the token cannot see it.");
    if (isGithubError(err) && (err.kind === "unauthorized" || err.kind === "forbidden"))
      return end(c, "failed", "token_problem", err.message);
    if (err instanceof Error && err.name === "NoToken") return end(c, "failed", "token_problem", err.message);
    throw err;
  }
}

/** Gates 0 to 8, then the run. */
export async function startReview(s: Scope, services: Services, req: ReviewRequest): Promise<ReviewStep> {
  const c: Ctx = { s, services, req, pull: null };
  const prior = await earlier(c);
  if (prior) {
    if (prior.runId || isTerminal(prior)) return step(prior);
    // Claimed but never started (the process stopped in between): end it rather than wait forever.
    return step(await settle(c, prior.id, { state: "failed", reason: "checkout_failed", message: "The review was interrupted before it started.", finishedAt: s.deps.now() }));
  }
  if (!UNTRUSTED_HARNESSES.includes(req.harness)) return end(c, "failed", "harness_error", CURSOR_REFUSED);
  if (await pauseOf(s, req.repo)) return end(c, "skipped", "paused", message("paused"));
  const read = await readPull(c);
  if (!("number" in read)) return read;
  const pull = read;
  c.pull = pull;
  // Only an open PR is recorded as seen: a closed one would be reopened in `gh_prs`, and a poll
  // whose list was read before this (`closeGhPrsExcept`'s `fetchedAt`) would leave it open.
  if (pull.state === "open") await forgetListEtag(s, req.repo, await seeGhPr(s.space, seenOf(req.repo, pull), s.deps.now()));
  if (pull.state !== "open" || (req.headSha && pull.head.sha.toLowerCase() !== req.headSha.toLowerCase()))
    return end(c, "skipped", "stale_head", message("stale_head"));
  if (pull.draft && !req.allowDraft && automationOf(req.origin)) return end(c, "skipped", "draft", message("draft"));
  // polvo's own head is not reviewed again, except a landed fix under the autonomous rubric: it
  // gets its one verifying review (a second one of the same head is a duplicate below).
  if (
    (await ownHead(c, pull)) &&
    !(req.rubric === "autonomous" && (await landedFix(s, { repo: req.repo, prNumber: req.prNumber, headRef: pull.head.ref, sha: pull.head.sha.toLowerCase() })))
  )
    return end(c, "skipped", "own_commit", message("own_commit"));
  const gate = await counters(c, pull);
  if ("stop" in gate) return gate.stop;
  return launch(c, pull, gate.source);
}

const isTerminal = (r: GhRun) => !["queued", "running"].includes(r.state);
const step = (row: GhRun): ReviewStep => (isTerminal(row) ? { kind: "done", row } : { kind: "waiting", row });

/**
 * A pull request this call read and recorded as seen, which the poll had closed (`reopened`): the
 * list's stored ETag is cleared, so the next poll reads the list in full and closes the row again
 * if GitHub has it closed. With the ETag kept, every later poll would be a 304 and the row would
 * stay open for good (#542, #545). The repository's rows in any letter case.
 */
export async function forgetListEtag(s: Scope, repo: string, seen: { reopened: boolean }): Promise<void> {
  if (!seen.reopened) return;
  const name = repo.toLowerCase();
  for (const row of await listGhRepos(s.space)) if (row.fullName.toLowerCase() === name && row.etag !== null) await upsertGhRepo(s.space, row.fullName, { etag: null });
}

export function seenOf(repo: string, p: GhPull) {
  return {
    fullName: repo,
    number: p.number,
    headSha: p.head.sha.toLowerCase(),
    headRef: p.head.ref,
    baseRef: p.base.ref,
    fromFork: isFork(p),
    draft: p.draft,
    title: p.title,
    url: p.html_url,
    authorLogin: p.user?.login ?? "",
    labels: p.labels.map((l) => l.name),
  };
}

/** Claims the head, takes the quota, pins the checkout and starts the untrusted run. */
async function launch(c: Ctx, pull: GhPull, source: "automation" | "tool" | "manual"): Promise<ReviewStep> {
  const { s, req } = c;
  let row: GhRun;
  try {
    row = await record(c, { ...baseRow(c, source), headSha: pull.head.sha.toLowerCase(), state: "queued" });
  } catch (err) {
    if (isUniqueViolation(err)) return end(c, "skipped", "duplicate", message("duplicate"));
    throw err;
  }
  const cap = dailyCap(req, pull);
  const refused = await claimGhQuota(s.space, {
    fullName: req.repo,
    prNumber: req.prNumber,
    day: dayOf(s.deps.now(), s.space.timezone),
    kind: cap.kind,
    perDay: cap.perDay,
    perPr: req.reviewsPerPr,
  });
  if (refused) {
    const said = message(refused, { day: cap.perDay, pr: req.reviewsPerPr, fork: cap.fork });
    const done = step(await settle(c, row.id, { state: "skipped", reason: refused, message: said, finishedAt: s.deps.now() }));
    if (refused === "pr_cap") await sayReviewsUsed(c, row.id);
    if (refused === "daily_cap") await sayCapped(c, done.row, cap);
    return done;
  }
  return run(c, pull, row);
}

/**
 * Today's cap held the review back (#451): an automation's review of the owner's own pull request
 * says so on it, once a day (`sayDailyCap`); the trigger tries it again after midnight
 * (`REVIEW_RETRIES`). A fork's stays quiet (`dailyCap`), and so does an agent's tool call, which
 * nothing tries again.
 */
async function sayCapped(c: Ctx, row: GhRun, cap: { perDay: number; fork: boolean }): Promise<void> {
  if (cap.fork || !automationOf(c.req.origin)) return;
  await sayDailyCap(c.s, { repo: c.req.repo, prNumber: c.req.prNumber, row, kind: "review", perDay: cap.perDay });
}

/**
 * "Review and fix issues" at its per-PR review cap: one plain comment on the PR, once (an earlier
 * row of this PR already stopped at the cap, or the comment is there: nothing). Never fails the
 * review; a failure is logged.
 */
async function sayReviewsUsed(c: Ctx, ledgerId: string): Promise<void> {
  const { s, req } = c;
  if (req.rubric !== "autonomous") return;
  try {
    const runs = await listGhRuns(s.space, { fullName: req.repo, prNumber: req.prNumber, limit: 100 });
    const mine = runs.find((r) => r.id === ledgerId);
    const before = (r: GhRun) =>
      !mine || r.createdAt < mine.createdAt || (r.createdAt.getTime() === mine.createdAt.getTime() && r.id < mine.id);
    if (runs.some((r) => r.kind === "review" && r.reason === "pr_cap" && r.id !== ledgerId && before(r))) return;
    const bot = await botIdOrNull(s);
    const said = await withApi(s, (api) => api.comments(req.repo, req.prNumber));
    if (said.some((k) => k.user?.id === bot && REVIEWS_MARKER_RE.test(k.body ?? ""))) return;
    await withApi(s, (api) => api.comment(req.repo, req.prNumber, buildReviewsUsed({ reviews: req.reviewsPerPr, ledgerId })));
  } catch (err) {
    s.ctx.log.warn({ err, repo: req.repo, pr: req.prNumber }, "github: could not say the review rounds are used");
  }
}

async function run(c: Ctx, pull: GhPull, row: GhRun): Promise<ReviewStep> {
  const { s, req, services } = c;
  const fail = (reason: GithubRunReason, text: string, state: "failed" | "skipped" = "failed") =>
    settle(c, row.id, { state, reason, message: text, finishedAt: s.deps.now() }).then(step);
  let workspaceId: string;
  try {
    ({ workspaceId } = await services.get(ManagedWorkspaces).ensure(s.space, {
      pluginId: PLUGIN_ID,
      key: req.repo,
      name: req.repo,
      cloneUrl: cloneUrlOf(s.deps.env(), req.repo),
      credentialSlot: "token",
    }));
    await upsertGhRepo(s.space, req.repo, { workspaceId });
  } catch (err) {
    return fail("checkout_failed", `The repository could not be prepared: ${shortError(err)}`);
  }
  const bot = await botIdOrNull(s);
  const [comments, context] = await Promise.all([
    withApi(s, (api) => api.comments(req.repo, req.prNumber)).catch(
      unreadableAs(s, { source: "comments", repo: req.repo, pr: req.prNumber, sha: row.headSha }, []),
    ),
    // The base's AGENTS.md and the linked issues (#259): the base is the PR's own, not the default.
    contextOf(s, { repo: req.repo, baseRef: pull.base.ref, body: pull.body ?? "", bot, listed: req.answerers }),
  ]);
  const rubric = req.rubric ?? "standard";
  const history = rubric === "autonomous" ? await historyOf(s, row) : null;
  const prompt = reviewPrompt({
    rubric,
    ledger: history?.ledger ?? [],
    reReview: history?.reReview ?? false,
    open: history?.open ?? [],
    repo: req.repo,
    prNumber: req.prNumber,
    headSha: row.headSha,
    baseRef: pull.base.ref,
    headRef: pull.head.ref,
    fromFork: row.fromFork,
    title: pull.title,
    body: pull.body ?? "",
    author: pull.user?.login ?? "",
    comments: discussionOf(comments, { bot, author: pull.user ?? null, listed: req.answerers }),
    context,
  });
  try {
    const started = await services.get(Runs).start(s.space, {
      agentId: req.agentId,
      prompt,
      origin: req.origin,
      harness: req.harness,
      ...(req.model ? { model: req.model } : {}),
      title: `Review ${req.repo}#${req.prNumber}`,
      idempotencyKey: `${req.idempotencyKey}:github-review`,
      // The diff and meta.json are against the PR's own base, which may not be the repository's default.
      checkout: { workspaceId, fetchRef: `refs/pull/${req.prNumber}/head`, sha: row.headSha, mode: "read", baseRef: pull.base.ref, ...(await stackedOnOf(s, req.repo, { prNumber: req.prNumber, baseRef: pull.base.ref })) },
      profile: "untrusted",
    });
    return step(await settle(c, row.id, { state: "running", runId: started.runId, sessionId: started.sessionId, startedAt: s.deps.now() }));
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "conflict" && /stale/i.test(shortError(err))) return fail("stale_head", message("stale_head"), "skipped");
    if (code === "unavailable" || code === "harness_unavailable") return fail("harness_error", shortError(err));
    return fail("checkout_failed", shortError(err));
  }
}

/**
 * What earlier reviews of this PR (other heads) found and what became of it, newest first: a
 * finding a fix acted on and delivered is `fixed`, a `major` left with its decision is `decided`, a
 * question is `asked` until the owner answers or drops it in its thread (`gh_questions`), then
 * `answered`. Minor findings nobody fixed are left out: raising them again is fair. A fix row lists
 * the findings it acted on; an older row without that list stands for every finding of its review,
 * as it did.
 */
export async function ledgerOf(s: Scope, row: Pick<GhRun, "fullName" | "prNumber" | "headSha">): Promise<LedgerLine[]> {
  return (await historyOf(s, row)).ledger;
}

/**
 * The PR's review history as a re-review sees it: whether an earlier head was already reviewed
 * (then this review is scoped, design §2.5 "re-reviews"), the settled ledger, the findings still
 * `open` (raised, not fixed, no decision) that the reviewer must check, and the key of every earlier
 * finding, so `scopeReReview` can tell a reported finding from a new one.
 */
export async function historyOf(
  s: Scope,
  row: Pick<GhRun, "fullName" | "prNumber" | "headSha">,
): Promise<{ reReview: boolean; ledger: LedgerLine[]; open: OpenLine[]; keys: Set<string> }> {
  const { runs, questions } = {
    runs: await listGhRuns(s.space, { fullName: row.fullName, prNumber: row.prNumber, limit: 100 }),
    questions: await listGhQuestions(s.space, { fullName: row.fullName, prNumber: row.prNumber }),
  };
  const settled = new Set(
    questions.filter((q) => ["answered", "fixed", "dropped"].includes(q.state)).map((q) => `${q.reviewRunId}:${q.findingIndex}`),
  );
  const keyOf = (f: { path: string | null; title: string }) => `${f.path ?? ""}\n${f.title}`;
  const fixedKeys = new Map<string, Set<string> | "all">();
  for (const r of runs) {
    if (r.kind !== "fix" || r.state !== "fixed" || !r.reviewRunId || fixedKeys.get(r.reviewRunId) === "all") continue;
    const acted = githubFindingsSchema.safeParse(r.findings);
    if (!acted.success) {
      fixedKeys.set(r.reviewRunId, "all");
      continue;
    }
    const keys = (fixedKeys.get(r.reviewRunId) as Set<string> | undefined) ?? new Set<string>();
    for (const f of acted.data.findings) keys.add(keyOf(f));
    fixedKeys.set(r.reviewRunId, keys);
  }
  const isFixed = (reviewId: string, f: { path: string | null; title: string }) => {
    const keys = fixedKeys.get(reviewId);
    return keys === "all" || (keys?.has(keyOf(f)) ?? false);
  };
  const ledger: LedgerLine[] = [];
  const open: OpenLine[] = [];
  const seen = new Set<string>();
  const keys = new Set<string>();
  let reReview = false;
  for (const r of runs) {
    if (r.kind !== "review" || r.headSha === row.headSha || !["posted", "escalated"].includes(r.state)) continue;
    reReview = true;
    const parsed = githubFindingsSchema.safeParse(r.findings);
    if (!parsed.success) continue;
    for (const [i, f] of parsed.data.findings.entries()) {
      for (const k of findingKeys(f)) keys.add(k);
      const decision = "decision" in f ? f.decision : null;
      const status: LedgerLine["status"] | null =
        f.severity === "needs_human"
          ? settled.has(`${r.id}:${i}`) ? "answered" : "asked"
          : isFixed(r.id, f) ? "fixed" : decision !== null ? "decided" : null;
      const key = keyOf(f);
      if (seen.has(key)) continue;
      seen.add(key);
      if (!status) {
        if (open.length < LEDGER_LINES) open.push({ severity: f.severity, category: f.category, path: f.path, line: f.line, title: f.title });
      } else if (ledger.length < LEDGER_LINES) {
        ledger.push({ status, severity: f.severity, path: f.path, line: f.line, title: f.title, decision });
      }
    }
  }
  return { reReview, ledger, open, keys };
}

/** After the run: parse, post, settle. `waiting` while the run is still going. */
export async function finishReview(
  s: Scope,
  services: Services,
  rowId: string,
  rubric: GithubReviewRubric = "standard",
): Promise<ReviewStep> {
  const row = await getGhRun(s.space, rowId);
  if (!row) throw new Error("The review's ledger row is gone.");
  if (isTerminal(row) || !row.runId) return step(row);
  const outcome = await services.get(Runs).wait(s.space, row.runId, { timeoutMs: 0 });
  if (!outcome) return { kind: "waiting", row };
  const c: Ctx = { s, services, req: requestOf(row), pull: null };
  const cost = outcome.costMicrousd / 1e6;
  const done = (patch: Parameters<typeof updateGhRun>[2]) =>
    settle(c, row.id, { costUsd: cost, finishedAt: s.deps.now(), ...patch }).then(step);
  if (outcome.state !== "succeeded")
    return done({ state: "failed", reason: "harness_error", message: `The review run ended ${outcome.state}${outcome.endReason ? ` (${outcome.endReason})` : ""}.` });
  // The whole answer: the summary is clipped, and a long one loses its findings block's end.
  const parsed = parseFindings(outcome.answer ?? outcome.summary, rubric);
  if (!parsed.ok) return done({ state: "failed", reason: "invalid_output", message: parsed.error });
  for (const d of parsed.dropped)
    s.ctx.log.warn({ ledgerId: row.id, path: d.path, issue: d.issue }, "github: dropped a malformed finding");
  // Who is allowed to do something is the owner's call (#258): the parser held each such finding as a question.
  for (const h of parsed.held) {
    const f = parsed.findings.findings[h.index]!;
    s.ctx.log.warn({ ledgerId: row.id, path: f.path, title: f.title, was: h.severity }, "github: sent a permission finding to the owner");
  }
  // A re-review is scoped (design §2.5): a new finding that maps to no earlier one is posted only
  // when it blocks the merge. The prompt asks for that; this holds it whatever the reviewer wrote.
  const history = rubric === "autonomous" ? await historyOf(s, row) : null;
  const scoped = history?.reReview ? scopeReReview(parsed.findings, history.keys) : { findings: parsed.findings, heldBack: [] };
  for (const f of scoped.heldBack)
    s.ctx.log.info({ ledgerId: row.id, path: f.path, title: f.title }, "github: held back a new non-blocking finding on a re-review");
  const counts = countFindings(scoped.findings);
  const kept = { findings: scoped.findings, minor: counts.minor, needsHuman: counts.needsHuman };
  if (await pauseOf(s, row.fullName)) return done({ ...kept, state: "skipped", reason: "paused", message: "Paused before the review was posted." });
  return post(c, row, {
    ...kept,
    major: counts.major,
    dropped: parsed.dropped.length,
    heldBack: scoped.heldBack.length,
    held: parsed.held.length,
    rubric,
    done,
  });
}

/** What the host did to the reviewer's findings, for the ledger message: dropped, held back, sent to the owner. */
function notesOf(o: { dropped: number; heldBack?: number; held?: number }): string[] {
  const notes: string[] = [];
  if (o.dropped) notes.push(droppedText(o.dropped));
  if (o.heldBack) notes.push(heldBackText(o.heldBack));
  if (o.held) notes.push(heldPermissionsText(o.held));
  return notes;
}

function requestOf(row: GhRun): ReviewRequest {
  return {
    repo: row.fullName,
    prNumber: row.prNumber,
    headSha: row.headSha,
    agentId: "",
    harness: row.harness === "cursor" ? "cursor" : "claude",
    reviewsPerDay: 0,
    reviewsPerPr: 0,
    origin: row.automationId && row.automationRunId && row.nodeId
      ? { kind: "automation", automationId: row.automationId, automationRunId: row.automationRunId, nodeId: row.nodeId }
      : { kind: "owner", userId: "" },
    idempotencyKey: row.id,
    allowDraft: true,
  };
}

async function post(
  c: Ctx,
  row: GhRun,
  o: {
    findings: GithubFindings;
    minor: number;
    /** Version 2 only; 0 for the standard rubric. */
    major: number;
    needsHuman: number;
    /** Findings dropped as malformed (review M1); named in the ledger message. */
    dropped: number;
    /** New non-blocking findings a re-review held back (`scopeReReview`); named in the ledger message. */
    heldBack?: number;
    /** `permissions` findings the host sent to the owner (`holdPermissions`); named in the ledger message. */
    held?: number;
    rubric: GithubReviewRubric;
    done: (patch: Parameters<typeof updateGhRun>[2]) => Promise<ReviewStep>;
  },
): Promise<ReviewStep> {
  const { s, services } = c;
  const kept = { findings: o.findings, minor: o.minor, needsHuman: o.needsHuman };
  try {
    const pull = await withApi(s, (api) => api.pull(row.fullName, row.prNumber));
    if (pull.state !== "open" || pull.head.sha.toLowerCase() !== row.headSha)
      return o.done({ ...kept, state: "skipped", reason: "stale_head", message: "The pull request moved on while the review ran; nothing was posted." });
    const files = await withApi(s, (api) => api.pullFiles(row.fullName, row.prNumber));
    // The autonomous rubric asks each question in a thread of its own; a fork gets no answer loop.
    const threads = o.rubric === "autonomous" && !row.fromFork && o.needsHuman > 0;
    const built = buildReview({ findings: o.findings, diff: diffIndex(files), ledgerId: row.id, redact: redactorOf(services), questionsApart: threads });
    const posted = await withApi(s, (api) => api.review(row.fullName, row.prNumber, { commitId: row.headSha, ...built }));
    if (threads)
      await askQuestions(s, services, { review: row, findings: o.findings, files }).catch((err: unknown) =>
        s.ctx.log.warn({ err, repo: row.fullName, pr: row.prNumber, sha: row.headSha }, "github: could not ask the review's questions"),
      );
    const escalated = o.needsHuman > 0;
    const message = escalated
      ? `${o.needsHuman} finding${o.needsHuman === 1 ? " needs" : "s need"} a person.`
      : o.major
        ? `${o.minor + o.major} thing${o.minor + o.major === 1 ? "" : "s"} to fix.`
        : o.minor ? `${o.minor} small thing${o.minor === 1 ? "" : "s"}.` : "Looks good. Nothing to add.";
    const result = await o.done({
      ...kept,
      state: escalated ? "escalated" : "posted",
      reason: escalated ? "needs_human" : null,
      message: [message, ...notesOf(o)].join(" "),
      reviewUrl: posted.html_url,
    });
    // "Review and fix issues" with nothing left on this head: the one ready comment (design §2.6).
    if (o.rubric === "autonomous" && !escalated && o.minor + o.major === 0)
      await sayReady(s, result.row).catch((err: unknown) =>
        s.ctx.log.warn({ err, repo: row.fullName, pr: row.prNumber, sha: row.headSha }, "github: could not say the pull request is ready"),
      );
    await services.maybe(Audit)?.write(s.space, {
      actor: row.automationId ? { kind: "automation", automationId: row.automationId } : { kind: "system" },
      action: "github.review.post",
      target: `${row.fullName}#${row.prNumber}`,
      detail: { repo: row.fullName, pr: row.prNumber, sha: row.headSha, ledgerId: row.id, automationRunId: row.automationRunId },
    });
    return result;
  } catch (err) {
    if (isGithubError(err) && (err.kind === "unauthorized" || err.kind === "forbidden"))
      return o.done({ ...kept, state: "failed", reason: "token_problem", message: err.message });
    return o.done({ ...kept, state: "failed", reason: "post_failed", message: shortError(err) });
  }
}
