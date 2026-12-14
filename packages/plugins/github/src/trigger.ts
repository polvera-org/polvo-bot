// `github.pull_request` (contract §2.1): polls a repo's open PRs through the kernel poller
// (`ctx.jobs`, G4), with the stored ETag, and fires once per head commit per automation
// (`<repo>#<n>@<sha>`, `overlap: "allow"`, G9). Polvo's own heads are skipped by the fix-branch
// name, or by the bot's user id AND this install's mark on the `Auto-Run:` trailer (`mark.ts`),
// except a fix commit that landed on the PR's own branch: it fires once, for its verifying review.
// Every tick (after a sleep too) at most `catchUp` PRs fire, newest head first; the rest fire on
// later ticks. With `answered` in its events (github-autofix design §2.4), a PR with open questions
// also has its review threads read each tick (`questions.ts`); answers that settled for the
// debounce fire once, as one run, keyed by the questions they answer. The CI watch (github-loop
// design §3.2) reads GitHub CI on each open PR's head until it finishes: green asks `sayReady` again
// for a clean review of that head; red re-runs the failed jobs once (Actions write) and, still red,
// fires `ci_failed` once per head for automations that list it; CI GitHub never started (`not_run`)
// is read again slowly, with no re-run and no firing. Where a fix or sync of the head waited for CI
// that did not run or could not be read (`ci_not_run`, `ci-pause.ts`), CI turning green (or none) fires that work again
// once (`ci_resumed` for the fix, `base_sync` for the sync); red goes the `ci_failed` way. The base
// watch (design §4.2): with `base_sync` in its events, a new head that is behind its base (where branch protection wants it
// up to date) or conflicts with it fires `base_sync` instead of the review, once per head and base;
// once that sync has ended without moving the head, the head gets its review. A head whose review
// was skipped for a reason that passes by itself (`REVIEW_RETRIES`) fires again once it has passed,
// under a key of its own (`retryKey`): once per skip and day; so does a fix or sync of the head skipped
// for a busy branch or the daily cap (`FIX_RETRIES`, #542), once the branch is free or the day turned. With `onlyLabel` (#235), a PR without
// that label fires nothing and its CI and threads are not read; labelled later, its current head
// fires on the next poll (the list's ETag changes with a label). Polling only.
import {
  getGhIdentity,
  getGhRepo,
  listGhPrsCiDue,
  listGhRuns,
  listOpenGhPrs,
  markGhQuestionsFired,
  setGhPrCi,
  setGhPrHeadOwn,
  upsertGhRepo,
  type GhPr,
  type GhPrCiPatch,
  type GhRun,
} from "@polvo/db/github";
import { recordGhPoll } from "@polvo/db";
import { Sandbox, type Disposable, type TriggerContext } from "@polvo/kernel";
import {
  GITHUB_FIX_BRANCH_RE,
  githubPullRequestPayload,
  type GithubPullRequestPayload,
  type GithubPullRequestTriggerConfig,
} from "@polvo/shared";

import { isGithubError, type GhPull } from "./api.js";
import { sandboxCacheKey } from "./checks.js";
import { shortError } from "./common.js";
import { githubSubjectRef } from "./eval-provenance.js";
import { answersWaitForCi, pausedWork } from "./ci-pause.js";
import { ciBackoff, ciOfHead, CI_REVIEW_WAIT_MS, CI_UNREADABLE_RETRY_MS, unreadToStore, type CiState } from "./ci.js";
import { mayRerunCi, storedScopes } from "./connection.js";
import { dueAnswers, readAnswers } from "./questions.js";
import { busyReason, sayFree } from "./busy.js";
import { markSwept, sweepDue } from "./sweep.js";
import { dayOf, isBusySkip, nextMidnight, skippedAt } from "./store.js";
import { readFailed } from "./reads.js";
import { cleanReviewOf, sayReady } from "./ready.js";
import { landedHead, seenOf } from "./review.js";
import { botIdOrNull, hasToken, ownCommit, withApi, type Scope } from "./scope.js";

type Outcome = "ok" | "not_modified" | "rate_limited" | "error";

export const POLL_BACKOFF = { baseMs: 60_000, maxMs: 30 * 60_000 };
export const POLL_JITTER = 0.3;

interface Armed {
  /** The head each PR last fired with, for this automation (the trigger key makes it exactly-once anyway). */
  fired: Map<number, string>;
  /** `<pr>@<head>`: ticks GitHub was still computing whether the head merges (`mergeable: null`). */
  unknownMerge?: Map<string, number>;
  /** `<pr>@<head>:<base>`: when a `base_sync` was first fired for it (a sync that never wrote a row). */
  syncFired?: Map<string, number>;
  ticks: number;
  /** Answers fired (`<question id>@<answered at>`): not fired again in a bigger set. */
  answered?: Set<string>;
  /** Retry keys of skipped reviews fired by this poller (`retryKey`): not asked for twice. */
  again?: Set<string>;
}

