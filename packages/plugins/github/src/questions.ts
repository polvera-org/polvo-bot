// The bot's questions on a pull request (github-autofix design §2.4, §2.7). Each `needs_human`
// finding of an autonomous review is posted as its own review comment, so it opens a thread the
// owner can resolve: on its line when the line is in the diff, else on its file, else on the first
// changed file "about this pull request as a whole". The `needs-human` label is on while any
// question is open. The trigger reads the threads (GraphQL, polling only) and records an answer
// when a thread is resolved: by a listed answerer, or, when the list is empty, by anyone GitHub
// lets resolve it. Only the comments written after the bot's question are kept: by answerers when
// there is a list, else by the resolver, the PR's author and the repository's owners, members and
// collaborators (#116); never the bot's own, at most 4000 characters, as untrusted text. Resolved
// with no comment drops the question. A thread is the bot's only when its question comment is
// written by the bot's account (numeric id) AND carries the question's marker; the marker alone
// is public.
import { sha256Hex } from "@polvo/base/node";
import {
  getGhPr,
  getGhQuestions,
  getGhRun,
  insertGhQuestions,
  listGhQuestions,
  syncGhPrOpenQuestions,
  updateGhQuestion,
  type GhPr,
  type GhQuestion,
  type GhRun,
} from "@polvo/db/github";
import type { ScopedServices } from "@polvo/kernel";
import {
  githubFindingsSchema,
  type GithubAnswerer,
  type GithubFinding,
  type GithubFindings,
  type GithubFixNodeConfig,
} from "@polvo/shared";

import type { GhPrFile, GhThread } from "./api.js";
import { isInsider } from "./common.js";
import { NEEDS_HUMAN_LABEL } from "./labels.js";
import { buildQuestion, diffIndex, questionMarker, toGithubMarkdown } from "./markdown.js";
import { unreadableAs } from "./reads.js";
import { botIdOrNull, botUserId, redactorOf, withApi, type Scope } from "./scope.js";
import { nextMidnight } from "./store.js";

/** The label on a PR while any of the bot's questions on it is open. */
export const QUESTION_LABEL = NEEDS_HUMAN_LABEL;
/** The most characters of answer comments kept for one question. */
export const ANSWER_MAX = 4000;

/** One comment of an answer, as GitHub had it. Untrusted text. */
export interface AnswerComment {
  author: string;
  body: string;
}

export type ThreadAnswer =
  /** Not resolved: a comment alone does nothing. */
  | { kind: "open" }
  /** Resolved by someone who is not a listed answerer: never fires. */
  | { kind: "not_answerer" }
  /** Resolved with nothing to read: the question is dropped. */
  | { kind: "dropped"; by: number | null }
  | { kind: "answered"; by: number | null; comments: AnswerComment[] };

/** The bot's question comment in a thread: the bot's id AND the question's marker. -1: none. */
function questionAt(thread: GhThread, questionId: string, bot: number): number {
  const marker = questionMarker(questionId);
  return thread.comments.findIndex((c) => c.author?.id === bot && c.body.includes(marker));
}

/** The thread whose first comment is the bot's question, or null. */
export function findThread(threads: GhThread[], questionId: string, bot: number): GhThread | null {
  return threads.find((t) => questionAt(t, questionId, bot) === 0) ?? null;
}

/** Comments kept in order until `max` characters of body; the last one cut to fit. */
export function capComments(comments: AnswerComment[], max = ANSWER_MAX): AnswerComment[] {
  const out: AnswerComment[] = [];
  let left = max;
  for (const c of comments) {
    if (left <= 0) break;
    const body = c.body.slice(0, left);
    out.push({ author: c.author, body });
    left -= body.length;
  }
  return out;
}

/**
 * Who answered and what (design §2.4, the owner's decision of 2026-11-20, narrowed by #116). With
 * `answerers`, only a listed user's resolve counts and only listed users' comments are read. With
 * none, the answer is the repository's people's. The resolver is taken on GitHub's own gate: only
 * someone with write or triage access, or the pull request's author, can resolve a thread (a
 * fork's pull request gets no answer loop). The comments read are the resolver's and the pull
 * request author's (`author`), matched by account id, and those whose `author_association` is
 * OWNER, MEMBER or COLLABORATOR (`isInsider`). The association alone is not enough to trust the
 * resolver: GitHub gives it as the token sees it, so a member whose organisation membership is
 * private reads as CONTRIBUTOR to a token that cannot see the membership; listing them in "Who
 * may answer" settles it. The comments read are those after the question up to the resolve:
 * GitHub does not say when a thread was resolved, so "up to the resolve" is up to the resolver's
 * own last comment when they wrote one (review m4): a comment someone adds after the resolver's
 * word is not part of the answer. The bot's own comments and anything before its question never
 * are.
 */
