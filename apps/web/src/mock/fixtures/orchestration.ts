import type {
  ChildDto,
  ChildNoteCard,
  ChildState,
  ReportFile,
  ReviewItemDto,
} from "@polvo/shared";

import type { CapacityRow, ChildRow, NoteRow, ReviewRow } from "../domains/orchestration";
import { fid } from "../ids";
import type { ApprovalRow, Step } from "../player";
import type { ThreadRow } from "../types";
import { past, sid, type ChatSeed } from "./chat";
import { AGENT, ago, K, SPACE, WORKSPACE } from "./ids";

/**
 * Many chats per agent, and a lead with children (orchestration), all in polvera, the space the
 * demo opens on:
 *
 * - **Zine Editor** has seven chats: its default one and six others (one more is archived), so
 *   the sidebar shows the latest five and "All chats".
 * - **Lesson Writer** is a lead. Its chat "Chapter 4 sprint" has six live children (running,
 *   reported, conflicts, in review over the line limit, queued with two runs ahead, and one whose
 *   work is proposed as a pull request stacked on the chat's own) and one that was merged and
 *   closed. "Book build checks" has a child that touches CI and package scripts (in review), an
 *   independent child whose pull request is open, one whose run failed with changes, one whose copy
 *   could not be read, an independent one that waits for its own pull request, and one whose
 *   stacked pull request is blocked. The pull request proposals are in `fixtures/proposals.ts`.
 * - The review queue holds three items: over the line limit, a sensitive path, a pull request.
 *   With the approvals (Lesson Writer's, and the Friday lesson review's step), the children that
 *   wait and the pull request proposals, the one queue has an entry of every kind.
 */

const H = 60;

const thread = (n: number) => fid(K.thread, 5000 + n);
const child = (n: number) => fid(K.child, n);
const review = (n: number) => fid(K.review, n);

/** Chats that are not an agent's default one. */
export const CHAT = {
  zineCover: thread(1),
  zineQuestions: thread(2),
  zineGlossary: thread(3),
  zinePrint: thread(4),
  zineRetro: thread(5),
  zineWebPost: thread(6),
  zineTagline: thread(7),
  zineIssueThree: thread(8),
  leadSprint: thread(20),
  leadChecks: thread(21),
};

/** The children, by what they show. */
export const CHILD = {
  running: child(1),
  reported: child(2),
  conflicts: child(3),
  overLimit: child(4),
  queued: child(5),
  merged: child(6),
  sensitive: child(7),
  pullRequest: child(8),
  failed: child(9),
  unreadable: child(10),
  ownPr: child(11),
  exercises: child(12),
  images: child(13),
};

/** Each child's own chat. */
export const CHILD_CHAT = {
  running: thread(31),
  reported: thread(32),
  conflicts: thread(33),
  overLimit: thread(34),
  queued: thread(35),
  merged: thread(36),
  sensitive: thread(37),
  pullRequest: thread(38),
  failed: thread(39),
  unreadable: thread(40),
  ownPr: thread(41),
  exercises: thread(42),
  images: thread(43),
};

export const REVIEW = { overLimit: review(1), sensitive: review(2), pullRequest: review(3) };

/** The Friday lesson review (`fixtures/automations.ts`), waiting at its "Wait for my OK" step. */
const FRIDAY_REVIEW = fid(K.automation, 202);

/**
 * Approvals of automation steps that wait on the owner. The mock runs no automation, so the
 * queue seeds these the first time it is read; deciding one is the same route as any approval.
 */