async function note(
  s: Scope,
  repo: string,
  o: { outcome: Outcome; message: string | null; openPrs?: number; nextInMs: number; etag?: string | null },
): Promise<void> {
  const now = s.deps.now();
  await upsertGhRepo(s.space, repo, {
      lastPollAt: now,
      lastPollOutcome: o.outcome,
      lastPollMessage: o.message,
      nextPollAt: new Date(now.getTime() + o.nextInMs),
      ...(o.openPrs !== undefined ? { lastPollOpenPrs: o.openPrs } : {}),
      ...(o.etag !== undefined ? { etag: o.etag } : {}),
    });
}

/** Drops the sandbox cache of PRs that closed. Best effort: a cache left behind ages out anyway. */
async function dropCaches(s: Scope, repo: string, closed: number[]): Promise<void> {
  if (!closed.length) return;
  const sandbox = s.ctx.services.maybe(Sandbox);
  if (!sandbox) return;
  for (const n of closed)
    await sandbox.dropCache(s.space, { pluginId: s.ctx.pluginId, key: sandboxCacheKey(repo, n) }).catch((err: unknown) =>
      s.ctx.log.warn({ err, repo, pr: n }, "github: could not drop a closed PR's sandbox cache"),
    );
}

/**
 * Refreshes the stored open PRs from GitHub. Null when GitHub said nothing changed (304). A PR seen
 * after the list was read and missing from it stays open (`recordGhPoll`'s `deferred`); the ETag is
 * then not kept, so the next poll reads the list in full and closes it if it closed meanwhile, even
 * when that list is the same as this one.
 */
async function refresh(s: Scope, repo: string): Promise<{ etag: string | null } | null> {
  const row = await getGhRepo(s.space, repo);
  const fetchedAt = s.deps.now();
  // The first poll after the upgrade reads the list in full whatever the stored ETag says (#542).
  const sweeping = sweepDue(s, repo);
  const answer = await withApi(s, (api) => api.openPulls(repo, sweeping ? null : (row?.etag ?? null)));
  if (!answer) return null;
  const now = s.deps.now();
  const { closed, deferred } = await recordGhPoll(s.space, repo, answer.pulls.map((p) => seenOf(repo, p)), now, fetchedAt);
  if (sweeping) await markSwept(s, repo);
  for (const prNumber of closed) {
    try {
      s.ctx.events.emit("github.pull.closed", { spaceId: s.space.id, repo, prNumber });
      s.ctx.events.emit("evals.subject.ready", {
        spaceId: s.space.id,
        source: "github",
        ref: githubSubjectRef(repo, prNumber),
        kind: "code_change",
      });
    } catch (err) {
      s.ctx.log.warn({ err, repo, prNumber }, "github: could not publish a closed PR");
    }
  }
  await dropCaches(s, repo, closed);
  return { etag: deferred.length ? null : answer.etag };
}

/**
 * The bot's own head? The fix-branch name, or the bot's id AND this install's mark (R-05). Checked
 * once per head and remembered; not remembered while the bot's id is unknown.
 */
async function own(s: Scope, pr: GhPr, bot: number | null): Promise<boolean> {
  if (GITHUB_FIX_BRANCH_RE.test(pr.headRef)) return true;
  if (pr.headOwn !== null) return pr.headOwn;
  if (bot === null) return false;
  const mine = await ownCommit(s, pr.fullName, pr.headSha, bot);
  await setGhPrHeadOwn(s.space, pr.fullName, pr.number, pr.headSha, mine);
  return mine;
}

/**
 * The automation acts on this PR (#235): no `onlyLabel`, or the PR carries it in any letter case
 * (GitHub's label names are case-insensitive). Filters the trigger only: a review a person asks
 * for is not held back by it.
 */
function labelled(pr: GhPr, config: GithubPullRequestTriggerConfig): boolean {
  const want = config.onlyLabel.toLowerCase();
  return !want || pr.labels.some((l) => l.toLowerCase() === want);
}

/** Into the trigger's base branch, when it names one, and labelled as it asks. */
const inScope = (pr: GhPr, config: GithubPullRequestTriggerConfig): boolean =>
  (!config.baseBranch || pr.baseRef === config.baseBranch) && labelled(pr, config);

/**
 * Whether a head fires the review. A pull request from a fork only where the trigger reviews forks
 * (`forks: review`, #116): by default (`skip`, also an automation saved before the setting) anyone
 * outside the repository could open one, so it fires nothing, quietly, not even a retry.
 */
function wanted(pr: GhPr, config: GithubPullRequestTriggerConfig, now: Date): boolean {
  if (!(config.events as readonly string[]).includes(pr.event)) return false;
  if (pr.fromFork && config.forks !== "review") return false;
  if (!inScope(pr, config)) return false;
  if (pr.draft && !config.includeDrafts) return false;
  return now.getTime() - pr.firstSeenHeadAt.getTime() >= config.debounceMinutes * 60_000;
}