export function answerOf(
  thread: GhThread,
  o: { questionId: string; bot: number; answerers: GithubAnswerer[]; author?: number | null },
): ThreadAnswer {
  if (!thread.isResolved) return { kind: "open" };
  const listed = new Set(o.answerers.map((a) => a.id));
  const by = thread.resolvedBy?.id ?? null;
  const at = questionAt(thread, o.questionId, o.bot);
  // The bot's reply of an answer given in Polvo (`answerInApp`) is the owner's word, and the bot's
  // own resolve after it counts as the owner's: a question asked again after a failed fix keeps it.
  const marker = answerMarker(o.questionId);
  const inApp = (c: GhThread["comments"][number]) => c.author?.id === o.bot && c.body.includes(marker);
  const after = at < 0 ? [] : thread.comments.slice(at + 1);
  const byPolvo = by === o.bot && after.some(inApp);
  if (listed.size > 0 && !byPolvo && (by === null || !listed.has(by))) return { kind: "not_answerer" };
  if (at < 0) return { kind: "not_answerer" };
  const resolversLast = listed.size === 0 && by !== null ? after.findLastIndex((c) => c.author?.id === by) : -1;
  // Trusted by id with no list: the resolver (GitHub let them resolve) and the PR's author.
  const trusted = new Set([by, o.author ?? null].filter((id): id is number => id !== null));
  const counts = (c: GhThread["comments"][number]) => {
    const id = c.author?.id ?? null;
    return listed.size > 0 ? id !== null && listed.has(id) : isInsider(c.association) || (id !== null && trusted.has(id));
  };
  const kept = (resolversLast >= 0 ? after.slice(0, resolversLast + 1) : after)
    .filter((c) => c.author?.id !== o.bot || inApp(c))
    .filter((c) => inApp(c) || counts(c))
    .map((c) => (inApp(c) ? { author: IN_APP_AUTHOR, body: c.body.replace(marker, "").trim() } : { author: c.author?.login ?? "", body: c.body }))
    .filter((c) => c.body.trim().length > 0);
  const comments = capComments(kept);
  return comments.length ? { kind: "answered", by, comments } : { kind: "dropped", by };
}

/** A stored answer, read back. Anything unreadable is no answer. */
export function answerComments(answer: string | null): AnswerComment[] {
  if (!answer) return [];
  try {
    const parsed = JSON.parse(answer) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((c): c is AnswerComment => !!c && typeof (c as AnswerComment).author === "string" && typeof (c as AnswerComment).body === "string")
      .map((c) => ({ author: c.author, body: c.body }));
  } catch {
    return []; // ignore: not JSON, so no answer
  }
}

/** Where a question goes: its line when the diff has it, else its file, else the first changed file. */
function spotOf(f: GithubFinding, files: GhPrFile[], diff: Map<string, Set<number>>): { path: string; line: number | null; wholePr: boolean } | null {
  if (f.path && f.line && diff.get(f.path)?.has(f.line)) return { path: f.path, line: f.line, wholePr: false };
  if (f.path && diff.has(f.path)) return { path: f.path, line: null, wholePr: false };
  const first = files[0];
  return first ? { path: first.filename, line: null, wholePr: true } : null;
}

/**
 * Posts each question of a review in its own thread (once: a question already posted, or whose
 * thread GitHub already has, is not posted again), puts the label on and counts the open ones.
 * Answers how many were posted. A failure is logged; the review stays posted.
 */
