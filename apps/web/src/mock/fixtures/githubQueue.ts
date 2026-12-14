import type { GithubRunDto, QueueEntryDto } from "@polvo/shared";

import { fid } from "../ids";
import { K, SPACE } from "./ids";

/**
 * What the GitHub plugin's review loop leaves for the owner on GitHub (github-autofix design 2.6),
 * as the review queue lists it in the Mavu space: one entry per row of the design's table, in the
 * engine's words (`packages/engine/src/queue/github.ts`). Each opens its page on GitHub; the
 * question can also be answered here (`answer`, `POST /plugins/github/questions/:id/answer`), every
 * other one dismissed (`dismiss`, `POST /plugins/github/runs/:id/dismiss`), and the stopped ones,
 * the failed fix and the used rounds run again (`retry`, `POST
 * /plugins/github/repos/:owner/:repo/pulls/:number/run`): they then start, but the review cap one,
 * which is skipped again and says so.
 * Made-up repository and addresses. In their own space, so the other spaces' queues (and the tests
 * that empty them) are as they were.
 */
const g = (n: number) => fid(K.misc, 7_400_000 + n);
const REPO = "mavu-studio/player";
const AUTOMATION = "Review and fix issues · mavu-studio/player";
const pr = (n: number) => `https://github.com/${REPO}/pull/${n}`;
const repo = (n: number) => ({ label: "Repository", value: `${REPO}#${n}` });

type Row = Pick<QueueEntryDto, "title" | "asks" | "details" | "problem" | "url" | "question"> & {
  n: number;
  minutesAgo: number;
  /** The plugin's kind (`GithubQueueKind`): it decides the entry's actions, as the engine does. */
  kind: "question" | "answered" | "ready" | "fix" | "fix_failed" | "rounds" | "conflict" | "needs_person" | "loop";
  /** The pull request. */
  pr: number;
  /** A stopped loop: the stop's reason and sentence. */
  stop?: { reason: "too_large" | "pr_cap" | "harness_error"; message: string };
};

/** What the owner can run again (the engine's `retriable`): a stopped loop, a failed fix, rounds used, a conflict. */
const retriable = (r: Row): boolean =>
  r.kind === "fix_failed" || r.kind === "rounds" || r.kind === "conflict" || r.kind === "needs_person" || (r.kind === "loop" && r.stop !== undefined);

const LARGE = "3,342 changed lines, over the 3,000 limit. Raise the limit in the automation's settings or split the pull request.";
const CAP = "This pull request had its 10 reviews.";
const NO_AGENT = "That agent does not exist.";
const stopDetails = (n: number, message: string) => [
  { label: "Waiting on", value: "You: the loop stopped" },
  { label: "Round", value: "0" },
  { label: "CI", value: "green" },
  { label: "Last stop", value: message },
  repo(n),
  { label: "Pull request", value: pr(n) },
];