export function payloadOf(pr: GhPr, seenAt: Date): GithubPullRequestPayload {
  return githubPullRequestPayload.parse({
    repo: pr.fullName,
    prNumber: pr.number,
    prTitle: pr.title,
    prUrl: pr.url,
    headSha: pr.headSha,
    headRef: pr.headRef,
    baseRef: pr.baseRef,
    fromFork: pr.fromFork,
    draft: pr.draft,
    authorLogin: pr.authorLogin,
    event: pr.event,
    seenAt: seenAt.toISOString(),
  });
}

/** Why the tick cannot poll, or null. */
async function blocked(s: Scope, repo: string): Promise<string | null> {
  if (s.ctx.config.paused === true) return "Paused for every repository.";
  const row = await getGhRepo(s.space, repo);
  if (row?.paused) return "Paused for this repository.";
  if (!(await hasToken(s))) return "No GitHub token. Connect the bot account in Settings › GitHub.";
  return null;
}

/**
 * Review skips that pass by themselves, and when the same head may be tried again: the next local
 * midnight for the daily cap and the budget, at once for a pause (a paused repo is not polled, so
 * a tick that gets here is past it). As `DEFERRED_REFUSALS` for a fix of answers. The rest is not
 * tried again here: `too_large` and `pr_cap` wait on the owner ("Try again"), a new head, a
 * draft made ready or polvo's own commit fire by themselves or not at all.
 */
export const REVIEW_RETRIES: Readonly<Record<string, "midnight" | "now">> = {
  daily_cap: "midnight",
  budget: "midnight",
  paused: "now",
};

/**
 * The key a skipped review's retry fires with: the skip's ledger row and the local day. The
 * automation's runs are unique by key, so one skip is tried again at most once a day however
 * often the poll comes round, in this process (`Armed.again`) or the next; a retry skipped in turn
 * writes a new row, which waits for its own reason to pass.
 */
const retryKey = (pr: GhPr, skip: GhRun, day: string) => `${pr.fullName}#${pr.number}@${pr.headSha}:again:${skip.id}:${day}`;

/**
 * The skip a head already fired for may be tried again from, or null. Only when this automation's
 * newest review of the head is such a skip (`REVIEW_RETRIES`) whose time has come, and nothing of
 * the PR is queued or running. A ledger read; GitHub is not asked.
 */
async function retryDue(s: Scope, pr: GhPr, automationId: string, now: Date): Promise<GhRun | null> {
  const runs = await listGhRuns(s.space, { fullName: pr.fullName, prNumber: pr.number, limit: 50 });
  if (runs.some((r) => r.state === "queued" || r.state === "running")) return null;
  const newest = runs.find((r) => r.kind === "review" && r.headSha === pr.headSha && r.automationId === automationId);
  const when = newest?.state === "skipped" && newest.reason ? REVIEW_RETRIES[newest.reason] : undefined;
  if (!newest || !when) return null;
  const from = when === "midnight" ? nextMidnight(skippedAt(newest), s.space.timezone) : newest.createdAt;
  return now.getTime() >= from.getTime() ? newest : null;
}

/**
 * Fix and base-sync skips that pass by themselves (#542), and when the same head may be tried
 * again: once `busyReason` finds the branch free (`free`: a busy skip, `isBusySkip`), or after the
 * next local midnight (the daily cap). Asked afresh each tick; the stored reason is never trusted.
 * The fix of answers is not here: `deferAnswers` fires it again.
 */
export const FIX_RETRIES: Readonly<Record<string, "free" | "midnight">> = {
  stale_head: "free",
  daily_cap: "midnight",
};

/** A skip of `FIX_RETRIES`: a busy `stale_head`, or the daily cap. */
const retryableSkip = (r: GhRun): "free" | "midnight" | null => {
  const when = r.state === "skipped" && r.reason ? FIX_RETRIES[r.reason] : undefined;
  if (when === "free") return isBusySkip(r) ? "free" : null;
  return when ?? null;
};

/**
 * The fix or sync a head may be tried again from, or null: this automation's newest fix (or sync)
 * of the PR's current head is a `FIX_RETRIES` skip whose time has come, and nothing of the PR is
 * queued or running. A fix only of a review's findings (`minor` set: the `all` and `minor` scopes;
 * answers and CI have their own way back), with the review it came from. A head that moved since
 * the skip has its own firing. The busy check reads GitHub, and only once the ledger says so.
 */
