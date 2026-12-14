// A busy branch is hands off for writes (#456): the loop pushes nothing to a pull request's branch
// (a fix run of any scope, or the base sync) while someone else is working on it. Reviews still run.
// Busy is one of: an open pull request into this head (a stacked fix PR, not the loop's own), a
// Polvo chat with a run in progress on the pull request or its branch, or a push to the head by the
// token's own account, not the loop's marked fixer, in the last `RECENT_PUSH_MS`.
import { listActiveSessionWorkOnPr } from "@polvo/db";

import { GITHUB_FIX_BRANCH_RE } from "@polvo/shared";

import { isOwnCommit } from "./mark.js";
import { botIdOrNull, markKeyFor, withApi, type Scope } from "./scope.js";

export const RECENT_PUSH_MS = 10 * 60_000;

/** Marks the one waiting comment, in the shape polvo's own markers have (it is never fed back to a run). */
export const BUSY_MARKER = "<!-- polvo:busy id=00000000-0000-4000-8000-000000000456 -->";

export interface BusyAt {
  repo: string;
  prNumber: number;
  headRef: string;
  headSha: string;
}

/**
 * Why this pull request's branch is busy, in words for the pull request, or null. A read GitHub
 * cannot answer is no proof the branch is free: it counts as busy, and the next trigger asks again.
 */
export async function busyReason(s: Scope, at: BusyAt): Promise<string | null> {
  try {
    return await readBusy(s, at);
  } catch (err) {
    s.ctx.log.warn({ err, repo: at.repo, pr: at.prNumber }, "github: could not check whether the branch is busy");
    return "Waiting: GitHub could not be read to check whether this branch is busy.";
  }
}

async function readBusy(s: Scope, at: BusyAt): Promise<string | null> {
  const open = await withApi(s, (api) => api.pulls(at.repo, "open", 100));
  const stacked = open.find((p) => p.base.ref === at.headRef && p.number !== at.prNumber && !GITHUB_FIX_BRANCH_RE.test(p.head.ref));
  if (stacked) return `Waiting: fix PR #${stacked.number} is open into this branch.`;

  const chats = await listActiveSessionWorkOnPr(s.space, { repo: at.repo, prNumber: at.prNumber, headRef: at.headRef });
  if (chats.length) return "Waiting: another run is working on this pull request.";

  // Who pushed last is unknown without the bot's id, or the commit's time: that is no proof of free.
  const unknown = "Waiting: could not tell who pushed last.";
  const bot = await botIdOrNull(s);
  if (bot === null) return unknown;
  const commit = await withApi(s, (api) => api.commit(at.repo, at.headSha));
  if (commit.author?.id !== bot && commit.committer?.id !== bot) return null;
  const when = Date.parse(commit.commit.committer?.date ?? "");
  if (!Number.isFinite(when)) return unknown;
  if (s.deps.now().getTime() - when < RECENT_PUSH_MS && !isOwnCommit({ key: markKeyFor(s), bot, repo: at.repo, commit }))
    return "Waiting: an agent pushed to this branch in the last 10 minutes.";
  return null;
}

/**
 * Says `reason` on the pull request: one comment, edited when the reason changes, never repeated.
 * A failure is only logged.
 */
export async function sayBusy(s: Scope, log: { warn: (o: object, msg: string) => void }, pr: { repo: string; prNumber: number }, reason: string): Promise<void> {
  const at = { repo: pr.repo, pr: pr.prNumber };
  const bot = await botIdOrNull(s);
  const body = `${reason}\n\n[auto-fix] writes to this branch again once it is free. Reviews go on.\n\n${BUSY_MARKER}`;
  try {
    const said = await withApi(s, (api) => api.comments(pr.repo, pr.prNumber));
    const mine = said.find((k) => (k.body ?? "").includes(BUSY_MARKER) && bot !== null && k.user?.id === bot);
    if (mine?.body === body) return;
    if (mine) await withApi(s, (api) => api.editComment(pr.repo, mine.id, body));
    else await withApi(s, (api) => api.comment(pr.repo, pr.prNumber, body));
  } catch (err) {
    log.warn({ err, ...at }, "github: could not say the branch is busy");
  }
}

/** What the waiting comment says once the branch is free again (#542): the wait is over, not still on. */
export const FREE_TEXT = "The wait is over: nothing else is working on this branch now.\n\n[auto-fix] is trying again.";

/**
 * The branch is free (`busyReason` said null) and a fix or sync starts, or is fired to: the waiting
 * comment, if the bot left one, is edited once to say the wait is over, so it never says "Waiting"
 * about a branch that is free. No comment, or one that says so already, is left alone. A failure
 * is only logged.
 */
export async function sayFree(s: Scope, log: { warn: (o: object, msg: string) => void }, pr: { repo: string; prNumber: number }): Promise<void> {
  const body = `${FREE_TEXT}\n\n${BUSY_MARKER}`;
  try {
    const bot = await botIdOrNull(s);
    if (bot === null) return;
    const said = await withApi(s, (api) => api.comments(pr.repo, pr.prNumber));
    const mine = said.find((k) => (k.body ?? "").includes(BUSY_MARKER) && k.user?.id === bot);
    if (!mine || mine.body === body) return;
    await withApi(s, (api) => api.editComment(pr.repo, mine.id, body));
  } catch (err) {
    log.warn({ err, repo: pr.repo, pr: pr.prNumber }, "github: could not say the branch is free");
  }
}
