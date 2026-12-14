// What GitHub leaves for the owner (github-autofix design §2.6), for the one review queue: read
// from the plugin's own tables, which the trigger's poll keeps current, so an entry closes by
// itself when GitHub changes (the PR merged or closed, the thread resolved, a new head). Read
// only: every entry links out, since Polvo never merges. The engine turns these into queue
// entries (`packages/engine/src/queue/github.ts`); `GitHubControl.queue` serves them.
import {
  getGhPr,
  getGhRun,
  listGhQuestions,
  listGhRuns,
  listOpenGhPrsAll,
  type GhPr,
  type GhQuestion,
  type GhRun,
} from "@polvo/db/github";
import { githubFindingsSchema } from "@polvo/shared";

import { storedUnread, type CiUnread } from "./ci.js";
import { DEFERRED_REFUSALS } from "./questions.js";
import { loopOf, type LoopState } from "./loop.js";
import { checkPassed, fixTally, headChecks, storedChecks } from "./ready.js";
import { redactorOf, type Scope } from "./scope.js";
import { isBusySkip, nextMidnight, skippedAt } from "./store.js";

/**
 * - `question`: a `needs_human` thread is open ("Question for you").
 * - `answered`: answered questions whose fix was refused before it started ("answered, not started").
 * - `ready`: a review found the head clean, nothing open, the last checks green ("Ready to merge").
 * - `fix`: a stacked fix PR on the PR's head is open ("Fix to merge").
 * - `fix_failed`: a fix that did not pass its checks after its last try ("Fix did not pass its checks").
 * - `rounds`: the fix rounds stopped the loop with findings left ("Fix rounds used").
 * - `conflict`: a base sync on the head stopped (`base_conflict`): a person merges the base.
 * - `needs_person`: the newest review of the head stopped with findings only a person can decide
 *   (`escalated`, `needs_human`), no question open or answered for it and nothing run since
 *   ("Needs your decision"). The findings' titles are on the entry.
 * - `loop`: none of the above; where the loop stands (`loopOf`), shown as in progress, or as
 *   waiting on the owner when it stopped (`waitingOn: "owner"`, e.g. a review skipped for size)
 *   or is held on CI the token cannot read (`waitingOn: "ci"`, `ci.state: "unknown"`).
 *
 * Every kind but `question` is a ledger row (`id`), which the owner can dismiss (#153,
 * `gh_runs.dismissed_at`): a dismissed row leaves no entry, and no `loop` in its place, until a new
 * run on the PR. A run under way always shows.
 */
export const GITHUB_QUEUE_KINDS = ["question", "answered", "ready", "fix", "fix_failed", "rounds", "conflict", "needs_person", "loop"] as const;
export type GithubQueueKind = (typeof GITHUB_QUEUE_KINDS)[number];

/** One thing GitHub leaves for the owner. The engine's `GithubQueueItem` has the same shape. */
export interface GithubQueueItem {
  kind: GithubQueueKind;
  /** A uuid: the question (`question`), the review (`ready`), else the fix's ledger row. */
  id: string;
  repo: string;
  prNumber: number;
  /** Untrusted, as GitHub had it. */
  prTitle: string;
  prUrl: string;
  /** Where it opens on GitHub: the thread, the fix PR, or the PR. */
  url: string;
  automationId: string | null;
  automationRunId: string | null;
  since: Date;
  /** `question`: the question, its options and the one polvo would pick. Model text, redacted. */
  question?: { text: string; options: string[]; recommended: string | null };
  /** `needs_person`: the titles of the findings that need a person (untrusted model text, redacted). */
  findings?: string[];
  /** `answered`: how many answers wait, and the refusal's reason (`gh_runs.reason`). */
  count?: number;
  reason?: string | null;
  /** `answered`, `fix_failed`, `rounds`: the ledger's words for why. */
  message?: string | null;
  /** `ready`: what the loop fixed and decided. */
  fixed?: number;
  decisions?: number;
  /** `ready`, `fix`, `fix_failed`: the last checks, null when none ran. */
  checks?: { command: string; install: boolean; passed: boolean }[] | null;
  /**
   * `ready`, `loop`: GitHub CI on the head as the CI watch last read it (`gh_prs.ci_state`, null when
   * it has not read this head), and the sources it could not read. On a `loop` it tells a head held
   * for a permission (`unknown`, the workflow runs refused) from one whose CI still runs.
   */
  ci?: { state: string | null; unread: CiUnread[] };
  /** `fix_failed`: a draft fix PR is open (else nothing was pushed). */
  draft?: boolean;
  /** `loop`: where the loop stands. */
  loop?: LoopState;
  /** `loop`: today's review cap for the repo holds the head's review back; tried again from `until` (#451). */
  dailyCap?: { until: Date };
}