async function fixRetryDue(
  s: Scope,
  pr: GhPr,
  automationId: string,
  now: Date,
  asked: ReadonlySet<string>,
): Promise<{ kind: "fix" | "sync"; skip: GhRun; key: string } | null> {
  const runs = await listGhRuns(s.space, { fullName: pr.fullName, prNumber: pr.number, limit: 50 });
  if (runs.some((r) => r.state === "queued" || r.state === "running")) return null;
  const mine = (kind: string) => runs.find((r) => r.kind === kind && r.headSha === pr.headSha && r.automationId === automationId);
  for (const kind of ["fix", "sync"] as const) {
    const skip = mine(kind);
    const when = skip ? retryableSkip(skip) : null;
    if (!skip || !when) continue;
    if (kind === "fix" && (!skip.reviewRunId || skip.minor <= 0)) continue;
    if (when === "midnight" && now.getTime() < nextMidnight(skippedAt(skip), s.space.timezone).getTime()) continue;
    const key = fixRetryKey(pr, skip, dayOf(now, s.space.timezone));
    if (asked.has(key)) continue;
    if (when === "free" && (await busyReason(s, { repo: pr.fullName, prNumber: pr.number, headRef: pr.headRef, headSha: pr.headSha }))) continue;
    return { kind, skip, key };
  }
  return null;
}

/**
 * The key a skipped fix's or sync's retry fires with: the skip's ledger row, and for the daily cap
 * the local day too. One retry per skip however often the poll comes round; a retry skipped in
 * turn writes a new row, which waits for its own reason to pass.
 */
const fixRetryKey = (pr: GhPr, skip: GhRun, day: string) =>
  `${pr.fullName}#${pr.number}@${pr.headSha}:${skip.kind}-again:${skip.id}${skip.reason === "daily_cap" ? `:${day}` : ""}`;

/**
 * Fires a retry of `FIX_RETRIES`: the fix as `ci_resumed` (the review's findings on this head,
 * with no second review, the step "Review and fix issues" has for it), the sync as `base_sync`
 * when GitHub still says the head is behind or in conflict. Each only for an automation that lists
 * the event. True when it fired.
 */
async function fireRetry(
  s: Scope,
  tctx: TriggerContext<GithubPullRequestTriggerConfig>,
  pr: GhPr,
  due: { kind: "fix" | "sync"; skip: GhRun; key: string },
  now: Date,
): Promise<boolean> {
  const events = tctx.config.events as readonly string[];
  const { key } = due;
  if (due.kind === "fix") {
    if (!events.includes("ci_resumed")) return false;
    const payload = githubPullRequestPayload.parse({ ...payloadOf(pr, now), event: "ci_resumed", reviewId: due.skip.reviewRunId });
    await tctx.fire({ key, payload, overlap: "allow" });
    return true;
  }
  if (!events.includes("base_sync")) return false;
  const sync = await syncPayload(s, pr, now, "the sync that waited for a busy branch is not started");
  if (!sync) return false;
  await tctx.fire({ key: `${key}:base:${sync.baseSha}`, payload: sync.payload, overlap: "allow" });
  return true;
}