const ROWS: Row[] = [
  {
    n: 1,
    kind: "question",
    pr: 52,
    minutesAgo: 25,
    title: "Question for you: Keep chat tabs across reloads",
    asks: "Answer here, or in its thread on GitHub and resolve the thread. The fix starts from your answer.",
    question: {
      text: "Should open tabs be kept per device or per account?",
      options: ["Per device", "Per account"],
      recommended: "Per device",
    },
    details: [
      { label: "Question", value: "Should open tabs be kept per device or per account?" },
      { label: "Options", value: "Per device (polvo would pick this); Per account" },
      repo(52),
      { label: "Pull request", value: pr(52) },
    ],
    problem: null,
    url: `${pr(52)}#discussion_r2210457`,
  },
  {
    n: 2,
    kind: "answered",
    pr: 50,
    minutesAgo: 70,
    title: "Answered, not started: Rename the review queue's kinds",
    asks: "Your answers wait for a fix that could not start yet. Polvo starts it again by itself once that passes.",
    details: [
      { label: "Answers", value: "2" },
      repo(50),
      { label: "Pull request", value: pr(50) },
    ],
    problem: "Today's 10 fix runs for this repo are used. More tomorrow.",
    url: pr(50),
  },
  {
    n: 3,
    kind: "ready",
    pr: 48,
    minutesAgo: 140,
    title: "Ready to merge: Add the chat tabs",
    asks: "Reviewed, nothing left to fix and no question open. Merge it on GitHub: Polvo never merges.",
    details: [
      { label: "Fixed", value: "4 findings, 1 decision" },
      // Polvo's own checks passed, GitHub CI passed, and the token was refused the check runs.
      {
        label: "Checks",
        value:
          "pnpm lint passed, pnpm typecheck passed, pnpm test passed. GitHub CI passed. Could not read the check runs: the GitHub token has no access to them. Fine-grained tokens cannot be given access to check runs; a classic token needs the repo scope. Checks from apps other than GitHub Actions are not seen.",
      },
      repo(48),
      { label: "Pull request", value: pr(48) },
    ],
    problem: null,
    url: pr(48),
  },
  {
    n: 4,
    kind: "fix",
    pr: 45,
    minutesAgo: 200,
    title: "Fix to merge: Sort the settings list",
    asks: "Polvo opened a pull request with fixes into this one. Merge it on GitHub to take them.",
    details: [
      { label: "Fix pull request", value: pr(46) },
      { label: "Checks", value: "pnpm test passed" },
      repo(45),
      { label: "Pull request", value: pr(45) },
    ],
    problem: null,
    url: pr(46),
  },
  {
    n: 5,
    kind: "fix_failed",
    pr: 43,
    minutesAgo: 260,
    title: "Fix did not pass its checks: Move sessions to Postgres",
    asks: "Polvo opened its fix as a draft that names the failing check. Look at it on GitHub, or at the run.",
    details: [
      {
        label: "Why",
        value: "Opened a draft fix PR #44. `pnpm test` passed before this fix and failed with it, after 4 tries.",
      },
      { label: "Checks", value: "pnpm lint passed, pnpm test failed" },
      { label: "Fix pull request", value: pr(44) },
      repo(43),
      { label: "Pull request", value: pr(43) },
    ],
    problem: "Its checks failed.",
    url: pr(44),
  },
  {
    n: 6,
    kind: "rounds",
    pr: 41,
    minutesAgo: 400,
    title: "Fix rounds used: Split the settings screen",
    asks: "Polvo stopped fixing this pull request with findings left. Its comment on GitHub lists them.",
    details: [
      { label: "Why", value: "This pull request used its 3 fix rounds with 2 findings left." },
      repo(41),
      { label: "Pull request", value: pr(41) },
    ],
    problem: null,
    url: pr(41),
  },
  {
    // A review that stopped on a finding only a person can decide (#542).
    n: 10,
    kind: "needs_person",
    pr: 33,
    minutesAgo: 450,
    title: "Needs your decision: Cache the playlist per device",
    asks: "The review found something only a person can decide, and nothing is asking you about it yet. Open the pull request and decide it. Then try again here so Polvo reviews and fixes from your decision, or dismiss this if it is dealt with.",
    details: [
      { label: "Finding", value: "Cache entries outlive the signed-in account" },
      { label: "Review", value: "1 finding needs a person." },
      repo(33),
      { label: "Pull request", value: pr(33) },
    ],
    problem: null,
    url: pr(33),
  },
  {
    n: 7,
    kind: "loop",
    pr: 39,
    minutesAgo: 500,
    title: "Stopped: Rework the audio pipeline",
    asks: 'Polvo did not review it: the change is over the automation\'s size limit. To change the limit, open the automation in Automations, pick its "Review it" step, and under Advanced set Skip large pull requests. Then review it again here. Or split the pull request.',
    details: stopDetails(39, LARGE),
    problem: null,
    url: pr(39),
    stop: { reason: "too_large", message: LARGE },
  },
  {
    n: 8,
    kind: "loop",
    pr: 37,
    minutesAgo: 600,
    title: "Stopped: Tune the playlist cache",
    asks: 'Polvo used its reviews on this pull request and stops reviewing it. New commits are not reviewed. For more, raise Reviews per pull request under Advanced in the automation\'s "Review it" step, then review it again here.',
    details: stopDetails(37, CAP),
    problem: null,
    url: pr(37),
    stop: { reason: "pr_cap", message: CAP },
  },
  {
    // An automation run that failed: its agent was removed from the space.
    n: 9,
    kind: "loop",
    pr: 35,
    minutesAgo: 700,
    title: "Stopped: Load the lyrics view",
    asks: "The loop stopped and waits on you. Last stop says why; the run has the rest.",
    details: stopDetails(35, NO_AGENT),
    problem: null,
    url: pr(35),
    stop: { reason: "harness_error", message: NO_AGENT },
  },
];