export const QUEUE_APPROVALS: { approval: ApprovalRow; automationId: string }[] = [
  {
    automationId: FRIDAY_REVIEW,
    approval: {
      id: fid(K.misc, 7_200_001),
      spaceId: SPACE.polvera,
      kind: "tool",
      status: "pending",
      action: "Apply Reviewer's notes",
      summary:
        "Lesson Writer applies Reviewer's three notes to the lesson drafts, one commit each.",
      details: [
        { label: "Step", value: "Wait for my OK" },
        {
          label: "Notes",
          value:
            "Lesson 4 says a model 'remembers' the chat; say it re-reads it.\nLesson 5's diagram labels are swapped.\nLesson 6 has no judgment scenario yet.",
        },
      ],
      runId: null,
      sessionId: null,
      threadId: null,
      requestedAt: ago(0, 0, 50),
      expiresAt: ago(-2),
      decidedAt: null,
    },
  },
];

interface ChildSpec {
  key: keyof typeof CHILD;
  lead: string;
  agentId: string;
  agentName: string;
  title: string;
  task: string;
  state: ChildState;
  kind?: ChildDto["kind"];
  closed?: boolean;
  files: number;
  additions: number;
  deletions: number;
  /** Commits past where it started. Default 0. */
  commits?: number;
  /** Its folder has a remote to push to. Default true. */
  canOpenPr?: boolean;
  behind?: number;
  checks?: ChildDto["checks"];
  checksStale?: boolean;
  cost: number;
  queueAhead?: number;
  prUrl?: string;
  mergedSha?: string;
  reviewItemId?: string;
  /** Minutes ago it was started. */
  started: number;
  /** Minutes ago it reported, if it did. */
  reported?: number;
  /** What it answered (its report). */
  reply?: string;
  /**
   * The files its last run changed, as its report lists them: its chat shows the changes card
   * (for a child proposed on its lead: "Proposed as a pull request in <lead>").
   */
  changed?: ReportFile[];
  live?: "working";
}

const slug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 30);