/** One poll of one repo for one automation. */
export async function pollOnce(
  s: Scope,
  tctx: TriggerContext<GithubPullRequestTriggerConfig>,
  armed: Armed,
  _info: { overdueBy: number },
): Promise<void | { nextInMs?: number }> {
  const { config } = tctx;
  const repo = config.repo;
  const interval = config.pollSeconds * 1000;
  const why = await blocked(s, repo);
  if (why) return note(s, repo, { outcome: "error", message: why, nextInMs: interval });
  let outcome: Outcome = "ok";
  try {
    const fresh = await refresh(s, repo);
    if (fresh) await note(s, repo, { outcome: "ok", message: null, nextInMs: interval, etag: fresh.etag });
    else outcome = "not_modified";
  } catch (err) {
    if (isGithubError(err) && err.kind === "rate_limited") {
      const wait = Math.max(interval, (err.resetAt?.getTime() ?? 0) - s.deps.now().getTime());
      await note(s, repo, { outcome: "rate_limited", message: err.message, nextInMs: wait });
      return { nextInMs: wait };
    }
    await note(s, repo, { outcome: "error", message: shortError(err), nextInMs: interval });
    throw err; // the kernel backs off and counts the failure
  }
  const now = s.deps.now();
  const open = await listOpenGhPrs(s.space, repo);
  armed.ticks++;
  const candidates = open.filter((pr) => armed.fired.get(pr.number) !== pr.headSha && wanted(pr, config, now));
  const bot = candidates.length ? await botIdOrNull(s) : null;
  // At most `catchUp` PRs per tick, every tick (R-13): 30 PRs from a dependency bot fire over
  // several ticks, newest head first, never all at once. The rest stay for the next ticks.
  const firing: GhPr[] = [];
  for (const pr of candidates) {
    if (firing.length >= config.catchUp) break;
    if (!(await own(s, pr, bot)) || (await landedHead(s, pr))) firing.push(pr);
  }
  const syncs = (config.events as readonly string[]).includes("base_sync");
  for (const pr of firing) {
    const base = syncs ? await baseWatch(s, pr, armed) : { kind: "review" as const };
    if (base.kind === "wait") continue;
    if (base.kind === "sync") {
      // Not marked fired: once the sync ends without a new head, the next tick reviews this one.
      const payload = githubPullRequestPayload.parse({ ...payloadOf(pr, now), event: "base_sync", baseSha: base.baseSha, baseState: base.state });
      await tctx.fire({ key: `${repo}#${pr.number}@${pr.headSha}:base:${base.baseSha}`, payload, overlap: "allow" });
      continue;
    }
    await tctx.fire({ key: `${repo}#${pr.number}@${pr.headSha}`, payload: payloadOf(pr, now), overlap: "allow" });
    armed.fired.set(pr.number, pr.headSha);
  }
  // Heads fired on an earlier tick whose review was skipped for a reason that has passed: once
  // more, within what is left of this tick's `catchUp`.
  const asked = (armed.again ??= new Set());
  let again = firing.length;
  for (const pr of open) {
    if (again >= config.catchUp) break;
    if (firing.includes(pr) || armed.fired.get(pr.number) !== pr.headSha || !wanted(pr, config, now)) continue;
    const skip = await retryDue(s, pr, tctx.automation.id, now);
    const key = skip ? retryKey(pr, skip, dayOf(now, s.space.timezone)) : null;
    if (!key || asked.has(key)) continue;
    await tctx.fire({ key, payload: payloadOf(pr, now), overlap: "allow" });
    asked.add(key);
    again++;
  }
  // Fixes and syncs of a head skipped for a busy branch or the daily cap, once that has passed
  // (#542): once more, within what is left of `catchUp`. Forks get no fix; `wanted` keeps the
  // trigger's own filters (label, base branch, drafts).
  for (const pr of open) {
    if (again >= config.catchUp) break;
    if (firing.includes(pr) || pr.fromFork || !wanted(pr, config, now)) continue;
    const due = await fixRetryDue(s, pr, tctx.automation.id, now, asked);
    if (!due) continue;
    asked.add(due.key);
    if (!(await fireRetry(s, tctx, pr, due, now))) continue;
    if (retryableSkip(due.skip) === "free") await sayFree(s, s.ctx.log, { repo: pr.fullName, prNumber: pr.number });
    again++;
  }
  if ((config.events as readonly string[]).includes("answered")) await answers(s, tctx, armed, open, now);
  await watchCi(s, tctx, now);
  await note(s, repo, { outcome, message: null, openPrs: open.length, nextInMs: interval });
}

/** Ticks a head may wait for GitHub to say whether it merges, before it is reviewed anyway. */
export const MERGEABLE_WAIT_TICKS = 2;
/** How long a head a sync updated may stay before it is reviewed as it is. */
export const SYNC_SETTLE_MS = 10 * 60_000;

type BaseWatch = { kind: "review" } | { kind: "wait" } | { kind: "sync"; state: "behind" | "dirty"; baseSha: string };

/**
 * Whether a new head needs its base first (github-loop design §4.2). A sync of this head that is
 * queued or running, or one that updated it in the last `SYNC_SETTLE_MS`: wait (the head is about
 * to move). So does a fix of this head still queued or running: a sync beside it would be wasted
 * (github-loop review #4). A sync that ended otherwise, or long ago: review.
 * Else GitHub's word: `dirty` (a conflict) or `behind` (protection wants it up to date) syncs;
 * still computing (`mergeable: null`) waits up to `MERGEABLE_WAIT_TICKS` ticks; anything else, or
 * a pull GitHub would not give, reviews. Forks never sync.
 */