export async function askQuestions(
  s: Scope,
  services: ScopedServices,
  o: { review: GhRun; findings: GithubFindings; files: GhPrFile[] },
): Promise<number> {
  const { review } = o;
  const indexes = o.findings.findings.flatMap((f, i) => (f.severity === "needs_human" ? [i] : []));
  if (!indexes.length) return 0;
  const rows = await insertGhQuestions(
      s.space,
      indexes.map((findingIndex) => ({ fullName: review.fullName, prNumber: review.prNumber, reviewRunId: review.id, findingIndex })),
    );
  const todo = rows.filter((q) => q.state === "asked" && q.commentId === null && q.threadId === null);
  const bot = await botIdOrNull(s);
  // A retry after a post that was not recorded: GitHub has the thread, found by id and marker.
  const known =
    todo.length && bot !== null
      ? ((
          await withApi(s, (api) => api.reviewThreads(review.fullName, review.prNumber)).catch(
            unreadableAs(s, { source: "review threads", repo: review.fullName, pr: review.prNumber }, null),
          )
        )?.threads ?? [])
      : [];
  const diff = diffIndex(o.files);
  const redact = redactorOf(services);
  let posted = 0;
  for (const q of todo) {
    const finding = o.findings.findings[q.findingIndex]!;
    const thread = bot !== null ? findThread(known, q.id, bot) : null;
    if (thread) {
      await updateGhQuestion(s.space, q.id, { threadId: thread.id });
      continue;
    }
    const spot = spotOf(finding, o.files, diff);
    if (!spot) {
      // No changed file to put a thread on: nothing can answer it.
      await updateGhQuestion(s.space, q.id, { state: "stale" }, ["asked"]);
      continue;
    }
    try {
      const body = buildQuestion({ finding, questionId: q.id, redact, wholePr: spot.wholePr });
      const c = await withApi(s, (api) =>
        api.reviewComment(review.fullName, review.prNumber, { commitId: review.headSha, path: spot.path, line: spot.line, body }),
      );
      await updateGhQuestion(s.space, q.id, { commentId: c.id });
      posted++;
    } catch (err) {
      s.ctx.log.warn({ err, repo: review.fullName, pr: review.prNumber, questionId: q.id }, "github: could not post a question");
    }
  }
  const open = await syncGhPrOpenQuestions(s.space, review.fullName, review.prNumber);
  if (open > 0)
    await withApi(s, (api) => api.addLabels(review.fullName, review.prNumber, [QUESTION_LABEL])).catch((err: unknown) =>
      s.ctx.log.warn({ err, repo: review.fullName, pr: review.prNumber }, "github: could not label a pull request with questions"),
    );
  return posted;
}

/**
 * The trigger's read of a PR with open questions: its threads, once. A resolved thread records an
 * answer or drops the question; nothing else changes. The label comes off when none is open.
 * Answers how many questions changed.
 */
export async function readAnswers(s: Scope, pr: GhPr, answerers: GithubAnswerer[]): Promise<number> {
  const asked = await listGhQuestions(s.space, { fullName: pr.fullName, prNumber: pr.number, states: ["asked"] });
  if (!asked.length) {
    await syncGhPrOpenQuestions(s.space, pr.fullName, pr.number);
    return 0;
  }
  const bot = await botUserId(s);
  if (bot === null) return 0;
  const { threads, author } = await withApi(s, (api) => api.reviewThreads(pr.fullName, pr.number));
  const now = s.deps.now();
  let changed = 0;
  for (const q of asked) {
    const thread = findThread(threads, q.id, bot);
    if (!thread) continue;
    if (q.threadId !== thread.id) await updateGhQuestion(s.space, q.id, { threadId: thread.id });
    const a = answerOf(thread, { questionId: q.id, bot, answerers, author: author?.id ?? null });
    if (a.kind === "open" || a.kind === "not_answerer") continue;
    const patch =
      a.kind === "dropped"
        ? { state: "dropped", answeredBy: a.by, answeredAt: now }
        : { state: "answered", answer: JSON.stringify(a.comments), answeredBy: a.by, answeredAt: now };
    if (await updateGhQuestion(s.space, q.id, patch, ["asked"])) changed++;
  }
  const open = await syncGhPrOpenQuestions(s.space, pr.fullName, pr.number);
  if (changed && open === 0)
    await withApi(s, (api) => api.removeLabel(pr.fullName, pr.number, QUESTION_LABEL)).catch((err: unknown) =>
      s.ctx.log.warn({ err, repo: pr.fullName, pr: pr.number }, "github: could not take the question label off"),
    );
  return changed;
}

/**
 * One answer of one question: its id and when it was recorded. A question whose fix failed is
 * asked again and answered anew (`settleAnswers`), so its next answer is a new firing.
 */
const firingOf = (q: Pick<GhQuestion, "id" | "answeredAt" | "askedAt">) => `${q.id}@${answerAt(q).getTime()}`;
const answerAt = (q: Pick<GhQuestion, "answeredAt" | "askedAt">) => q.answeredAt ?? q.askedAt;
/** This answer fired a fix already, as recorded in the table (review m1: a restart keeps it). */
const firedAlready = (q: Pick<GhQuestion, "answeredAt" | "askedAt" | "firedAnswerAt">) =>
  q.firedAnswerAt !== null && q.firedAnswerAt.getTime() === answerAt(q).getTime();