/** GitHub CI on the PR's head as `gh_prs` keeps it; nothing known when the watch read another head. */
const ciOfPr = (pr: GhPr): { state: string | null; unread: CiUnread[] } =>
  pr.ciSha === pr.headSha ? { state: pr.ciState, unread: storedUnread(pr.ciUnread) } : { state: null, unread: [] };

const pullNumber = (url: string | null) => Number(/\/pull\/(\d+)\/?$/.exec(url ?? "")?.[1] ?? 0);
const checksOf = (value: unknown) =>
  storedChecks(value)?.map((c) => ({ command: c.command, install: c.install, passed: checkPassed(c) })) ?? null;

interface PrFacts {
  pr: GhPr;
  /** Newest first. */
  runs: GhRun[];
  questions: GhQuestion[];
}

function base(f: PrFacts, row: Pick<GhRun, "automationId" | "automationRunId"> | null, at: Date) {
  return {
    repo: f.pr.fullName,
    prNumber: f.pr.number,
    prTitle: f.pr.title,
    prUrl: f.pr.url,
    automationId: row?.automationId ?? null,
    automationRunId: row?.automationRunId ?? null,
    since: at,
  };
}

/** Each open question, linked to its thread (the bot's comment that opened it). */
async function questionItems(s: Scope, f: PrFacts): Promise<GithubQueueItem[]> {
  const redact = redactorOf(s.ctx.services);
  const out: GithubQueueItem[] = [];
  const reviews = new Map<string, GhRun | null>(f.runs.map((r) => [r.id, r]));
  for (const q of f.questions) {
    if (q.state !== "asked" || q.commentId === null) continue;
    if (!reviews.has(q.reviewRunId))
      reviews.set(q.reviewRunId, await getGhRun(s.space, q.reviewRunId));
    const review = reviews.get(q.reviewRunId) ?? null;
    const parsed = githubFindingsSchema.safeParse(review?.findings);
    const finding = parsed.success ? parsed.data.findings[q.findingIndex] : undefined;
    const asked = finding && "question" in finding && finding.question ? finding : null;
    out.push({
      ...base(f, review, q.askedAt),
      kind: "question",
      id: q.id,
      url: `${f.pr.url}#discussion_r${q.commentId}`,
      ...(asked
        ? {
            question: {
              text: redact(asked.question!).slice(0, 300),
              options: (asked.options ?? []).map((o) => redact(o).slice(0, 200)),
              recommended: asked.recommended ? redact(asked.recommended).slice(0, 200) : null,
            },
          }
        : {}),
    });
  }
  return out;
}

/** A fix PR the poll knows to be closed or merged. One it has not seen yet counts as open. */
async function fixPrOpen(s: Scope, repo: string, url: string | null): Promise<boolean> {
  const n = pullNumber(url);
  if (!n) return false;
  const row = await getGhPr(s.space, repo, n);
  return !row?.closedAt;
}

/** The owner took the row's entry off the queue (#153). */
const dismissed = (r: GhRun | null | undefined): boolean => Boolean(r?.dismissedAt);
const live = (r: GhRun) => r.state === "queued" || r.state === "running";

/**
 * Today's review cap held the head back, and nothing has run on the PR since: the trigger tries
 * the review again after the next local midnight (`REVIEW_RETRIES`). Null otherwise, and for a
 * review no automation asked for (a tool's, the owner's): the trigger retries only its own rows
 * (`retryDue`), so nothing tries it again. A fork's pull request never gets here (`githubQueue`).
 */
function cappedReview(f: PrFacts, timezone: string): { until: Date } | null {
  if (f.runs.some(live)) return null;
  const done = f.runs.find((r) => r.reason !== "duplicate");
  const capped =
    done?.kind === "review" &&
    done.state === "skipped" &&
    done.reason === "daily_cap" &&
    done.headSha === f.pr.headSha &&
    done.automationId !== null;
  return capped ? { until: nextMidnight(skippedAt(done), timezone) } : null;
}
/** The later of two times, either possibly unset. */
const latest = (a: Date | null, b: Date | null): Date | null => (a && b ? (a > b ? a : b) : a ?? b);