async function baseWatch(s: Scope, pr: GhPr, armed: Armed): Promise<BaseWatch> {
  if (pr.fromFork) return { kind: "review" };
  const runs = await listGhRuns(s.space, { fullName: pr.fullName, prNumber: pr.number, limit: 50 });
  const synced = runs.filter((r) => r.kind === "sync" && r.headSha === pr.headSha);
  const live = (r: GhRun) => r.headSha === pr.headSha && (r.state === "queued" || r.state === "running");
  if (runs.some((r) => (r.kind === "sync" || r.kind === "fix") && live(r))) return { kind: "wait" };
  // GitHub's update-branch answers before it moves the head: give it a while. A merge pull request
  // into a held head (#414, `delivered: "stacked"`) leaves the head as it is: nothing to wait for.
  const now = s.deps.now().getTime();
  const moving = (r: GhRun) => r.state === "fixed" && r.delivered !== "stacked";
  if (synced.some((r) => moving(r) && now - (r.finishedAt ?? r.createdAt).getTime() < SYNC_SETTLE_MS)) return { kind: "wait" };
  if (synced.length) return { kind: "review" };
  let pull: GhPull;
  try {
    pull = await withApi(s, (api) => api.pull(pr.fullName, pr.number));
  } catch (err) {
    s.ctx.log.warn({ err, repo: pr.fullName, pr: pr.number, sha: pr.headSha }, "github: could not read whether the head merges");
    return { kind: "review" };
  }
  if (pull.head.sha.toLowerCase() !== pr.headSha) return { kind: "wait" };
  const key = `${pr.number}@${pr.headSha}`;
  const waits = (armed.unknownMerge ??= new Map());
  if (pull.mergeable === null && (waits.get(key) ?? 0) < MERGEABLE_WAIT_TICKS) {
    waits.set(key, (waits.get(key) ?? 0) + 1);
    return { kind: "wait" };
  }
  waits.delete(key);
  const state = pull.mergeable_state;
  if (state !== "dirty" && state !== "behind") return { kind: "review" };
  const baseSha = pull.base.sha.toLowerCase();
  // A sync fired for this head and base that never wrote its ledger row (its run failed before the
  // node did, or the automation routes `base_sync` elsewhere): the same key never fires again, so
  // after `SYNC_SETTLE_MS` the head is reviewed as it is rather than never.
  const fired = (armed.syncFired ??= new Map());
  const firedKey = `${pr.number}@${pr.headSha}:${baseSha}`;
  const at = fired.get(firedKey);
  if (at === undefined) fired.set(firedKey, now);
  else if (now - at >= SYNC_SETTLE_MS) {
    fired.delete(firedKey);
    s.ctx.log.warn({ repo: pr.fullName, pr: pr.number, sha: pr.headSha }, "github: the base sync left no trace; reviewing the head as it is");
    return { kind: "review" };
  }
  return { kind: "sync", state, baseSha };
}

/**
 * A PR with a review, fix or sync still queued or running: `ci_failed` waits (that run gets CI
 * data). Else the newest review of the PR, whatever its head, for the CI fix's ledger row (`ci`
 * scope), or null when it has none: `ci_failed` then waits too, since "Fix what CI found" needs
 * a review id and cannot start without one.
 */
async function busy(s: Scope, pr: GhPr): Promise<{ busy: true } | { busy: false; reviewId: string | null }> {
  const runs = await listGhRuns(s.space, { fullName: pr.fullName, prNumber: pr.number, limit: 50 });
  if (runs.some((r) => r.state === "queued" || r.state === "running")) return { busy: true };
  const review = runs.filter((r) => r.kind === "review").sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  return { busy: false, reviewId: review?.id ?? null };
}

/**
 * The CI watch (github-loop design §3.2). Every automation's tick runs it; the state lives in
 * `gh_prs`, so a head is read, re-run and fired for once whichever automation gets there first:
 * `ci_failed` reaches only the automation whose tick fired it, one per repo and head. That is the
 * intent (one CI fix per head), and with one "Review and fix issues" per repo nothing is lost.
 * Without `ci_failed` in the events it still reads CI, so a clean review held back while CI ran is
 * said ready when CI turns green. At most `catchUp` PRs a tick; forks and polvo's fix branches
 * are left alone (no ready and no fix for them).
 */
async function watchCi(s: Scope, tctx: TriggerContext<GithubPullRequestTriggerConfig>, now: Date): Promise<void> {
  const { config } = tctx;
  const due = await listGhPrsCiDue(s.space, config.repo, now);
  let read = 0;
  for (const pr of due) {
    if (read >= config.catchUp) break;
    if (pr.fromFork || GITHUB_FIX_BRANCH_RE.test(pr.headRef)) continue;
    if (!inScope(pr, config)) continue;
    if (pr.draft && !config.includeDrafts) continue;
    read++;
    try {
      await watchOne(s, tctx, pr, now);
    } catch (err) {
      s.ctx.log.warn({ err, repo: pr.fullName, pr: pr.number, sha: pr.headSha }, "github: could not read CI");
      if (isGithubError(err) && err.kind === "rate_limited") return;
    }
  }
}