const CHILDREN: ChildSpec[] = [
  {
    key: "running",
    lead: CHAT.leadSprint,
    agentId: AGENT.polResearch,
    agentName: "Researcher",
    title: "Check the sources in chapter 3",
    task: "Check every source cited in chapter 3. Flag dead links and claims the source does not support.",
    state: "running",
    files: 3,
    additions: 48,
    deletions: 12,
    cost: 840_000,
    started: 3 * H,
    live: "working",
  },
  {
    key: "reported",
    lead: CHAT.leadSprint,
    agentId: AGENT.polReview,
    agentName: "Reviewer",
    title: "Proofread chapter 4",
    task: "Proofread chapter 4 for clarity and reading level. Fix typos directly; list anything bigger.",
    state: "reported",
    files: 4,
    additions: 212,
    deletions: 37,
    behind: 1,
    checks: "passed",
    cost: 1_120_000,
    started: 3 * H,
    reported: 35,
    reply:
      "Fixed 14 typos and split six sentences over 25 words. Two bigger points left for you: the analogy on page 3 contradicts chapter 2, and the scenario at the end has no right answer yet.",
  },
  {
    key: "conflicts",
    lead: CHAT.leadSprint,
    agentId: AGENT.polLesson,
    agentName: "Lesson Writer",
    title: "Rewrite the glossary",
    task: "Rewrite the glossary so every entry is one plain sentence and links to where the term first appears.",
    state: "conflicts",
    files: 2,
    additions: 96,
    deletions: 88,
    behind: 3,
    checks: "failed",
    cost: 660_000,
    started: 3 * H,
    reported: 30,
    reply:
      "Rewrote 31 entries. Merging the latest chapter work into my copy left conflicts in glossary.md and chapter-4.md: both changed the entry for 'context window'.",
  },
  {
    key: "overLimit",
    lead: CHAT.leadSprint,
    agentId: AGENT.polLesson,
    agentName: "Lesson Writer",
    title: "Restructure chapter 2",
    task: "Restructure chapter 2 around the four beats: metaphor, diagram, where it breaks, scenario.",
    state: "in_review",
    files: 18,
    additions: 1104,
    deletions: 326,
    checks: "passed",
    checksStale: true,
    cost: 2_310_000,
    reviewItemId: REVIEW.overLimit,
    started: 3 * H,
    reported: 2 * H,
    reply:
      "Chapter 2 now follows the four beats. Moved three sections, rewrote the scenario, and split the long diagram into two.",
  },
  {
    key: "queued",
    lead: CHAT.leadSprint,
    agentId: AGENT.polResearch,
    agentName: "Researcher",
    title: "Summarise reader feedback",
    task: "Summarise what readers said about chapters 1 to 3 in the last month. Group it by chapter.",
    state: "queued",
    files: 0,
    additions: 0,
    deletions: 0,
    cost: 0,
    queueAhead: 2,
    started: 4,
  },
  {
    key: "merged",
    lead: CHAT.leadSprint,
    agentId: AGENT.polLesson,
    agentName: "Lesson Writer",
    title: "Fix image paths in chapter 4",
    task: "Fix the broken image paths in chapter 4 after the folder move.",
    state: "merged",
    closed: true,
    files: 6,
    additions: 14,
    deletions: 14,
    checks: "passed",
    cost: 210_000,
    mergedSha: "4f2c9ab",
    started: 3 * H,
    reported: 2 * H + 20,
    reply: "Fixed 14 image paths in chapter 4. Every picture loads in the preview again.",
  },
  {
    key: "sensitive",
    lead: CHAT.leadChecks,
    agentId: AGENT.polReview,
    agentName: "Reviewer",
    title: "Add a link check to the book build",
    task: "Add a link check to the book's build so a dead link fails it.",
    state: "in_review",
    files: 3,
    additions: 64,
    deletions: 2,
    checks: "passed",
    cost: 480_000,
    reviewItemId: REVIEW.sensitive,
    started: 26 * H,
    reported: 25 * H,
    reply:
      "Added a link check to the build workflow and a `check:links` script. It found two dead links, which I fixed.",
  },
  {
    key: "pullRequest",
    lead: CHAT.leadChecks,
    agentId: AGENT.polResearch,
    agentName: "Researcher",
    title: "Update the citation style guide",
    task: "Update the citation style guide to the format the publisher asked for.",
    state: "pr_open",
    kind: "independent",
    files: 1,
    additions: 41,
    deletions: 19,
    checks: "not_run",
    cost: 350_000,
    prUrl: "https://github.com/example/book/pull/42",
    reviewItemId: REVIEW.pullRequest,
    started: 26 * H,
    reported: 24 * H,
    reply: "The style guide now uses the publisher's format. One example per kind of source.",
  },
  {
    key: "failed",
    lead: CHAT.leadChecks,
    agentId: AGENT.polReview,
    agentName: "Reviewer",
    title: "Speed up the book build",
    task: "Make the book build faster: cache the images and skip unchanged chapters.",
    state: "failed",
    files: 2,
    additions: 37,
    deletions: 9,
    checks: "failed",
    cost: 410_000,
    started: 26 * H,
    reported: 23 * H,
    reply:
      "Cached the images. The run stopped while I was changing the chapter step: the build check timed out.",
  },
  {
    key: "unreadable",
    lead: CHAT.leadChecks,
    agentId: AGENT.polResearch,
    agentName: "Researcher",
    title: "List the broken references",
    task: "List every reference in the book that points to a page that moved.",
    state: "reported",
    files: 0,
    additions: 0,
    deletions: 0,
    cost: 190_000,
    started: 26 * H,
    reported: 22 * H,
    reply: "Found nine moved pages and fixed the references in place.",
  },
  {
    key: "ownPr",
    lead: CHAT.leadChecks,
    agentId: AGENT.polResearch,
    agentName: "Researcher",
    title: "Add the publisher's citation examples",
    task: "Add one citation example per source type to the publisher's style repository.",
    state: "reported",
    kind: "independent",
    files: 2,
    additions: 58,
    deletions: 3,
    commits: 1,
    checks: "passed",
    cost: 300_000,
    started: 26 * H,
    reported: 21 * H,
    reply: "Added eight examples, one per source type, in the publisher's format.",
  },
  {
    key: "exercises",
    lead: CHAT.leadSprint,
    agentId: AGENT.polReview,
    agentName: "Reviewer",
    title: "Tighten the chapter 4 exercises",
    task: "Give every exercise in chapter 4 one right answer and a worked solution. Its own pull request, on top of the chapter's.",
    state: "reported",
    files: 2,
    additions: 64,
    deletions: 12,
    changed: [
      { path: "chapters/04/exercises.md", status: "modified", additions: 52, deletions: 12, hidden: false },
      { path: "chapters/04/solutions.md", status: "added", additions: 12, deletions: 0, hidden: false },
    ],
    commits: 1,
    checks: "passed",
    cost: 520_000,
    started: 3 * H,
    reported: 28,
    reply:
      "Every exercise now has one right answer and a worked solution. The lead proposed it as a pull request on top of the chapter's.",
  },
  {
    key: "images",
    lead: CHAT.leadChecks,
    agentId: AGENT.polReview,
    agentName: "Reviewer",
    title: "Cache the book's images",
    task: "Cache the resized images between builds. Its own pull request, on top of this chat's.",
    state: "reported",
    files: 0,
    additions: 27,
    deletions: 4,
    commits: 1,
    checks: "passed",
    cost: 290_000,
    started: 26 * H,
    reported: 20 * H,
    reply: "The build keeps resized images between runs now. Proposed on top of the build checks.",
  },
];