/**
 * The fixes made on the PR's current head that wait on the owner. `suppressedAt`: one would show
 * but the owner dismissed it; the newest such row's `createdAt`, null when none.
 */
async function fixItems(s: Scope, f: PrFacts): Promise<{ items: GithubQueueItem[]; suppressedAt: Date | null }> {
  const items: GithubQueueItem[] = [];
  let suppressedAt: Date | null = null;
  for (const r of f.runs) {
    if (r.kind !== "fix" || r.headSha !== f.pr.headSha) continue;
    const at = r.finishedAt ?? r.createdAt;
    let item: GithubQueueItem | null = null;
    if (r.state === "fixed" && r.delivered === "stacked" && (await fixPrOpen(s, r.fullName, r.fixPrUrl)))
      item = { ...base(f, r, at), kind: "fix", id: r.id, url: r.fixPrUrl!, checks: checksOf(r.checks) };
    else if (r.state === "escalated" && r.reason === "attempts_used") {
      const draft = r.delivered === "draft" && (await fixPrOpen(s, r.fullName, r.fixPrUrl));
      // A draft that was closed or merged is the owner's answer already.
      if (r.delivered === "draft" && !draft) continue;
      item = { ...base(f, r, at), kind: "fix_failed", id: r.id, url: draft ? r.fixPrUrl! : f.pr.url, message: r.message, draft, checks: checksOf(r.checks) };
    }
    if (!item) continue;
    if (dismissed(r)) suppressedAt = latest(suppressedAt, r.createdAt);
    else items.push(item);
  }
  return { items, suppressedAt };
}

/**
 * The review of the head that stopped on findings only a person can decide, when nothing carries
 * them yet: no question (asked ones are `question` entries, answered ones start a fix), no live run,
 * and no fix or sync after it.
 */
function needsPersonReview(f: PrFacts): GhRun | null {
  if (f.runs.some(live) || f.questions.length) return null;
  const review = f.runs.find((r) => r.kind === "review" && r.headSha === f.pr.headSha && r.reason !== "duplicate");
  if (!review || review.state !== "escalated" || review.reason !== "needs_human") return null;
  if (f.runs.some((r) => (r.kind === "fix" || r.kind === "sync") && r.headSha === f.pr.headSha && r.createdAt > review.createdAt)) return null;
  return review;
}

/** The titles of a review's findings that need a person, redacted and cut. */
function personTitles(s: Scope, review: GhRun): string[] {
  const redact = redactorOf(s.ctx.services);
  const parsed = githubFindingsSchema.safeParse(review.findings);
  if (!parsed.success) return [];
  return parsed.data.findings
    .filter((x) => x.severity === "needs_human")
    .map((x) => redact(x.title.replace(/\s+/g, " ")).slice(0, 160));
}

/** The `answered` card of answers whose fix has not been refused: the next check starts it. */
const ANSWERS_NEXT_CHECK = "The answers start on the next check.";