/**
 * The answers ready to fire on a PR: every answered question not handed to a fix yet, once the
 * newest answer is `settleMs` old (several threads resolved in a row make one run). The review
 * is the newest one the questions came from. `skip` and `firings` are `firingOf` marks: the same
 * answer fires once, a fresh answer of the same question again. `fired` is what the caller
 * records with `markGhQuestionsFired` once it fired, so a restart does not fire it again. Null:
 * nothing to fire yet.
 */
export async function dueAnswers(
  s: Scope,
  pr: Pick<GhPr, "fullName" | "number">,
  o: { settleMs: number; now: Date; skip?: ReadonlySet<string> },
): Promise<{ questionIds: string[]; reviewId: string; key: string; firings: string[]; fired: { id: string; at: Date }[] } | null> {
  const answered = (
    await listGhQuestions(s.space, { fullName: pr.fullName, prNumber: pr.number, states: ["answered"] })
  ).filter((q) => !firedAlready(q) && !o.skip?.has(firingOf(q)));
  if (!answered.length) return null;
  const newest = Math.max(...answered.map((q) => (q.answeredAt ?? q.askedAt).getTime()));
  if (o.now.getTime() - newest < o.settleMs) return null;
  // At most 50 a run (the payload's bound); the rest fire on a later tick.
  const taken = [...answered].sort((a, b) => a.id.localeCompare(b.id)).slice(0, 50);
  const questionIds = taken.map((q) => q.id);
  const latest = taken.reduce((a, b) => (b.askedAt.getTime() > a.askedAt.getTime() ? b : a));
  const firings = taken.map(firingOf);
  const hash = sha256Hex(firings.join(",")).slice(0, 16);
  const fired = taken.map((q) => ({ id: q.id, at: answerAt(q) }));
  return { questionIds, reviewId: latest.reviewRunId, key: `${pr.fullName}#${pr.number}@answers:${hash}`, firings, fired };
}

/** A question the owner answered, with the finding it asks about and the head it was asked on. */
export interface AnsweredFinding {
  question: GhQuestion;
  finding: GithubFinding;
  /** The head the question's review read. */
  askedOn: string;
  comments: AnswerComment[];
}

/**
 * The questions of `ids` on this PR, in `states`, with their findings and answers, oldest first.
 * A question of another PR, or whose finding is not a question, is left out.
 */
export async function answeredFindings(
  s: Scope,
  pr: { fullName: string; prNumber: number },
  ids: string[],
  states: string[],
): Promise<AnsweredFinding[]> {
  const questions = (await getGhQuestions(s.space, ids)).filter(
    (q) => q.fullName === pr.fullName && q.prNumber === pr.prNumber && states.includes(q.state),
  );
  const reviews = new Map<string, GhRun | null>();
  const out: AnsweredFinding[] = [];
  for (const q of questions) {
    if (!reviews.has(q.reviewRunId)) reviews.set(q.reviewRunId, await getGhRun(s.space, q.reviewRunId));
    const review = reviews.get(q.reviewRunId);
    const parsed = githubFindingsSchema.safeParse(review?.findings);
    const finding = parsed.success ? parsed.data.findings[q.findingIndex] : undefined;
    if (!review || !finding || finding.severity !== "needs_human") continue;
    out.push({ question: q, finding, askedOn: review.headSha, comments: answerComments(q.answer) });
  }
  return out;
}

/** The fix config's answered questions on this review's PR; none for any other scope. */
export const answersFor = (
  s: Scope,
  cfg: Pick<GithubFixNodeConfig, "findings" | "questionIds">,
  review: Pick<GhRun, "fullName" | "prNumber">,
  states: string[],
): Promise<AnsweredFinding[]> =>
  cfg.findings === "answered" ? answeredFindings(s, review, cfg.questionIds ?? [], states) : Promise.resolve([]);

/**
 * The answered questions of a fix round, once the round ended (`row` is its terminal ledger row):
 *
 * - delivered (a stacked PR, a draft, or a commit landed on the branch): `fixed`;
 * - failed or skipped after the round was taken (the run broke, the push failed, the PR moved):
 *   asked again, so the next poll reads the resolved thread, records the answer anew and fires it
 *   in a new round, bounded by `fixPrsPerPr` and the daily cap;
 * - escalated without delivery (refused, the Fixer changed nothing): left `answered`, not fired
 *   again by itself; the run says why.
 *
 * A round refused before it was taken is `deferAnswers`'s.
 */