/** Six other chats of the Zine Editor (and one archived), newest first. */
const ZINE_CHATS: {
  id: string;
  title: string;
  ask: string;
  answer: string;
  minutesAgo: number;
  archived?: boolean;
  /** A chat Slack made and keeps: it cannot be deleted. */
  slack?: boolean;
}[] = [
  {
    id: CHAT.zineCover,
    title: "Cover ideas for issue 3",
    ask: "Three cover ideas for issue 3, one line each.",
    answer: "1. A ruler measuring a sentence. 2. A queue of words at a door. 3. A map with half the roads faded.",
    minutesAgo: 40,
  },
  {
    id: CHAT.zineQuestions,
    title: "Reader questions from the newsletter",
    ask: "Which reader questions should the next issue answer?",
    answer: "Two keep coming back: why it forgets the start of a long chat, and why it is sure when it is wrong.",
    minutesAgo: 5 * H,
    slack: true,
  },
  {
    id: CHAT.zineGlossary,
    title: "Glossary for the zine",
    ask: "Do we need a glossary page?",
    answer: "No. Three terms carry the issue; each gets its plain meaning in the margin where it first appears.",
    minutesAgo: 26 * H,
  },
  {
    id: CHAT.zinePrint,
    title: "Print shop quotes",
    ask: "Compare the two print quotes.",
    answer: "The riso shop is cheaper from 200 copies on and the paper is better. The digital one is faster.",
    minutesAgo: 3 * 24 * H,
  },
  {
    id: CHAT.zineRetro,
    title: "Issue 2 retrospective",
    ask: "What went wrong with issue 2?",
    answer: "Page 4 carried two ideas, and the cover line was clever instead of clear.",
    minutesAgo: 6 * 24 * H,
  },
  {
    id: CHAT.zineIssueThree,
    title: "Issue 3 running order",
    ask: "What order should the pieces in issue 3 run in?",
    answer: "Open with the glossary-free explainer, put the print story in the middle, close on the reader questions.",
    minutesAgo: 8 * 24 * H,
  },
  {
    id: CHAT.zineWebPost,
    title: "Animated web post for page 5",
    ask: "Sketch the animation for page 5.",
    answer: "Words fall into a funnel and come out as numbered pieces. Four seconds, then it holds.",
    minutesAgo: 9 * 24 * H,
  },
  {
    id: CHAT.zineTagline,
    title: "Old tagline brainstorm",
    ask: "Taglines for the zine?",
    answer: "\"How it works, drawn plainly.\" \"No magic, just pieces.\"",
    minutesAgo: 30 * 24 * H,
    archived: true,
  },
];

