import type { GithubRunDto, QueueEntryDto } from "@polvo/shared";

import { fid } from "../ids";
import { K, SPACE } from "./ids";

/**
 * What the GitHub plugin's review loop leaves for the owner on GitHub (github-autofix design 2.6),
 * as the review queue lists it in the Muse space: one entry per row of the design's table, in the
 * engine's words (`packages/engine/src/queue/github.ts`). Each opens its page on GitHub; the
 * question can also be answered here (`answer`, `POST /plugins/github/questions/:id/answer`), and
 * the two whose review was skipped for a limit can be reviewed again (`retry`, `POST
 * /plugins/github/repos/:owner/:repo/pulls/:number/run`): the size one then starts, the review cap
 * one is skipped again and says so.
 * Made-up repository and addresses. In their own space, so the other spaces' queues (and the tests
 * that empty them) are as they were.
 */
const g = (n: number) => fid(K.misc, 7_400_000 + n);
const REPO = "muse-studio/player";
const AUTOMATION = "Review and fix issues · muse-studio/player";
const pr = (n: number) => `https://github.com/${REPO}/pull/${n}`;
const repo = (n: number) => ({ label: "Repository", value: `${REPO}#${n}` });

type Row = Pick<QueueEntryDto, "title" | "asks" | "details" | "problem" | "url" | "question"> & {
  n: number;
  minutesAgo: number;
  /** A stopped loop that can be reviewed again: its pull request, and the stop's reason. */
  stop?: { pr: number; reason: "too_large" | "pr_cap"; message: string };
};

const LARGE = "3,342 changed lines, over the 3,000 limit. Raise the limit in the automation's settings or split the pull request.";
const CAP = "This pull request had its 10 reviews.";
const stopDetails = (n: number, reason: string, message: string) => [
  { label: "Waiting on", value: "You: the loop stopped" },
  { label: "Round", value: "0" },
  { label: "CI", value: "green" },
  { label: "Last stop", value: `${reason}: ${message}` },
  repo(n),
  { label: "Pull request", value: pr(n) },
];

const ROWS: Row[] = [
  {
    n: 1,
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
    minutesAgo: 70,
    title: "Answered, not started: Rename the review queue's kinds",
    asks: "Your answers wait for a fix that could not start yet. Polvo starts it again by itself once that passes.",
    details: [
      { label: "Answers", value: "2" },
      { label: "Why", value: "Today's 10 fix runs for this repo are used. More tomorrow." },
      repo(50),
      { label: "Pull request", value: pr(50) },
    ],
    problem: "Answered, not started: Today's 10 fix runs for this repo are used. More tomorrow.",
    url: pr(50),
  },
  {
    n: 3,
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
    n: 7,
    minutesAgo: 500,
    title: "Stopped: Rework the audio pipeline",
    asks: 'Polvo did not review it: the change is over the automation\'s size limit. To change the limit, open the automation in Automations, pick its "Review it" step, and under Advanced set Skip large pull requests. Then review it again here. Or split the pull request.',
    details: stopDetails(39, "too_large", LARGE),
    problem: null,
    url: pr(39),
    stop: { pr: 39, reason: "too_large", message: LARGE },
  },
  {
    n: 8,
    minutesAgo: 600,
    title: "Stopped: Tune the playlist cache",
    asks: 'Polvo used its reviews on this pull request and stops reviewing it. New commits are not reviewed. For more, raise Reviews per pull request under Advanced in the automation\'s "Review it" step, then review it again here.',
    details: stopDetails(37, "pr_cap", CAP),
    problem: null,
    url: pr(37),
    stop: { pr: 37, reason: "pr_cap", message: CAP },
  },
];

/** The space these entries are in. */
export const GITHUB_QUEUE_SPACE = SPACE.muse;

/** The question's id: the one entry that can be answered here. */
export const GITHUB_QUESTION_ID = g(1);

/**
 * The entries as `GET /api/review` gives them, `now` being the mock's clock. A question answered
 * (`answered`, its ids) is gone, as the real queue lists only questions still asked. A stopped
 * pull request whose review started again (`reviewing`, its ids) is in the loop: under way,
 * nothing to decide.
 */
export function githubQueueEntries(
  now: Date,
  answered: ReadonlySet<string> = new Set(),
  reviewing: ReadonlySet<string> = new Set(),
): QueueEntryDto[] {
  return ROWS.filter(({ n }) => !answered.has(g(n))).map(({ n, minutesAgo, stop, ...r }) => {
    const again = stop !== undefined && reviewing.has(g(n));
    const [owner = "", name = ""] = REPO.split("/");
    return {
      id: `github:${g(n)}`,
      kind: "github",
      sourceId: g(n),
      ...r,
      ...(again
        ? {
            title: r.title.replace(/^Stopped: /, "In the loop: "),
            asks: "Polvo is still working on this pull request. Nothing to do yet.",
            details: r.details.map((d) => (d.label === "Waiting on" ? { ...d, value: "A review" } : d)),
          }
        : {}),
      from: { kind: "automation", threadId: null, agentId: null, label: AUTOMATION },
      actions: r.question ? ["answer", "open"] : stop && !again ? ["retry", "open"] : ["open"],
      ...(stop && !again ? { retry: { owner, repo: name, number: stop.pr } } : {}),
      link: "/settings/github",
      blocking: false,
      since: new Date(now.getTime() - minutesAgo * 60_000).toISOString(),
      expiresAt: null,
      state: again ? "in_progress" : "waiting",
    };
  });
}

/**
 * What "Review again" does to a stopped pull request of this queue, as the real route answers it:
 * the run's ledger row. The size one starts (`queued`; `starts` then says which entry is under
 * way); the review cap one is skipped again, with the ledger's words. Null: no such pull request.
 */
export function githubReviewAgain(
  now: Date,
  pull: { repo: string; number: number },
  uuid: () => string,
): { run: GithubRunDto; starts: string | null } | null {
  const row = ROWS.find((r) => r.stop?.pr === pull.number);
  if (pull.repo !== REPO || !row?.stop) return null;
  const starts = row.stop.reason === "too_large";
  const at = now.toISOString();
  return {
    starts: starts ? g(row.n) : null,
    run: {
      id: uuid(),
      repo: REPO,
      prNumber: row.stop.pr,
      prTitle: row.title.replace(/^Stopped: /, ""),
      prUrl: pr(row.stop.pr),
      headSha: "5e".repeat(20),
      fromFork: false,
      kind: "review",
      state: starts ? "queued" : "skipped",
      reason: starts ? null : row.stop.reason,
      message: starts ? null : row.stop.message,
      source: "automation",
      harness: "claude",
      findings: { minor: 0, needsHuman: 0 },
      links: { review: null, fixPr: null, sessionId: null, approvalId: null, automationId: null, automationRunId: null },
      reviewRunId: null,
      fixBranch: null,
      costUsd: null,
      createdAt: at,
      startedAt: null,
      finishedAt: starts ? null : at,
    },
  };
}