export async function settleAnswers(s: Scope, row: Pick<GhRun, "state" | "delivered" | "fullName" | "prNumber">, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const to = row.delivered ? "fixed" : row.state === "failed" || row.state === "skipped" ? "asked" : null;
  if (!to) return;
  for (const id of ids) await updateGhQuestion(s.space, id, { state: to }, ["answered"]);
  if (to === "asked") await syncGhPrOpenQuestions(s.space, row.fullName, row.prNumber);
}

/**
 * Refusals of a fix of answers, before its round was taken, that pass by themselves, and when the
 * answers may fire again: the next local midnight for the daily cap and the budget, at once (after
 * the debounce) for a pause, which the trigger itself waits out, for a PR that moved before the
 * fix started, which fires again on the new head, and for a fix that waits for GitHub CI, which
 * the trigger holds until CI on the head has run and could be read (`answersWaitForCi`). The per-PR rounds do not
 * come back.
 */
export const DEFERRED_REFUSALS: Readonly<Record<string, "midnight" | "now">> = {
  daily_cap: "midnight",
  budget: "midnight",
  paused: "now",
  stale_head: "now",
  ci_not_run: "now",
};

/**
 * A fix of answers refused before it started (`row` its terminal ledger row): the answers stay
 * `answered`, and their `answered_at` moves to when they may fire again (`DEFERRED_REFUSALS`).
 * The trigger reads that as a new answer, so they fire once more, under a new key, once it has
 * settled; until then the Review page shows them answered and not started. Any other refusal
 * leaves them as they are.
 */
export async function deferAnswers(s: Scope, row: Pick<GhRun, "state" | "reason">, ids: string[]): Promise<void> {
  const when = row.state === "skipped" && row.reason ? DEFERRED_REFUSALS[row.reason] : undefined;
  if (!ids.length || !when) return;
  const now = s.deps.now();
  const at = when === "midnight" ? nextMidnight(now, s.space.timezone) : now;
  for (const id of ids) await updateGhQuestion(s.space, id, { answeredAt: at }, ["answered"]);
}

// ── answered in Polvo (github-loop design §5) ──────────────────────────────────────────────

/** Who an answer given on the Review page is from, in the stored answer and the Fixer's prompt. */
export const IN_APP_AUTHOR = "owner (in Polvo)";
/** The bot's reply that carries an answer given in Polvo: found again by the bot's id and this. */
export const answerMarker = (questionId: string) => `<!-- polvo:answer id=${questionId} -->`;
/** The most characters of an in-app answer's text posted on GitHub. */
export const IN_APP_REPLY_MAX = 2400;

/** What an answer in Polvo did. `posted`: the reply is in the thread and the thread resolved. */
export type InAppAnswer =
  | { ok: true; posted: boolean; message: string | null }
  | { ok: false; code: "not_found" | "conflict" | "invalid"; message: string };

const NOT_POSTED = "Saved in Polvo, but it could not be posted on GitHub. The fix still starts from it.";

/**
 * The bot's reply in the thread: inert markdown (no mention, link or HTML), capped, marked. Pass
 * redacted text: an option is the reviewer agent's, and its question went out redacted.
 */
export function buildInAppReply(text: string, questionId: string): string {
  return [`Answer from the owner: ${toGithubMarkdown(text, IN_APP_REPLY_MAX)}`, "", answerMarker(questionId)].join("\n");
}

/** The stored text of an answer given in Polvo: "<choice> — <note>". */
export const inAppText = (choice: string | null, note: string | null): string =>
  [choice, note].filter((x): x is string => !!x && x.trim().length > 0).join(" — ");

/**
 * The owner answers a question on the Review page. The answer is recorded first, guarded on
 * `asked` (a double submit or a resolve read from GitHub meanwhile is a conflict, never a second
 * answer); the trigger's `dueAnswers` fires its fix as for an answer on GitHub. Then, best effort,
 * the bot says so in the thread and resolves it (`postInAppAnswer`): a failure there is logged and
 * answered as `posted: false`; the answer stays.
 */