const chatRow = (
  o: Pick<ThreadRow, "id" | "agentId"> &
    Partial<ThreadRow> & { title: string; createdAt: string; sessionN: number | null },
): ThreadRow => ({
  spaceId: SPACE.polvera,
  kind: "agent",
  automationId: null,
  currentSessionId: o.sessionN === null ? null : sid(o.sessionN),
  segmentIndex: 0,
  visibleFrom: 0,
  readAt: ago(0, 0, 1),
  marks: [],
  isDefault: false,
  origin: "owner",
  parentThreadId: null,
  archived: false,
  ...o,
});

const sayWhat = (n: number, text: string, i = 0): Step[] => {
  const m = `${fid(K.message, n * 1000 + 900 + i)}`;
  return [
    { delay: 1400, body: { type: "text.delta", messageId: m, text } },
    { delay: 0, body: { type: "text.done", messageId: m } },
  ];
};

const end = (
  cost: number,
  files = 0,
  additions = 0,
  deletions = 0,
  summary = "Done.",
  list: ReportFile[] = [],
): Step[] => [
  {
    delay: 200,
    body: {
      type: "usage",
      turns: 3,
      costMicrousd: cost,
      estimated: false,
      contextTokens: 41_000,
      contextLimitTokens: 200_000,
    },
  },
  {
    delay: 0,
    body: {
      type: "report",
      report: {
        state: "succeeded",
        endReason: null,
        summary,
        files: list,
        additions,
        deletions,
        costMicrousd: cost,
        estimated: false,
        turns: 3,
        durationMs: 40_000 + files * 1000,
      },
    },
  },
  { delay: 0, body: { type: "run.status", status: "succeeded" } },
];

/** A `spawn` call and the child it started, as they land in the lead's log. */
const spawnSteps = (c: ChildSpec, i: number): Step[] => {
  const call = fid(K.misc, 7_000_000 + i);
  return [
    {
      delay: 900,
      body: {
        type: "tool.started",
        toolCallId: call,
        name: "spawn",
        origin: "app",
        summary: `Starting ${c.agentName} on "${c.title}"`,
        input: { agent: c.agentName, title: c.title },
      },
    },
    {
      delay: 300,
      body: {
        type: "child.started",
        childId: CHILD[c.key],
        childThreadId: CHILD_CHAT[c.key],
        agentId: c.agentId,
        title: c.title,
        kind: c.kind ?? "stacked",
        branch: `agent/${slug(c.title)}`,
        task: c.task,
      },
    },
    {
      delay: 100,
      body: { type: "tool.finished", toolCallId: call, name: "spawn", ok: true, summary: "Started" },
    },
  ];
};

const spec = (key: keyof typeof CHILD) => CHILDREN.find((c) => c.key === key)!;

/** The lead's `merge_child` calls: one merged at once, one over the limit sent to review. */
const mergeSteps = (): Step[] => {
  const merged = spec("merged");
  const over = spec("overLimit");
  const a = fid(K.misc, 7_100_001);
  const b = fid(K.misc, 7_100_002);
  return [
    {
      delay: 800,
      body: { type: "tool.started", toolCallId: a, name: "merge_child", origin: "app", summary: `Merging "${merged.title}"` },
    },
    {
      delay: 1200,
      body: {
        type: "child.merged",
        childId: CHILD.merged,
        childThreadId: CHILD_CHAT.merged,
        title: merged.title,
        sha: "4f2c9ab",
        files: merged.files,
        additions: merged.additions,
        deletions: merged.deletions,
      },
    },
    { delay: 50, body: { type: "tool.finished", toolCallId: a, name: "merge_child", ok: true, summary: "Merged" } },
    {
      delay: 700,
      body: { type: "tool.started", toolCallId: b, name: "merge_child", origin: "app", summary: `Merging "${over.title}"` },
    },
    {
      delay: 900,
      body: {
        type: "review.requested",
        reviewItemId: REVIEW.overLimit,
        childId: CHILD.overLimit,
        childThreadId: CHILD_CHAT.overLimit,
        title: over.title,
        kind: "child_merge",
        reasons: ["lines"],
        files: over.files,
        lines: over.additions + over.deletions,
      },
    },
    {
      delay: 50,
      body: { type: "tool.finished", toolCallId: b, name: "merge_child", ok: true, summary: "Sent to review" },
    },
  ];
};