/** Everything one open PR leaves for the owner, but what the owner dismissed. */
async function prItems(s: Scope, f: PrFacts): Promise<GithubQueueItem[]> {
  const out = await questionItems(s, f);
  // An entry the PR's state gives that the owner dismissed: no `loop` of that run or an older one
  // takes its place. Its row's `createdAt` (the newest such), so a newer run still shows.
  let suppressedAt: Date | null = null;
  const keep = (row: GhRun, item: GithubQueueItem) => {
    if (dismissed(row)) suppressedAt = latest(suppressedAt, row.createdAt);
    else out.push(item);
  };
  const newestFix = f.runs.find((r) => r.kind === "fix") ?? null;
  const answered = f.questions.filter((q) => q.state === "answered");
  const refused = newestFix?.state === "skipped" && !!newestFix.reason && (newestFix.reason in DEFERRED_REFUSALS || newestFix.reason === "rounds_used");
  if (answered.length && newestFix && refused) {
    // A busy skip of the review's findings fix that is older than the answer (#541, #542) says
    // nothing about the answers: they were never refused, and the branch may be free for hours.
    // A fix of answers skipped as busy is the answers' own refusal (they fired before it): it stays.
    const answeredAt = answered.reduce<Date | null>((m, q) => (q.answeredAt && (!m || q.answeredAt > m) ? q.answeredAt : m), null);
    const at = skippedAt(newestFix);
    const ofAnswers = answered.some((q) => q.firedAnswerAt !== null && q.firedAnswerAt <= at);
    const passed = isBusySkip(newestFix) && !ofAnswers && answeredAt !== null && at < answeredAt;
    keep(newestFix, {
      ...base(f, newestFix, newestFix.createdAt),
      kind: "answered",
      id: newestFix.id,
      url: f.pr.url,
      count: answered.length,
      reason: newestFix.reason,
      message: passed ? ANSWERS_NEXT_CHECK : newestFix.message,
    });
  }
  if (f.pr.readySha && f.pr.readySha === f.pr.headSha) {
    const review = f.runs.find((r) => r.kind === "review" && r.headSha === f.pr.headSha && r.state === "posted");
    if (review)
      keep(review, {
        ...base(f, review, review.finishedAt ?? review.createdAt),
        kind: "ready",
        id: review.id,
        url: f.pr.url,
        ...fixTally(f.runs),
        checks: await headChecks(s, f.pr.fullName, f.pr.headSha),
        ci: ciOfPr(f.pr),
      });
  }
  const fixes = await fixItems(s, f);
  out.push(...fixes.items);
  suppressedAt = latest(suppressedAt, fixes.suppressedAt);
  // The rounds stopped the loop on this head, and nothing above says it is done.
  if (newestFix?.reason === "rounds_used" && newestFix.headSha === f.pr.headSha && !answered.length && f.pr.readySha !== f.pr.headSha)
    keep(newestFix, { ...base(f, newestFix, newestFix.createdAt), kind: "rounds", id: newestFix.id, url: f.pr.url, message: newestFix.message });
  const sync = f.runs.find((r) => r.kind === "sync" && r.headSha === f.pr.headSha);
  if (sync?.state === "escalated" && sync.reason === "base_conflict")
    keep(sync, { ...base(f, sync, sync.finishedAt ?? sync.createdAt), kind: "conflict", id: sync.id, url: f.pr.url, message: sync.message });
  const person = out.length ? null : needsPersonReview(f);
  if (person)
    keep(person, {
      ...base(f, person, person.finishedAt ?? person.createdAt),
      kind: "needs_person",
      id: person.id,
      url: person.reviewUrl ?? f.pr.url,
      message: person.message,
      findings: personTitles(s, person),
    });
  if (!out.length) {
    // The run the loop stands on: one under way, else the newest that is not a `duplicate` skip
    // (which only says the head's earlier outcome stands), so dismissing it dismisses that outcome.
    // It shows unless the owner dismissed it, or dismissed an outcome of the same run or a newer one.
    const liveRun = f.runs.find(live);
    const anchor = liveRun ?? f.runs.find((r) => r.reason !== "duplicate") ?? f.runs[0]!;
    const newer = suppressedAt === null || anchor.createdAt > suppressedAt;
    const capped = cappedReview(f, s.space.timezone);
    if (liveRun || (!dismissed(anchor) && newer))
      out.push({ ...base(f, anchor, anchor.createdAt), kind: "loop", id: anchor.id, url: f.pr.url, loop: loopOf(f.pr, f.runs, f.questions), ci: ciOfPr(f.pr), ...(capped ? { dailyCap: capped } : {}) });
  }
  return out;
}

/** What the plugin's open PRs leave for the owner, across repos. Forks get a review only. */
export async function githubQueue(s: Scope): Promise<GithubQueueItem[]> {
  const prs = (await listOpenGhPrsAll(s.space)).filter((pr) => !pr.fromFork);
  const out: GithubQueueItem[] = [];
  for (const pr of prs) {
    const facts = {
      pr,
      runs: await listGhRuns(s.space, { fullName: pr.fullName, prNumber: pr.number, limit: 100 }),
      questions: await listGhQuestions(s.space, { fullName: pr.fullName, prNumber: pr.number, states: ["asked", "answered"] }),
    };
    if (!facts.runs.length) continue;
    out.push(...(await prItems(s, facts)));
  }
  return out;
}
