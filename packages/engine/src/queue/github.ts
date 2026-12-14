// The queue's `github` entries (github-autofix design 2.6): what the GitHub plugin's review loop
// leaves for the owner on GitHub. Each links out (`url`), since Polvo never merges; a question can
// also be answered here (`answer`, github-loop design §5), every other waiting entry can be
// dismissed (`dismiss`, #153), and a loop that stopped can be run again (`retry`). Each closes by
// itself once the plugin's poll sees GitHub change.
// The plugin reads them from its own tables (`GitHubControl.queue`); this file only puts them in
// words. The engine does not depend on the plugin: `GithubQueueItem` here is the plugin's shape.
import type { SpaceRef } from "@polvo/kernel";
import { getAutomation } from "@polvo/db";

import type { QueueEntry, QueueSource } from "./types.js";

/**
 * The plugin's kinds: question, answered not started, ready, fix to merge, fix failed, rounds used,
 * base conflict, findings that need a person, and the loop in progress (none of the others).
 */
export const GITHUB_QUEUE_KINDS = ["question", "answered", "ready", "fix", "fix_failed", "rounds", "conflict", "needs_person", "loop"] as const;
export type GithubQueueKind = (typeof GITHUB_QUEUE_KINDS)[number];

/** One thing GitHub leaves for the owner, as `packages/plugins/github/src/queue.ts` gives it. */
export interface GithubQueueItem {
  kind: GithubQueueKind;
  /** A uuid: the question, the review, or the fix's ledger row. */
  id: string;
  repo: string;
  prNumber: number;
  /** Untrusted, as GitHub had it. */
  prTitle: string;
  prUrl: string;
  /** Where it opens on GitHub. */
  url: string;
  automationId: string | null;
  automationRunId: string | null;
  since: Date;
  question?: { text: string; options: string[]; recommended: string | null };
  count?: number;
  /** `needs_person`: the titles of the findings only a person can decide. */
  findings?: string[];
  reason?: string | null;
  message?: string | null;
  fixed?: number;
  decisions?: number;
  checks?: { command: string; install: boolean; passed: boolean }[] | null;
  /** `ready`, `loop`: GitHub CI on the head as the plugin last read it, and the sources it could not read. */
  ci?: GithubCi;
  draft?: boolean;
  loop?: GithubLoop;
  /** `loop`: today's review cap for the repo holds the head's review back; tried again from `until` (#451). */
  dailyCap?: { until: Date };
}

/**
 * GitHub CI on a ready head, or on the head of a loop in progress (the plugin's `gh_prs.ci_state` and `ci_unread`). `state` null: not
 * read on this head. `unread`: a source the token could not read; `denied` when GitHub refused it,
 * `needs` when GitHub named the permission the workflow runs want (`actions`).
 */
export interface GithubCi {
  state: string | null;
  unread: { source: string; denied: boolean; needs?: string | undefined }[];
}

/** Where a PR's loop stands (the plugin's `LoopState`). */
export interface GithubLoop {
  waitingOn: "sync" | "review" | "fix" | "answer" | "ci" | "ready" | "owner" | "idle";
  round: { used: number; of: number | null };
  tries: { k: number; of: number | null } | null;
  ci: string | null;
  lastStop: { reason: string | null; message: string | null; at: Date } | null;
  /** A fix or base sync of the head waits for GitHub CI, which GitHub did not start or the plugin could not read. */
  fixesPaused?: boolean;
}

/** A fix or sync that waits for GitHub CI to run (the plugin's `CI_PAUSED`). */
export const FIXES_PAUSED_WORDS = "Fixes are paused until CI runs.";
/** The same on a head whose workflow runs could not be read (the plugin's `CI_PAUSED_UNREAD`). */
export const FIXES_PAUSED_UNREAD_WORDS = "Fixes are paused until CI on this commit can be read.";

const WAIT_WORDS: Record<GithubLoop["waitingOn"], string> = {
  sync: "Merging its base",
  review: "A review",
  fix: "A fix",
  answer: "Your answer",
  ci: "GitHub CI",
  ready: "Nothing: ready to merge",
  owner: "You: the loop stopped",
  idle: "A new commit",
};