async function watchOne(s: Scope, tctx: TriggerContext<GithubPullRequestTriggerConfig>, pr: GhPr, now: Date): Promise<void> {
  const head = pr.headSha;
  const same = pr.ciSha === head;
  const save = (patch: GhPrCiPatch) => setGhPrCi(s.space, pr.fullName, pr.number, head, patch);
  const again = () => new Date(now.getTime() + ciBackoff(same ? { checkedAt: pr.ciCheckedAt, nextAt: pr.ciNextAt } : null));
  // A red head waiting for a busy PR: CI is known, only the firing is left.
  let ci: CiState | null = null;
  if (!(same && pr.ciState === "red")) {
    ci = await ciOfHead(s, pr.fullName, head, pr.firstSeenHeadAt, pr.number);
    if (ci.state === "unknown") {
      // Not pending: the workflow runs could not be read (`unread` says whether GitHub refused
      // them, and whether it named Actions). Said in the log and on the loop entry; read again slowly. Never ready, fixed or
      // re-run, whatever the statuses say; where GitHub CI checks the fixes, a fix or sync of
      // the head waits too (`ci-pause.ts`).
      s.ctx.log.warn(
        { repo: pr.fullName, pr: pr.number, sha: head, unreadable: ci.unreadable ?? [], unread: ci.unread ?? [] },
        "github: CI unreadable, the review loop waits for this head: its workflow runs could not be read; read again later",
      );
      await save({ ciSha: head, ciState: ci.state, ciCheckedAt: now, ciNextAt: new Date(now.getTime() + CI_UNREADABLE_RETRY_MS), ciUnread: unreadToStore(ci) });
      return;
    }
    if (ci.state === "not_run") {
      // GitHub failed every job without starting one (seen live: the account's Actions billing had
      // failed). No re-run (it would not start either), no fix (nothing in the code failed), never
      // ready. Read again slowly: a re-run or a push once the account is paid up is picked up.
      if (!(same && pr.ciState === "not_run"))
        s.ctx.log.info({ repo: pr.fullName, pr: pr.number, sha: head, jobs: ci.failed.length }, "github: GitHub did not start CI on this head (no job ran); not fixed, read again later");
      await save({ ciSha: head, ciState: ci.state, ciCheckedAt: now, ciNextAt: new Date(now.getTime() + CI_UNREADABLE_RETRY_MS), ciUnread: unreadToStore(ci) });
      return;
    }
    const waiting = ci.state === "pending";
    // What could not be read is kept with the state: the Review page's ready entry says so.
    await save({ ciSha: head, ciState: ci.state, ciCheckedAt: now, ciNextAt: waiting ? again() : null, ciUnread: unreadToStore(ci) });
    if (waiting) return;
    if (ci.state === "green" || ci.state === "none") {
      await resume(s, tctx, pr, now);
      return ready(s, pr, ci);
    }
    if (await rerun(s, pr, ci, now, save)) return;
  }
  if (!(tctx.config.events as readonly string[]).includes("ci_failed") || pr.ciFiredSha === head) return;
  const b = await busy(s, pr);
  // No review yet (CI can fail within seconds of the PR opening, before its first review is
  // queued): the fix has no review to hang its findings on, so the firing waits for one, for
  // `CI_REVIEW_WAIT_MS` from the red read at most. Then this head is left (`ci_next_at` null: not
  // read again), said once; a new head is read afresh.
  const redAt = ci ? now : pr.ciCheckedAt;
  if (!b.busy && !b.reviewId && redAt && now.getTime() - redAt.getTime() >= CI_REVIEW_WAIT_MS) {
    s.ctx.log.info(
      { repo: pr.fullName, pr: pr.number, sha: head, waitedMs: now.getTime() - redAt.getTime() },
      "github: CI failed on this head and no review came to fix it from; the CI fix is not started for this head",
    );
    await save({ ciNextAt: null });
    return;
  }
  if (b.busy || !b.reviewId) {
    await save({ ciNextAt: again() });
    return;
  }
  const payload = githubPullRequestPayload.parse({ ...payloadOf(pr, now), event: "ci_failed", reviewId: b.reviewId });
  await tctx.fire({ key: `${pr.fullName}#${pr.number}@${head}:ci`, payload, overlap: "allow" });
  await save({ ciFiredSha: head, ciNextAt: null });
}

/**
 * Green (or no CI) on a head whose fix or sync waited for CI (`pausedWork`): that work goes on,
 * keyed by the refused row, so once per pause however often the head is read. The fix as
 * `ci_resumed` with the head's review; the sync as `base_sync` again, when GitHub still says the
 * head is behind or in conflict. Each only for an automation that lists the event.
 */
async function resume(s: Scope, tctx: TriggerContext<GithubPullRequestTriggerConfig>, pr: GhPr, now: Date): Promise<void> {
  const events = tctx.config.events as readonly string[];
  const work = pausedWork(await listGhRuns(s.space, { fullName: pr.fullName, prNumber: pr.number, limit: 100 }), pr.headSha);
  if (!work) return;
  const key = `${pr.fullName}#${pr.number}@${pr.headSha}`;
  if (work.kind === "fix") {
    if (!events.includes("ci_resumed")) return;
    const payload = githubPullRequestPayload.parse({ ...payloadOf(pr, now), event: "ci_resumed", reviewId: work.reviewId });
    await tctx.fire({ key: `${key}:resume:${work.rowId}`, payload, overlap: "allow" });
    return;
  }
  if (!events.includes("base_sync")) return;
  const sync = await syncPayload(s, pr, now, "the sync that waited for CI is not started");
  if (!sync) return;
  await tctx.fire({ key: `${key}:base:${sync.baseSha}:resume:${work.rowId}`, payload: sync.payload, overlap: "allow" });
}

/**
 * The `base_sync` payload for a sync of the PR's head fired again, when GitHub still says that head
 * is behind its base or in conflict with it; null otherwise, or when the pull cannot be read
 * (logged, with `unread` saying what is not started).
 */