export async function answerInApp(
  s: Scope,
  id: string,
  input: { choice?: string | undefined; note?: string | undefined },
): Promise<InAppAnswer> {
  const [q] = await getGhQuestions(s.space, [id]);
  if (!q) return { ok: false, code: "not_found", message: "That question" };
  if (q.state !== "asked") return { ok: false, code: "conflict", message: "This question was already answered." };
  const pr = await getGhPr(s.space, q.fullName, q.prNumber);
  if (!pr || pr.closedAt) return { ok: false, code: "conflict", message: "That pull request is not open." };
  if (pr.fromFork) return { ok: false, code: "conflict", message: "Questions on a fork's pull request are answered on GitHub." };
  const review = await getGhRun(s.space, q.reviewRunId);
  const parsed = githubFindingsSchema.safeParse(review?.findings);
  const finding = parsed.success ? parsed.data.findings[q.findingIndex] : undefined;
  const options = (finding && "options" in finding ? finding.options : null) ?? [];
  // The queue shows the options redacted and capped (`queue.ts`): either form names one.
  const redact = redactorOf(s.ctx.services);
  const choice = input.choice ? (options.find((o) => o === input.choice || redact(o).slice(0, 200) === input.choice) ?? null) : null;
  if (input.choice && choice === null) return { ok: false, code: "invalid", message: "Pick one of the question's options." };
  const note = input.note?.trim() || null;
  if (!choice && !note) return { ok: false, code: "invalid", message: "Pick an option or write a note." };
  const text = inAppText(choice, note);
  const row = await updateGhQuestion(
    s.space,
    id,
    { state: "answered", answer: JSON.stringify([{ author: IN_APP_AUTHOR, body: text }]), answeredBy: null, answeredAt: s.deps.now() },
    ["asked"],
  );
  if (row) await syncGhPrOpenQuestions(s.space, q.fullName, q.prNumber);
  if (!row) return { ok: false, code: "conflict", message: "This question was already answered." };
  const posted = await postInAppAnswer(s, row, text);
  return { ok: true, posted, message: posted ? null : NOT_POSTED };
}

/**
 * Posts an answer given in Polvo again, when its first post failed ("Try again"). Only for a
 * question answered in Polvo; a reply already in the thread is not posted twice.
 */
export async function repostInAppAnswer(s: Scope, id: string): Promise<InAppAnswer> {
  const [q] = await getGhQuestions(s.space, [id]);
  if (!q) return { ok: false, code: "not_found", message: "That question" };
  const mine = answerComments(q.answer).find((c) => c.author === IN_APP_AUTHOR);
  if (q.state === "asked" || q.state === "dropped" || !mine)
    return { ok: false, code: "conflict", message: "This question was not answered in Polvo." };
  const posted = await postInAppAnswer(s, q, mine.body);
  return { ok: true, posted, message: posted ? null : NOT_POSTED };
}

/** The bot's reply and resolve in the question's thread, and the label at no open question. */
async function postInAppAnswer(s: Scope, q: GhQuestion, text: string): Promise<boolean> {
  try {
    const bot = await botUserId(s);
    if (bot === null) throw new Error("the bot's account is not known");
    const { threads } = await withApi(s, (api) => api.reviewThreads(q.fullName, q.prNumber));
    const thread = (q.threadId ? threads.find((t) => t.id === q.threadId) : null) ?? findThread(threads, q.id, bot);
    if (!thread) throw new Error("the question's thread is not on GitHub");
    if (q.threadId !== thread.id) await updateGhQuestion(s.space, q.id, { threadId: thread.id });
    const marker = answerMarker(q.id);
    if (!thread.comments.some((c) => c.author?.id === bot && c.body.includes(marker)))
      await withApi(s, (api) => api.replyToThread(thread.id, buildInAppReply(redactorOf(s.ctx.services)(text), q.id)));
    if (!thread.isResolved) await withApi(s, (api) => api.resolveThread(thread.id));
  } catch (err) {
    s.ctx.log.warn({ err, repo: q.fullName, pr: q.prNumber, questionId: q.id }, "github: could not post an answer given in Polvo");
    return false;
  }
  const open = await syncGhPrOpenQuestions(s.space, q.fullName, q.prNumber);
  if (open === 0)
    await withApi(s, (api) => api.removeLabel(q.fullName, q.prNumber, QUESTION_LABEL)).catch((err: unknown) =>
      s.ctx.log.warn({ err, repo: q.fullName, pr: q.prNumber }, "github: could not take the question label off"),
    );
  return true;
}