/** "attempts_used" → "Attempts used": a stop with no sentence still says something readable. */
const plainReason = (reason: string | null): string => {
  const words = (reason ?? "").replaceAll("_", " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "";
};

/** A loop whose review today's cap held back (the plugin's `dailyCap`): it waits on midnight. */
export const DAILY_CAP_WAIT_WORDS = "Midnight: today's reviews for this repo are used";
export const DAILY_CAP_ASKS =
  "Today's reviews for this repo are used, so this pull request is reviewed after midnight. To review more pull requests a day, raise Reviews a day for the repo in Settings › GitHub.";

/** What a loop held on CI it cannot read waits on: the owner, who alone can let the token read it. */
const WAIT_UNREAD_WORDS = "You: Polvo cannot read GitHub CI";

/** `unread`: CI on the head could not be read (the plugin's `unknown`). */
function loopDetails(l: GithubLoop | undefined, unread = false, capped = false): { label: string; value: string }[] {
  if (!l) return [];
  const of = (n: number | null) => (n === null ? "" : ` of ${n}`);
  // The stop's own sentence. Its reason is a code for the ledger, shown (in plain words) only
  // when the run left no sentence.
  const stop = l.lastStop ? (l.lastStop.message ?? plainReason(l.lastStop.reason)) : "";
  return [
    { label: "Waiting on", value: capped ? DAILY_CAP_WAIT_WORDS : unread && l.waitingOn === "ci" ? WAIT_UNREAD_WORDS : WAIT_WORDS[l.waitingOn] },
    { label: "Round", value: `${l.round.used}${of(l.round.of)}` },
    ...(l.tries ? [{ label: "Try", value: `${l.tries.k}${of(l.tries.of)}` }] : []),
    ...detail("CI", l.ci),
    ...(l.fixesPaused ? [{ label: "Fixes", value: unread ? FIXES_PAUSED_UNREAD_WORDS : FIXES_PAUSED_WORDS }] : []),
    ...detail("Last stop", stop),
  ];
}

/**
 * Whether the owner can run the loop again on the pull request (`POST .../pulls/:number/run`, which
 * fires its automation on the current head): a loop that stopped, whatever stopped it (a review
 * skipped for a limit the owner may have changed, a failed or escalated run, CI stuck), a fix that
 * did not pass its checks, fix rounds used, a base sync that conflicted. A run that is refused again
 * says why.
 */
const retriable = (i: GithubQueueItem): boolean =>
  i.kind === "fix_failed" || i.kind === "conflict" || i.kind === "rounds" || i.kind === "needs_person" || (i.kind === "loop" && i.loop?.waitingOn === "owner");

/**
 * The stopped entry's pull request, for `retry`, and the automation whose run stopped, so that one
 * runs again: null when it has nothing to retry, or a name the route cannot take.
 */
function retryOf(i: GithubQueueItem): NonNullable<QueueEntry["retry"]> | null {
  if (!retriable(i)) return null;
  const [owner, repo, ...rest] = i.repo.split("/");
  if (!owner || !repo || rest.length || !Number.isInteger(i.prNumber) || i.prNumber < 1) return null;
  return { owner, repo, number: i.prNumber, ...(i.automationId ? { automationId: i.automationId } : {}) };
}

/** What a loop that stopped asks of the owner, by the stop's reason (the plugin's `OWNER_SKIPS` and the rest). */
/** A stopped loop whose CI is red: the CI fix had its go, or the newest run stopped short. */
export const CI_RED_STOP_WORDS =
  "CI is failing on this pull request and Polvo is not fixing it further. Open the failed checks on GitHub. A new commit starts the loop again.";

function stopWords(reason: string | null, ci: string | null = null): string {
  // CI nobody started is said first: no review limit or last stop matters until it runs.
  if (ci === CI_NOT_RUN_WORDS) return CI_NOT_RUN_WORDS;
  switch (reason) {
    case "too_large":
      return 'Polvo did not review it: the change is over the automation\'s size limit. To change the limit, open the automation in Automations, pick its "Review it" step, and under Advanced set Skip large pull requests. Then review it again here. Or split the pull request.';
    case "pr_cap":
      return 'Polvo used its reviews on this pull request and stops reviewing it. New commits are not reviewed. For more, raise Reviews per pull request under Advanced in the automation\'s "Review it" step, then review it again here.';
    default:
      if (ci === "red") return CI_RED_STOP_WORDS;
      return "The loop stopped and waits on you. Last stop says why; the run has the rest.";
  }
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** The refusals of a fix of answers that pass by themselves (the plugin's `DEFERRED_REFUSALS`). */
const PASSING = new Set(["daily_cap", "budget", "paused", "stale_head", "ci_not_run"]);

function checksWords(checks: GithubQueueItem["checks"]): string {
  const ran = (checks ?? []).filter((c) => !c.install);
  if (!ran.length) return "None ran on this pull request";
  return ran.map((c) => `${c.command} ${c.passed ? "passed" : "failed"}`).join(", ");
}

const andList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/**
 * What to grant for a refused source. A fine-grained token has no Checks permission (GitHub's list
 * of what its permissions open has no check-runs endpoint); a classic token reads a private
 * repository's check runs with the `repo` scope (GitHub's check-runs reference).
 */
const GRANT: Record<string, string> = {
  "workflow runs": "Give the token Actions: Read.",
  "commit statuses": "Give the token Commit statuses: Read.",
  "check runs":
    "Fine-grained tokens cannot be given access to check runs; a classic token needs the repo scope. Checks from apps other than GitHub Actions are not seen.",
};

/** The sources that could not be read, in words, with what to grant for a refusal. Empty when none. */
function unreadWords(unread: GithubCi["unread"]): string {
  const names = (denied: boolean) => [...new Set(unread.filter((u) => u.denied === denied).map((u) => u.source))];
  const denied = names(true);
  const failed = names(false);
  const the = (xs: string[]) => andList(xs.map((x) => `the ${x}`));
  // Actions: Read is asked for only when GitHub named it.
  const named = unread.some((u) => u.source === "workflow runs" && u.needs === "actions");
  return [
    ...(denied.length ? [`Could not read ${the(denied)}: the GitHub token has no access to them.`, ...denied.flatMap((d) => (d === "workflow runs" && !named ? [] : (GRANT[d] ?? [])))] : []),
    ...(failed.length ? [`Could not read ${the(failed)}.`] : []),
  ].join(" ");
}

/**
 * GitHub CI on the head when GitHub started none of its failed jobs (the plugin's `not_run`, and its
 * `CI_NOT_RUN`): an account whose Actions billing or spending limit stopped every job.
 */
const CI_NOT_RUN_WORDS =
  "GitHub did not start CI for this commit (no job ran). Check the repository's Actions billing or spending limit, then re-run CI.";

/**
 * The ready entry's checks: polvo's own (`checksWords`), then GitHub CI on the head (passed, not
 * started, or none found when a source could not be read), then what could not be read. "None ran" only when polvo
 * ran none and GitHub CI on the head had none, every source read. `ci.state` null (CI not kept for
 * this head): only polvo's own are known.
 */
function readyChecksWords(checks: GithubQueueItem["checks"], ci: GithubCi | undefined): string {
  const ran = (checks ?? []).some((c) => !c.install);
  const unread = unreadWords(ci?.unread ?? []);
  const github =
    ci?.state === "green"
      ? "GitHub CI passed."
      : ci?.state === "not_run"
        ? CI_NOT_RUN_WORDS
        : ci?.state === "none" && unread
          ? "No GitHub CI found on this commit."
          : "";
  const tail = [github, unread].filter(Boolean).join(" ");
  if (ran) return tail ? `${checksWords(checks)}. ${tail}` : checksWords(checks);
  if (tail) return tail;
  return ci?.state === null ? "Polvo ran none on this pull request" : checksWords(checks);
}

const detail = (label: string, value: string | null | undefined) => (value ? [{ label, value }] : []);

/**
 * A loop held because GitHub refused the head's workflow runs and named Actions as what they need
 * (the plugin's CI state `unknown`, issue #57): until the token has Actions: Read the loop calls
 * nothing ready, starts no CI fix, and, where GitHub CI checks the fixes, holds the fixes and base
 * syncs (elsewhere they run on the repository's own checks in the sandbox).
 */
export const LOOP_NEEDS_ACTIONS_WORDS =
  "Polvo is waiting: it cannot see whether CI ran on this pull request until the GitHub token has Actions: Read. Give the token that permission on GitHub, then check the connection again in Settings.";

/**
 * A loop held because the head's workflow runs could not be read and nothing proves which
 * permission is missing (a 403 that names none, a 401, a 404; the plugin's `CI_UNREAD`).
 */
export const LOOP_CI_UNREAD_WORDS =
  "Polvo is waiting: it could not read this pull request's workflow runs, so it cannot see whether CI ran. Check the bot token's access to this repository and its Actions permission. Polvo reads again by itself.";

/**
 * The loop waits on a head whose workflow runs could not be read (the plugin's CI state `unknown`).
 * Only the owner can change that (the token's permission or its access), so the entry waits on the
 * owner and counts in the badge, as a stopped loop does.
 */
const heldUnread = (i: GithubQueueItem): boolean => i.loop?.waitingOn === "ci" && i.ci?.state === "unknown";
/** GitHub named Actions as what the runs need (`needs`): only then is the permission named. */
const heldForActions = (i: GithubQueueItem): boolean =>
  heldUnread(i) && !!i.ci?.unread.some((u) => u.source === "workflow runs" && u.needs === "actions");

/** What a `loop` entry asks: why it stopped, what holds it on CI, or that it is under way. */
function loopAsks(i: GithubQueueItem, stopped: boolean): string {
  if (stopped) return stopWords(i.loop?.lastStop?.reason ?? null, i.loop?.ci ?? null);
  if (heldForActions(i)) return LOOP_NEEDS_ACTIONS_WORDS;
  if (heldUnread(i)) return LOOP_CI_UNREAD_WORDS;
  return i.dailyCap ? DAILY_CAP_ASKS : "Polvo is still working on this pull request. Nothing to do yet.";
}

/** What each kind is called, says and shows. */
function words(i: GithubQueueItem): Pick<QueueEntry, "title" | "asks" | "details" | "problem"> {
  const pr = [{ label: "Pull request", value: i.prUrl }];
  const repo = { label: "Repository", value: `${i.repo}#${i.prNumber}` };
  switch (i.kind) {
    case "question": {
      const q = i.question;
      const options = q?.options.map((o) => (o === q.recommended ? `${o} (polvo would pick this)` : o)).join("; ");
      return {
        title: `Question for you: ${i.prTitle}`,
        asks: "Answer here, or in its thread on GitHub and resolve the thread. The fix starts from your answer.",
        details: [...detail("Question", q?.text), ...detail("Options", options), repo, ...pr],
        problem: null,
      };
    }
    case "answered": {
      const passes = !!i.reason && PASSING.has(i.reason);
      return {
        title: `Answered, not started: ${i.prTitle}`,
        asks: passes
          ? "Your answers wait for a fix that could not start yet. Polvo starts it again by itself once that passes."
          : "Your answers wait for a fix that will not start: the fix rounds of this pull request are used.",
        // The title says it did not start; the problem says why, once (no "Why" fact beside it, #386).
        details: [{ label: "Answers", value: String(i.count ?? 0) }, repo, ...pr],
        // `||`, not `??`: an empty reason still marks the entry as stuck (the web app tests `problem` by truthiness).
        problem: i.message || "The fix was refused.",
      };
    }
    case "ready":
      return {
        title: `Ready to merge: ${i.prTitle}`,
        asks: "Reviewed, nothing left to fix and no question open. Merge it on GitHub: Polvo never merges.",
        details: [
          { label: "Fixed", value: `${plural(i.fixed ?? 0, "finding")}, ${plural(i.decisions ?? 0, "decision")}` },
          { label: "Checks", value: readyChecksWords(i.checks, i.ci) },
          repo,
          ...pr,
        ],
        problem: null,
      };
    case "fix":
      return {
        title: `Fix to merge: ${i.prTitle}`,
        asks: "Polvo opened a pull request with fixes into this one. Merge it on GitHub to take them.",
        details: [{ label: "Fix pull request", value: i.url }, { label: "Checks", value: checksWords(i.checks) }, repo, ...pr],
        problem: null,
      };
    case "fix_failed":
      return {
        title: `Fix did not pass its checks: ${i.prTitle}`,
        asks: i.draft
          ? "Polvo opened its fix as a draft that names the failing check. Look at it on GitHub, or at the run."
          : "Nothing was pushed. The run shows which check failed.",
        details: [
          ...detail("Why", i.message),
          { label: "Checks", value: checksWords(i.checks) },
          ...(i.draft ? [{ label: "Fix pull request", value: i.url }] : []),
          repo,
          ...pr,
        ],
        problem: "Its checks failed.",
      };
    case "conflict":
      return {
        title: `Base not merged: ${i.prTitle}`,
        asks: "Polvo could not bring this pull request up to date with its base. Update the branch on GitHub, or merge the base yourself.",
        details: [...detail("Why", i.message), repo, ...pr],
        problem: "It conflicts with its base.",
      };
    case "needs_person":
      return {
        title: `Needs your decision: ${i.prTitle}`,
        asks: "The review found something only a person can decide, and nothing is asking you about it yet. Open the pull request and decide it. Then try again here so Polvo reviews and fixes from your decision, or dismiss this if it is dealt with.",
        details: [
          ...detail("Finding", (i.findings ?? []).join("; ")),
          ...detail("Review", i.message),
          repo,
          ...pr,
        ],
        problem: null,
      };
    case "loop": {
      const stopped = i.loop?.waitingOn === "owner";
      return {
        title: stopped ? `Stopped: ${i.prTitle}` : heldUnread(i) ? `Waiting on you: ${i.prTitle}` : `In the loop: ${i.prTitle}`,
        asks: loopAsks(i, stopped),
        details: [...loopDetails(i.loop, i.ci?.state === "unknown", i.dailyCap !== undefined), repo, ...pr],
        problem: null,
      };
    }
    case "rounds":
      return {
        title: `Fix rounds used: ${i.prTitle}`,
        asks: "Polvo stopped fixing this pull request with findings left. Its comment on GitHub lists them.",
        details: [...detail("Why", i.message), repo, ...pr],
        problem: null,
      };
  }
}

/**
 * What the owner can do with it. A question is answered; any other entry that waits on the owner can
 * be dismissed (`POST /api/plugins/github/runs/:id/dismiss`, until a new run on the PR) and, when
 * stopped, retried. A loop under way decides nothing.
 */
function actionsOf(i: GithubQueueItem, waiting: boolean, retry: boolean): QueueEntry["actions"] {
  if (i.kind === "question") return ["answer", "open"];
  if (!waiting) return ["open"];
  return retry ? ["retry", "dismiss", "open"] : ["dismiss", "open"];
}

export function githubEntry(i: GithubQueueItem, automationName: string | null): QueueEntry {
  const retry = retryOf(i);
  // A loop held on CI it cannot read is not under way: only the owner can let the token read it.
  const waiting = !(i.kind === "loop" && i.loop?.waitingOn !== "owner" && !heldUnread(i));
  return {
    id: `github:${i.id}`,
    kind: "github",
    sourceId: i.id,
    ...words(i),
    from: { kind: "automation", threadId: null, agentId: null, label: automationName ?? i.repo },
    actions: actionsOf(i, waiting, retry !== null),
    ...(i.kind === "question" && i.question ? { question: i.question } : {}),
    ...(retry ? { retry } : {}),
    ...(i.kind === "loop" && i.dailyCap ? { dailyCap: i.dailyCap } : {}),
    link: i.automationId && i.automationRunId ? `/automations/${i.automationId}/runs/${i.automationRunId}` : "/settings/github",
    url: i.url,
    blocking: false,
    since: i.since,
    expiresAt: null,
    state: waiting ? "waiting" : "in_progress",
  };
}

/**
 * GitHub's entries. `load` is `GitHubControl.queue`; a space where the plugin is off, or that it
 * cannot read, gives none (the rest of the queue still shows).
 */
export function githubSource(load: (space: SpaceRef) => Promise<GithubQueueItem[]>): QueueSource {
  return {
    name: "github",
    async entries(space) {
      // Whether it refuses or throws (a plugin that is off in this space may do either).
      const items = await Promise.resolve()
        .then(() => load(space))
        .catch(() => []); // ignore: a plugin off in this space has no queue to show
      if (items.length === 0) return [];
      const names = new Map<string, string | null>();
      for (const id of new Set(items.map((i) => i.automationId).filter((x): x is string => !!x)))
        names.set(id, (await getAutomation(space, id))?.name ?? null);
      return items.map((i) =>
        githubEntry(i, i.automationId ? (names.get(i.automationId) ?? null) : null),
      );
    },
  };
}