async function syncPayload(s: Scope, pr: GhPr, now: Date, unread: string): Promise<{ baseSha: string; payload: GithubPullRequestPayload } | null> {
  let pull: GhPull;
  try {
    pull = await withApi(s, (api) => api.pull(pr.fullName, pr.number));
  } catch (err) {
    s.ctx.log.warn({ err, repo: pr.fullName, pr: pr.number, sha: pr.headSha }, `github: could not read whether the head merges; ${unread}`);
    return null;
  }
  const state = pull.mergeable_state;
  if (pull.head.sha.toLowerCase() !== pr.headSha || (state !== "behind" && state !== "dirty")) return null;
  const baseSha = pull.base.sha.toLowerCase();
  return { baseSha, payload: githubPullRequestPayload.parse({ ...payloadOf(pr, now), event: "base_sync", baseSha, baseState: state }) };
}

/** Green (or no CI): the ready comment, when the latest review of this head was clean. */
async function ready(s: Scope, pr: GhPr, ci: CiState): Promise<void> {
  if (pr.readySha === pr.headSha) return;
  const runs = await listGhRuns(s.space, { fullName: pr.fullName, prNumber: pr.number, limit: 100 });
  const review = cleanReviewOf(runs, pr.headSha);
  if (review) await sayReady(s, review, { ci });
}

/**
 * Red: the failed jobs re-run once per head, where the token may (`mayRerunCi`; a 403 teaches
 * that it may not, and the red is then real at once). True when a re-run started: CI is pending
 * again.
 */
async function rerun(s: Scope, pr: GhPr, ci: CiState, now: Date, save: (patch: GhPrCiPatch) => Promise<boolean>): Promise<boolean> {
  if (pr.ciReranSha === pr.headSha || ci.reran) return false;
  const runIds = [...new Set(ci.failed.map((j) => j.runId).filter((id) => id > 0))];
  if (!runIds.length) return false;
  const identity = await getGhIdentity(s.space);
  if (!mayRerunCi(storedScopes(identity?.scopes))) return false;
  let started = 0;
  for (const id of runIds) {
    try {
      await withApi(s, (api) => api.rerunFailedJobs(pr.fullName, id));
      started++;
    } catch (err) {
      s.ctx.log.warn({ err, repo: pr.fullName, pr: pr.number, sha: pr.headSha, ciRunId: id }, "github: could not re-run a failed CI job");
      if (isGithubError(err) && err.kind === "forbidden") break;
    }
  }
  await save({
    ciReranSha: pr.headSha,
    ...(started ? { ciState: "pending", ciNextAt: new Date(now.getTime() + ciBackoff(null)) } : {}),
  });
  return started > 0;
}

/**
 * The `answered` event: threads are read only for PRs with open questions (never a fork's: it gets
 * no answer loop), and answers fire once they settled for the debounce.
 */
async function answers(
  s: Scope,
  tctx: TriggerContext<GithubPullRequestTriggerConfig>,
  armed: Armed,
  open: GhPr[],
  now: Date,
): Promise<void> {
  const { config } = tctx;
  const skip = (armed.answered ??= new Set());
  for (const pr of open) {
    if (pr.fromFork || !inScope(pr, config)) continue;
    if (pr.openQuestions > 0)
      await readAnswers(s, pr, config.answerers).catch((err: unknown) =>
        readFailed(s, err, { source: "review threads", repo: pr.fullName, pr: pr.number }),
      );
    const due = await dueAnswers(s, pr, { settleMs: config.debounceMinutes * 60_000, now, skip });
    // Their fix waited for GitHub CI: they fire once CI on the head has run.
    if (!due || (await answersWaitForCi(s, pr))) continue;
    const payload = githubPullRequestPayload.parse({
      ...payloadOf(pr, now),
      event: "answered",
      questionIds: due.questionIds,
      reviewId: due.reviewId,
    });
    await tctx.fire({ key: due.key, payload, overlap: "allow" });
    for (const f of due.firings) skip.add(f);
    await markGhQuestionsFired(s.space, due.fired);
  }
}

/** `arm`: one kernel poller per automation, disposed by the trigger manager or the scope. */
export function armPullRequest(s: Scope, tctx: TriggerContext<GithubPullRequestTriggerConfig>): Disposable {
  const armed: Armed = { fired: new Map(), ticks: 0 };
  return s.ctx.jobs.poller({
    id: `pr:${tctx.automation.id}`,
    intervalMs: tctx.config.pollSeconds * 1000,
    jitter: POLL_JITTER,
    backoff: POLL_BACKOFF,
    timeoutMs: Math.max(30_000, Math.min(tctx.config.pollSeconds * 1000, 120_000)),
    tick: (_signal, info) => pollOnce(s, tctx, armed, info),
  });
}