export interface OrchestrationSeed {
  threads: ThreadRow[];
  children: ChildRow[];
  reviews: ReviewRow[];
  notes: NoteRow[];
  capacity: CapacityRow[];
}

/** Sessions, messages and runs go into the chat seed; the rows this domain owns come back. */
export function orchestration(out: ChatSeed): OrchestrationSeed {
  const threads: ThreadRow[] = [];

  /* ---- the Zine Editor's other chats ---- */
  ZINE_CHATS.forEach((c, i) => {
    const n = 400 + i;
    past(
      {
        n,
        spaceId: SPACE.polvera,
        agentId: AGENT.polZine,
        agentName: "Zine Editor",
        title: c.title,
        workspaceId: WORKSPACE.polBook,
        workspaceName: "book",
        harness: "claude",
        model: "sonnet",
        pickedBy: "owner",
        segment: 0,
        threadId: c.id,
        prompts: [{ text: c.ask, kind: "default", minutesAgo: c.minutesAgo, reply: c.answer }],
      },
      out,
    );
    threads.push(
      chatRow({
        id: c.id,
        agentId: AGENT.polZine,
        title: c.title,
        createdAt: ago(0, 0, c.minutesAgo + 1),
        sessionN: n,
        archived: c.archived === true,
        ...(c.slack ? { origin: "channel" as const, protectedBy: "slack" } : {}),
      }),
    );
  });

  /* ---- the children's own chats ---- */
  CHILDREN.forEach((c, i) => {
    const n = 420 + i;
    past(
      {
        n,
        spaceId: SPACE.polvera,
        agentId: c.agentId,
        agentName: c.agentName,
        title: c.title,
        workspaceId: WORKSPACE.polBook,
        workspaceName: "book",
        harness: "claude",
        model: "sonnet",
        segment: 0,
        threadId: CHILD_CHAT[c.key],
        author: "agent",
        prompts: [
          c.state === "queued"
            ? { text: c.task, kind: "default", minutesAgo: c.started, queuedAhead: c.queueAhead ?? 0 }
            : c.live
              ? { text: c.task, kind: "default", minutesAgo: c.started, live: c.live }
              : c.changed
                ? {
                    text: c.task,
                    kind: "default",
                    minutesAgo: c.started,
                    steps: [
                      ...sayWhat(n, c.reply ?? "Done."),
                      ...end(c.cost, c.changed.length, c.additions, c.deletions, c.reply ?? "Done.", c.changed),
                    ],
                  }
                : {
                  text: c.task,
                  kind: "default",
                  minutesAgo: c.started,
                  reply: c.reply ?? "Done.",
                },
        ],
      },
      out,
    );
    threads.push(
      chatRow({
        id: CHILD_CHAT[c.key],
        agentId: c.agentId,
        title: c.title,
        createdAt: ago(0, 0, c.started),
        sessionN: n,
        origin: "child",
        parentThreadId: c.lead,
        // A merged child's copy is gone and its chat archived.
        archived: c.closed === true,
      }),
    );
  });

  /* ---- the lead's chats ---- */
  const sprint = CHILDREN.filter((c) => c.lead === CHAT.leadSprint);
  past(
    {
      n: 440,
      spaceId: SPACE.polvera,
      agentId: AGENT.polLesson,
      agentName: "Lesson Writer",
      title: "Chapter 4 sprint",
      workspaceId: WORKSPACE.polBook,
      workspaceName: "book",
      harness: "claude",
      model: "opus",
      pickedBy: "owner",
      // Kept work: the status line's "Changes" opens the Changes sheet, where the chat's pull
      // requests and its work on GitHub are. The line no longer counts proposals (#650).
      changes: "committed",
      segment: 0,
      threadId: CHAT.leadSprint,
      prompts: [
        {
          text: "Chapter 4 has to be ready by Friday. Get the sources checked, proofread it, rewrite the glossary, fix the image paths, restructure chapter 2 around the four beats, summarise reader feedback and tighten the exercises. Split it up.",
          kind: "default",
          minutesAgo: 3 * H + 2,
          steps: [
            ...sayWhat(440, "Seven jobs, all in the book folder. I'll start one child for each and stack them on this chat's branch, so I can merge them here as they finish. The exercises get their own pull request on top of this chat's.", 0),
            ...sprint.flatMap(spawnSteps),
            ...sayWhat(
              440,
              "Seven children are on it. I'll merge each one when it reports and tell you when something needs you.",
              1,
            ),
            ...end(380_000),
          ],
        },
        {
          text: "Merge what's ready.",
          kind: "default",
          minutesAgo: 2 * H - 10,
          steps: [
            ...mergeSteps(),
            ...sayWhat(
              440,
              "Merged the image paths. Chapter 2 changes 1,430 lines, past the 1,000 line limit, so it waits in your review queue.",
              2,
            ),
            ...end(220_000),
          ],
        },
      ],
    },
    out,
  );
  const checks = CHILDREN.filter((c) => c.lead === CHAT.leadChecks);
  past(
    {
      n: 441,
      spaceId: SPACE.polvera,
      agentId: AGENT.polLesson,
      agentName: "Lesson Writer",
      title: "Book build checks",
      workspaceId: WORKSPACE.polBook,
      workspaceName: "book",
      harness: "claude",
      model: "opus",
      pickedBy: "owner",
      // Kept work, like its other lead chat: the Changes sheet is where its pull requests and
      // its work on GitHub are read.
      changes: "committed",
      segment: 0,
      threadId: CHAT.leadChecks,
      prompts: [
        {
          text: "Make the book build catch dead links, and bring the citation guide in line with the publisher.",
          kind: "default",
          minutesAgo: 26 * H + 2,
          steps: [
            ...sayWhat(441, "Six children: the link check, a faster build, the broken references, the image cache, and two for the publisher's repository, which become their own pull requests.", 0),
            ...checks.flatMap((c, i) => spawnSteps(c, 10 + i)),
            ...end(150_000),
          ],
        },
      ],
    },
    out,
  );
  threads.push(
    chatRow({
      id: CHAT.leadSprint,
      agentId: AGENT.polLesson,
      title: "Chapter 4 sprint",
      createdAt: ago(0, 3, 3),
      sessionN: 440,
    }),
    chatRow({
      id: CHAT.leadChecks,
      agentId: AGENT.polLesson,
      title: "Book build checks",
      createdAt: ago(1, 2, 3),
      sessionN: 441,
    }),
  );

  /* ---- children, review items, notes ---- */
  const children: ChildRow[] = CHILDREN.map((c) => ({
    id: CHILD[c.key],
    spaceId: SPACE.polvera,
    leadThreadId: c.lead,
    threadId: CHILD_CHAT[c.key],
    agentId: c.agentId,
    agentName: c.agentName,
    title: c.title,
    kind: c.kind ?? "stacked",
    state: c.state,
    closed: c.closed === true,
    branch: `agent/${slug(c.title)}`,
    workspaceId: WORKSPACE.polBook,
    workspaceName: "book",
    files: c.files,
    additions: c.additions,
    deletions: c.deletions,
    commits: c.commits ?? 0,
    canOpenPr: c.canOpenPr ?? true,
    behind: c.behind ?? 0,
    checks: c.checks ?? "not_run",
    checksStale: c.checksStale === true,
    costMicrousd: c.cost,
    queueAhead: c.queueAhead ?? null,
    prUrl: c.prUrl ?? null,
    mergedSha: c.mergedSha ?? null,
    reviewItemId: c.reviewItemId ?? null,
    reportedAt: c.reported === undefined ? null : ago(0, 0, c.reported),
    createdAt: ago(0, 0, c.started),
    updatedAt: ago(0, 0, c.reported ?? c.started),
  }));

  const reviewOf = (
    id: string,
    key: keyof typeof CHILD,
    o: Pick<ReviewItemDto, "kind" | "reasons"> & { leadTitle: string; minutesAgo: number },
  ): ReviewRow => {
    const c = spec(key);
    return {
      id,
      spaceId: SPACE.polvera,
      kind: o.kind,
      state: "open",
      reasons: o.reasons,
      files: c.files,
      lines: c.additions + c.deletions,
      note: null,
      child: {
        id: CHILD[key],
        threadId: CHILD_CHAT[key],
        title: c.title,
        agentId: c.agentId,
        agentName: c.agentName,
        kind: c.kind ?? "stacked",
        state: c.state,
        branch: `agent/${slug(c.title)}`,
      },
      lead: {
        threadId: c.lead,
        agentId: AGENT.polLesson,
        agentName: "Lesson Writer",
        title: o.leadTitle,
      },
      workspaceName: "book",
      prUrl: c.prUrl ?? null,
      createdAt: ago(0, 0, o.minutesAgo),
      decidedAt: null,
    };
  };
  const reviews: ReviewRow[] = [
    reviewOf(REVIEW.sensitive, "sensitive", {
      kind: "child_merge",
      reasons: ["ci", "package_scripts"],
      leadTitle: "Book build checks",
      minutesAgo: 25 * H - 5,
    }),
    reviewOf(REVIEW.pullRequest, "pullRequest", {
      kind: "pull_request",
      reasons: ["pull_request"],
      leadTitle: "Book build checks",
      minutesAgo: 24 * H - 5,
    }),
    reviewOf(REVIEW.overLimit, "overLimit", {
      kind: "child_merge",
      reasons: ["lines"],
      leadTitle: "Chapter 4 sprint",
      minutesAgo: 2 * H - 11,
    }),
  ];

  const entry = (key: keyof typeof CHILD, state: ChildState = spec(key).state) => {
    const c = spec(key);
    return {
      childId: CHILD[key],
      childThreadId: CHILD_CHAT[key],
      agentId: c.agentId,
      title: c.title,
      state,
      summary: c.reply ?? "",
    };
  };
  const note = (
    n: number,
    threadId: string,
    minutesAgo: number,
    entries: ChildNoteCard["entries"],
  ): NoteRow => ({
    id: fid(K.note, n),
    spaceId: SPACE.polvera,
    threadId,
    at: ago(0, 0, minutesAgo),
    segmentIndex: 0,
    text: entries.map((e) => `${e.title}: ${e.state}. ${e.summary}`).join("\n\n"),
    note: { kind: "child_note", entries },
  });
  const notes: NoteRow[] = [
    note(1, CHAT.leadSprint, spec("merged").reported!, [
      entry("merged", "reported"),
      entry("overLimit", "reported"),
    ]),
    note(2, CHAT.leadSprint, spec("reported").reported!, [entry("reported"), entry("conflicts")]),
    note(3, CHAT.leadChecks, spec("sensitive").reported!, [entry("sensitive", "reported")]),
    note(4, CHAT.leadChecks, spec("pullRequest").reported!, [entry("pullRequest")]),
  ];

  // Slots on this machine: five of six busy, two runs waiting (the queued child, and Zine
  // Editor's run in the polvera office, `fixtures/office.ts`).
  const capacity: CapacityRow[] = [{ id: "capacity", max: 6, running: 5, queued: 2 }];

  return { threads, children, reviews, notes, capacity };
}