/** The space these entries are in. */
export const GITHUB_QUEUE_SPACE = SPACE.mavu;

/** The question's id: the one entry that can be answered here. */
export const GITHUB_QUESTION_ID = g(1);

/**
 * The entries as `GET /api/review` gives them, `now` being the mock's clock. A question answered
 * (`answered`, its ids) is gone, as the real queue lists only questions still asked. An entry run
 * again (`reviewing`, its ids) is in the loop: under way, nothing to decide. One dismissed
 * (`dismissed`, its ids) is gone, unless it is under way, as the real queue always shows a live run.
 */
export function githubQueueEntries(
  now: Date,
  answered: ReadonlySet<string> = new Set(),
  reviewing: ReadonlySet<string> = new Set(),
  dismissed: ReadonlySet<string> = new Set(),
): QueueEntryDto[] {
  const [owner = "", name = ""] = REPO.split("/");
  return ROWS.filter(({ n }) => !answered.has(g(n)) && (reviewing.has(g(n)) || !dismissed.has(g(n)))).map((row) => {
    const { n, minutesAgo, kind, pr: number, stop: _stop, ...r } = row;
    const again = retriable(row) && reviewing.has(g(n));
    const retry = retriable(row) && !again;
    const prTitle = r.title.slice(r.title.indexOf(": ") + 2);
    return {
      id: `github:${g(n)}`,
      kind: "github",
      sourceId: g(n),
      ...r,
      ...(again
        ? {
            title: `In the loop: ${prTitle}`,
            asks: "Polvo is still working on this pull request. Nothing to do yet.",
            details:
              kind === "loop"
                ? r.details.map((d) => (d.label === "Waiting on" ? { ...d, value: "A review" } : d))
                : [{ label: "Waiting on", value: "A review" }, repo(number), { label: "Pull request", value: pr(number) }],
            problem: null,
            url: pr(number),
          }
        : {}),
      from: { kind: "automation", threadId: null, agentId: null, label: AUTOMATION },
      actions: kind === "question" ? ["answer", "open"] : again ? ["open"] : retry ? ["retry", "dismiss", "open"] : ["dismiss", "open"],
      ...(retry ? { retry: { owner, repo: name, number } } : {}),
      link: "/settings/github",
      blocking: false,
      since: new Date(now.getTime() - minutesAgo * 60_000).toISOString(),
      expiresAt: null,
      state: again ? "in_progress" : "waiting",
    };
  });
}

/** Whether `id` is an entry of this queue that can be dismissed: any but the question. */
export const isDismissableGithubEntry = (id: string): boolean =>
  ROWS.some((r) => g(r.n) === id && r.kind !== "question");

/**
 * What "Try again" does to an entry of this queue that can run again, as the real route answers it:
 * the run's ledger row. It starts (`queued`; `starts` then says which entry is under way), but the
 * review cap one, which is skipped again with the ledger's words. Null: no such pull request.
 */
export function githubReviewAgain(
  now: Date,
  pull: { repo: string; number: number },
  uuid: () => string,
): { run: GithubRunDto; starts: string | null } | null {
  const row = ROWS.find((r) => r.pr === pull.number && retriable(r));
  if (pull.repo !== REPO || !row) return null;
  const skipped = row.stop?.reason === "pr_cap" ? row.stop : null;
  const at = now.toISOString();
  return {
    starts: skipped ? null : g(row.n),
    run: {
      id: uuid(),
      repo: REPO,
      prNumber: row.pr,
      prTitle: row.title.slice(row.title.indexOf(": ") + 2),
      prUrl: pr(row.pr),
      headSha: "5e".repeat(20),
      fromFork: false,
      kind: "review",
      state: skipped ? "skipped" : "queued",
      reason: skipped ? skipped.reason : null,
      message: skipped ? skipped.message : null,
      source: "automation",
      harness: "claude",
      findings: { minor: 0, needsHuman: 0 },
      links: { review: null, fixPr: null, sessionId: null, approvalId: null, automationId: null, automationRunId: null },
      reviewRunId: null,
      fixBranch: null,
      costUsd: null,
      createdAt: at,
      startedAt: null,
      finishedAt: skipped ? at : null,
    },
  };
}
