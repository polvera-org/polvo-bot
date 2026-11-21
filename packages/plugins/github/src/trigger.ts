// `github.pull_request` (contract §2.1): polls a repo's open PRs through the kernel poller
// (`ctx.jobs`, G4), with the stored ETag, and fires once per head commit per automation
// (`<repo>#<n>@<sha>`, `overlap: "allow"`, G9). Polvo's own heads are skipped by the fix-branch
// name, or by the bot's user id AND this install's mark on the `Polvo-Run:` trailer (`mark.ts`),
// except a fix commit that landed on the PR's own branch: it fires once, for its verifying review.
// Every tick (after a sleep too) at most `catchUp` PRs fire, newest head first; the rest fire on
// later ticks. With `answered` in its events (github-autofix design §2.4), a PR with open questions
// also has its review threads read each tick (`questions.ts`); answers that settled for the
// debounce fire once, as one run, keyed by the questions they answer. Polling only, no webhook.
import {
  closeGhPrsExcept,
  getGhRepo,
  listOpenGhPrs,
  markGhQuestionsFired,
  seeGhPr,
  setGhPrHeadOwn,
  upsertGhRepo,
  type GhPr,
} from "@polvo/db/github";
import type { Disposable, TriggerContext } from "@polvo/kernel";
import {
  GITHUB_FIX_BRANCH_RE,
  githubPullRequestPayload,
  type GithubPullRequestPayload,
  type GithubPullRequestTriggerConfig,
} from "@polvo/shared";

import { isGithubError } from "./api.js";
import { dueAnswers, readAnswers } from "./questions.js";
import { landedHead, seenOf } from "./review.js";
import { botUserId, hasToken, ownCommit, withApi, type Scope } from "./scope.js";

type Outcome = "ok" | "not_modified" | "rate_limited" | "error";

export const POLL_BACKOFF = { baseMs: 60_000, maxMs: 30 * 60_000 };
export const POLL_JITTER = 0.3;

interface Armed {
  /** The head each PR last fired with, for this automation (the trigger key makes it exactly-once anyway). */
  fired: Map<number, string>;
  ticks: number;
  /** Answers fired (`<question id>@<answered at>`): not fired again in a bigger set. */
  answered?: Set<string>;
}

async function note(
  s: Scope,
  repo: string,
  o: { outcome: Outcome; message: string | null; openPrs?: number; nextInMs: number; etag?: string | null },
): Promise<void> {
  const now = s.deps.now();
  await s.deps.store.run(s.space, (db) =>
    upsertGhRepo(db, repo, {
      lastPollAt: now,
      lastPollOutcome: o.outcome,
      lastPollMessage: o.message,
      nextPollAt: new Date(now.getTime() + o.nextInMs),
      ...(o.openPrs !== undefined ? { lastPollOpenPrs: o.openPrs } : {}),
      ...(o.etag !== undefined ? { etag: o.etag } : {}),
    }),
  );
}

/** Refreshes the stored open PRs from GitHub. Null when GitHub said nothing changed (304). */
async function refresh(s: Scope, repo: string): Promise<{ etag: string | null } | null> {
  const row = await s.deps.store.run(s.space, (db) => getGhRepo(db, repo));
  const answer = await withApi(s, (api) => api.openPulls(repo, row?.etag ?? null));
  if (!answer) return null;
  const now = s.deps.now();
  await s.deps.store.tx(s.space, async (db) => {
    for (const p of answer.pulls) await seeGhPr(db, seenOf(repo, p), now);
    await closeGhPrsExcept(db, repo, answer.pulls.map((p) => p.number), now);
  });
  return { etag: answer.etag };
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
  await s.deps.store.run(s.space, (db) => setGhPrHeadOwn(db, pr.fullName, pr.number, pr.headSha, mine));
  return mine;
}

function wanted(pr: GhPr, config: GithubPullRequestTriggerConfig, now: Date): boolean {
  if (!(config.events as readonly string[]).includes(pr.event)) return false;
  if (config.baseBranch && pr.baseRef !== config.baseBranch) return false;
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
  const row = await s.deps.store.run(s.space, (db) => getGhRepo(db, repo));
  if (row?.paused) return "Paused for this repository.";
  if (!(await hasToken(s))) return "No GitHub token. Connect the bot account in Settings › GitHub.";
  return null;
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
    const message = err instanceof Error ? err.message : String(err);
    await note(s, repo, { outcome: "error", message: message.slice(0, 300), nextInMs: interval });
    throw err; // the kernel backs off and counts the failure
  }
  const now = s.deps.now();
  const open = await s.deps.store.run(s.space, (db) => listOpenGhPrs(db, repo));
  armed.ticks++;
  const candidates = open.filter((pr) => armed.fired.get(pr.number) !== pr.headSha && wanted(pr, config, now));
  const bot = candidates.length ? await botUserId(s).catch(() => null) : null;
  // At most `catchUp` PRs per tick, every tick (R-13): 30 PRs from a dependency bot fire over
  // several ticks, newest head first, never all at once. The rest stay for the next ticks.
  const firing: GhPr[] = [];
  for (const pr of candidates) {
    if (firing.length >= config.catchUp) break;
    if (!(await own(s, pr, bot)) || (await landedHead(s, pr))) firing.push(pr);
  }
  for (const pr of firing) {
    await tctx.fire({ key: `${repo}#${pr.number}@${pr.headSha}`, payload: payloadOf(pr, now), overlap: "allow" });
    armed.fired.set(pr.number, pr.headSha);
  }
  if ((config.events as readonly string[]).includes("answered")) await answers(s, tctx, armed, open, now);
  await note(s, repo, { outcome, message: null, openPrs: open.length, nextInMs: interval });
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
    if (pr.fromFork || (config.baseBranch && pr.baseRef !== config.baseBranch)) continue;
    if (pr.openQuestions > 0)
      await readAnswers(s, pr, config.answerers).catch((err: unknown) =>
        s.ctx.log.warn({ err: err instanceof Error ? err.message.slice(0, 300) : String(err), pr: pr.number }, "github: could not read the review threads"),
      );
    const due = await dueAnswers(s, pr, { settleMs: config.debounceMinutes * 60_000, now, skip });
    if (!due) continue;
    const payload = githubPullRequestPayload.parse({
      ...payloadOf(pr, now),
      event: "answered",
      questionIds: due.questionIds,
      reviewId: due.reviewId,
    });
    await tctx.fire({ key: due.key, payload, overlap: "allow" });
    for (const f of due.firings) skip.add(f);
    await s.deps.store.run(s.space, (db) => markGhQuestionsFired(db, due.fired));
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
