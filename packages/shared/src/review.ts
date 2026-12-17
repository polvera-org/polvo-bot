import { z } from "zod";

import { isoDate } from "./common.js";
import {
  CHILD_KINDS,
  CHILD_STATES,
  MERGE_OUTCOMES,
  REVIEW_KINDS,
  REVIEW_STATES,
  childSchema,
} from "./orchestration.js";

/**
 * The owner's review queue: a child's merge that is past a limit or touches a sensitive path, and
 * an independent child's pull request to tick off. Only the owner's routes decide an item.
 * `GET /api/review` also lists the one queue (`entries`) built from every source.
 */

/** Why an item is in the queue, in the order they were found. */
export const REVIEW_REASONS = [
  "lines",
  "files",
  "ci",
  "publish_guard",
  "package_scripts",
  "sensitive_file",
  "migration",
  "agent_config",
  "lead_choice",
  "owner",
  "pull_request",
] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];

export const reviewItemSchema = z.object({
  id: z.uuid(),
  kind: z.enum(REVIEW_KINDS),
  state: z.enum(REVIEW_STATES),
  reasons: z.array(z.enum(REVIEW_REASONS)),
  files: z.number().int().nonnegative(),
  lines: z.number().int().nonnegative(),
  note: z.string().nullable(),
  child: z.object({
    id: z.uuid(),
    threadId: z.uuid(),
    title: z.string(),
    agentId: z.uuid(),
    agentName: z.string(),
    kind: z.enum(CHILD_KINDS),
    state: z.enum(CHILD_STATES),
    branch: z.string().nullable(),
  }),
  lead: z.object({
    threadId: z.uuid(),
    agentId: z.uuid(),
    agentName: z.string(),
    title: z.string(),
  }),
  workspaceName: z.string().nullable(),
  prUrl: z.string().nullable(),
  createdAt: isoDate,
  decidedAt: isoDate.nullable(),
});
export type ReviewItemDto = z.infer<typeof reviewItemSchema>;

/**
 * One queue for everything that waits on the owner (design 2.9). Each entry has one shape whatever
 * its source. The queue only reads: a decision goes to the route of the entry's kind, with
 * `sourceId` as the id.
 *
 * - `approval`: a pending approval (`POST /api/approvals/:sourceId/decision`, `approve | deny`): a
 *   running chat's tool permission, an automation step waiting on the owner, a page publish, a
 *   pull request card.
 * - `merge`: a child's merge past a limit (`POST /api/review/:sourceId/decision`,
 *   `approve | reject | send_back`).
 * - `pr_tick`: an independent child's open pull request (`POST /api/review/:sourceId/decision`,
 *   `done`). Under way, not counted: it waits for a merge on GitHub, which closes the child by
 *   itself (#499); `done` closes it now.
 * - `github`: what the GitHub plugin's review loop leaves on GitHub (github-autofix design 2.6): a
 *   question waiting in its thread, answers whose fix has not started, a pull request ready to
 *   merge, a fix pull request to merge or that did not pass its checks, fix rounds used. `url` is
 *   the page on GitHub. A question also has `answer` (`POST
 *   /api/plugins/github/questions/:sourceId/answer`, `githubAnswerInput`) and its `question`; the
 *   rest links out (`open`). Every other waiting entry has `dismiss` (`POST
 *   /api/plugins/github/runs/:sourceId/dismiss`, `githubDismissResult`), which takes it off the
 *   queue until a new run on the pull request; a stopped loop, a fix that did not pass its checks,
 *   fix rounds used and a base conflict also have `retry` and name the pull request (`retry`,
 *   `POST /api/plugins/github/repos/:owner/:repo/pulls/:number/run`), so the owner can have the
 *   loop run again. It closes by itself when GitHub changes, and it counts (`waitsOnOwner`).
 */
export const QUEUE_KINDS = [
  "approval",
  "merge",
  "change",
  "pr_tick",
  "github",
] as const;
export type QueueKind = (typeof QUEUE_KINDS)[number];

/** Where an entry comes from: a chat, a routine's chat, a lead's child, an automation's run. */
export const QUEUE_FROM_KINDS = ["chat", "routine", "child", "automation"] as const;
export type QueueFromKind = (typeof QUEUE_FROM_KINDS)[number];

/** What the owner can do. `open` follows `link` and decides nothing. */
export const QUEUE_ACTIONS = [
  "approve",
  "deny",
  "reject",
  "send_back",
  "merge",
  "close",
  "done",
  "retry",
  "answer",
  "dismiss",
  "open",
] as const;
export type QueueAction = (typeof QUEUE_ACTIONS)[number];

/** `waiting`: on the owner. `in_progress`: decided and being carried out (an approved merge). */
export const QUEUE_STATES = ["waiting", "in_progress"] as const;
export type QueueState = (typeof QUEUE_STATES)[number];

export const queueEntrySchema = z.object({
  /** `${kind}:${sourceId}`, stable across reads. */
  id: z.string(),
  kind: z.enum(QUEUE_KINDS),
  /** The approval, review item or child id: what the decision route takes. */
  sourceId: z.uuid(),
  title: z.string(),
  from: z.object({
    kind: z.enum(QUEUE_FROM_KINDS),
    threadId: z.uuid().nullable(),
    agentId: z.uuid().nullable(),
    /** The chat's title, or the automation's name. */
    label: z.string(),
  }),
  /** One sentence: what yes does. */
  asks: z.string(),
  details: z.array(z.object({ label: z.string(), value: z.string() })),
  /** Empty when there is nothing to decide now (`in_progress`). */
  actions: z.array(z.enum(QUEUE_ACTIONS)),
  /** An app path: the chat, the lead's chat, or the automation run. */
  link: z.string(),
  /** A page outside the app the entry opens (a `github` entry's page on GitHub). Absent otherwise. */
  url: z.string().optional(),
  /** A `github` question: its text, its options and the one polvo would pick. Absent otherwise. */
  question: z
    .object({ text: z.string(), options: z.array(z.string()), recommended: z.string().nullable() })
    .optional(),
  /**
   * A `github` entry with the `retry` action: the pull request to review again, as the path of
   * `POST /api/plugins/github/repos/:owner/:repo/pulls/:number/run` takes it, and the automation
   * whose run stopped (`automationId`, its body's), when the ledger knows it. Absent otherwise.
   */
  retry: z
    .object({
      owner: z.string().min(1),
      repo: z.string().min(1),
      number: z.number().int().positive(),
      automationId: z.uuid().optional(),
    })
    .optional(),
  /**
   * A `github` entry whose review today's cap for its repo held back (#451): tried again from
   * `until`, the next midnight in the space's time zone. Absent otherwise.
   */
  dailyCap: z.object({ until: isoDate }).optional(),
  /** A run or an automation step is held until the owner answers. Listed first. */
  blocking: z.boolean(),
  /** Something went wrong with it: its run failed, or its copy could not be read. */
  problem: z.string().nullable(),
  since: isoDate,
  expiresAt: isoDate.nullable(),
  state: z.enum(QUEUE_STATES),
});
export type QueueEntryDto = z.infer<typeof queueEntrySchema>;

/**
 * An entry that waits on the owner: `waiting`, with something to decide (an action other than
 * `open`), or a `github` entry, which the owner settles on GitHub. `count` counts these; the
 * badge, the sidebar's pill and the Review page all use this rule.
 */
export const waitsOnOwner = (e: Pick<QueueEntryDto, "state" | "kind" | "actions">): boolean =>
  e.state === "waiting" && (e.kind === "github" || e.actions.some((a) => a !== "open"));

/**
 * GET /api/review. `entries`: the one queue, blocking first, then by `expiresAt` (soonest first,
 * none last), then oldest first. `count`: entries that wait on the owner (`waitsOnOwner`); the
 * dock's badge and the sidebar's pill both show it. `open`: the same number as
 * `count`, for the web that reads it.
 *
 * Kept until the web reads `entries` only: `items` (review items open or approved, oldest first)
 * and `ready` (stacked children that finished with changes, no item, across every lead, oldest
 * first).
 */
export const reviewListSchema = z.object({
  entries: z.array(queueEntrySchema),
  count: z.number().int().nonnegative(),
  items: z.array(reviewItemSchema),
  ready: z.array(childSchema),
  open: z.number().int().nonnegative(),
});
export type ReviewList = z.infer<typeof reviewListSchema>;

/**
 * POST /api/review/:id/decision. `approve`, `reject` and `send_back` are for `child_merge` items;
 * `done` is for `pull_request` items.
 */
export const reviewDecisionInput = z
  .object({
    decision: z.enum(["approve", "reject", "send_back", "done"]),
    note: z.string().trim().max(4000).optional(),
  })
  .refine((v) => v.decision !== "send_back" || !!v.note, {
    message: "A note is required to send back.",
  });
export type ReviewDecisionInput = z.input<typeof reviewDecisionInput>;

export const reviewDecisionResult = z.object({
  item: reviewItemSchema,
  /** For `approve` only. Null for the other decisions. */
  outcome: z.enum(MERGE_OUTCOMES).nullable(),
});
export type ReviewDecisionResult = z.infer<typeof reviewDecisionResult>;

/**
 * POST /api/plugins/github/questions/:id/answer (github-loop design §5): the owner answers a bot's
 * question on the Review page. `choice` is one of the question's options, `note` free text; at least
 * one. Both reach GitHub as inert text and the Fixer as untrusted data.
 */
export const GITHUB_ANSWER_NOTE_MAX = 2000;
export const githubAnswerInput = z
  .object({
    choice: z.string().trim().min(1).max(200).optional(),
    note: z.string().trim().max(GITHUB_ANSWER_NOTE_MAX).optional(),
  })
  .refine((v) => !!v.choice || !!v.note, { message: "Pick an option or write a note." });
export type GithubAnswerInput = z.input<typeof githubAnswerInput>;

/**
 * The answer is recorded. `posted`: the bot's reply is in the thread on GitHub and the thread
 * resolved; false: it was not (`message` says so) and `POST .../questions/:id/answer/post` tries
 * again. The fix starts from the answer either way.
 */
export const githubAnswerResult = z.object({ posted: z.boolean(), message: z.string().nullable() });
export type GithubAnswerResult = z.infer<typeof githubAnswerResult>;

/**
 * POST /api/plugins/github/runs/:id/dismiss (#153): the owner takes a `github` entry off the queue.
 * The run keeps its history; a new run on the pull request shows again. Dismissing twice is fine.
 */
export const githubDismissResult = z.object({ dismissed: z.boolean() });
export type GithubDismissResult = z.infer<typeof githubDismissResult>;

/**
 * The Review page's decision log (#754), kept in the space's database for good: the streak, the
 * matrix and the average wait read it on every device. Only decisions taken on the Review page
 * are recorded. `source`: `review`, taken on the page (with the entry's id, the button pressed
 * and the entry as the owner saw it); `import`, read once from a browser's local log of before
 * (no entry id, no action, no snapshot).
 */
export const REVIEW_DECISION_ACTIONS = [
  "approve",
  "deny",
  "reject",
  "send_back",
  "request_changes",
  "done",
  "answer",
  "dismiss",
] as const;
export type ReviewDecisionAction = (typeof REVIEW_DECISION_ACTIONS)[number];

/**
 * What the owner can decide on an entry of each kind, as its route takes it: an approval is
 * allowed or not; a child's merge approved, rejected or sent back; a change proposal approved,
 * rejected or sent back with changes requested; a pull request ticked off; a GitHub entry answered
 * or dismissed. A decision recorded with another action is refused.
 */
export const REVIEW_DECISION_ACTIONS_BY_KIND: Readonly<
  Record<QueueKind, readonly ReviewDecisionAction[]>
> = {
  approval: ["approve", "deny"],
  merge: ["approve", "reject", "send_back"],
  change: ["approve", "reject", "request_changes"],
  pr_tick: ["done"],
  github: ["answer", "dismiss"],
};

export const REVIEW_DECISION_SOURCES = ["review", "import"] as const;
export type ReviewDecisionSource = (typeof REVIEW_DECISION_SOURCES)[number];

/** What `GET /api/review/decisions` reads without `since`: the matrix's 16 weeks and a margin. */
export const REVIEW_DECISIONS_WINDOW_MS = 17 * 7 * 24 * 60 * 60 * 1000;
/** Decisions in one `POST /api/review/decisions`: a browser's whole old log fits in one. */
export const REVIEW_DECISIONS_MAX_BATCH = 5000;
/** The most rows one read returns: the newest of the window. */
export const REVIEW_DECISIONS_MAX_READ = 10_000;
/** The longest note kept with a decision (send back allows 4,000, a GitHub answer 2,000). */
export const REVIEW_DECISION_NOTE_MAX = 20_000;
/** The longest option kept with an answer: the same as `githubAnswerInput`'s `choice`. */
export const REVIEW_DECISION_CHOICE_MAX = 200;

/** 2020-01-01: no decision is older. */
const EARLIEST_DECISION_MS = 1_577_836_800_000;
/** A client's clock may run ahead of the server's by this much. */
const CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

/** Epoch milliseconds of a decision: not before 2020, not a day ahead of the server. */
const decidedAtMs = z
  .number()
  .int()
  .min(EARLIEST_DECISION_MS)
  .refine((v) => v <= Date.now() + CLOCK_SKEW_MS, { message: "The decision is in the future." });
const waitedMs = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** One decision as `GET /api/review/decisions` lists it. Snapshot, note and choice stay on the server. */
export const reviewDecisionRecordSchema = z.object({
  id: z.uuid(),
  decidedAt: isoDate,
  kind: z.enum(QUEUE_KINDS),
  entryId: z.string().nullable(),
  action: z.enum(REVIEW_DECISION_ACTIONS).nullable(),
  waitedMs,
  source: z.enum(REVIEW_DECISION_SOURCES),
});
export type ReviewDecisionRecord = z.infer<typeof reviewDecisionRecordSchema>;

/** `?since=`: epoch milliseconds. Absent: the last `REVIEW_DECISIONS_WINDOW_MS`. */
export const reviewDecisionsQuery = z.object({
  since: z.coerce.number().int().nonnegative().optional(),
});

/** GET /api/review/decisions: the window's decisions, oldest first (the newest `REVIEW_DECISIONS_MAX_READ`). */
export const reviewDecisionsList = z.object({ decisions: z.array(reviewDecisionRecordSchema) });
export type ReviewDecisionsList = z.infer<typeof reviewDecisionsList>;

/**
 * One decision to keep. `review`: `id` is the client's (a retry lands once); the entry's kind and
 * id come from `entry`, its id `${kind}:${sourceId}` and the action one its kind takes
 * (`REVIEW_DECISION_ACTIONS_BY_KIND`); `note` is the owner's free text, if the action carried
 * one; `choice` the option picked in a GitHub answer (an option's text is its value), on `answer`
 * only. `import`: one item of a browser's old local log, never with a note or a choice.
 */
export const reviewDecisionRecordInput = z.discriminatedUnion("source", [
  z.object({
    source: z.literal("review"),
    id: z.uuid(),
    decidedAt: decidedAtMs,
    action: z.enum(REVIEW_DECISION_ACTIONS),
    waitedMs,
    entry: queueEntrySchema,
    note: z.string().max(REVIEW_DECISION_NOTE_MAX).nullable().optional(),
    choice: z.string().max(REVIEW_DECISION_CHOICE_MAX).nullable().optional(),
  })
    .refine((d) => d.choice == null || d.action === "answer", {
      message: "Only an answer has a choice.",
      path: ["choice"],
    })
    .refine((d) => d.entry.id === `${d.entry.kind}:${d.entry.sourceId}`, {
      message: "The entry's id is not its kind and source id.",
      path: ["entry", "id"],
    })
    .refine((d) => REVIEW_DECISION_ACTIONS_BY_KIND[d.entry.kind].includes(d.action), {
      message: "The action is not one the entry's kind takes.",
      path: ["action"],
    }),
  z.object({
    source: z.literal("import"),
    decidedAt: decidedAtMs,
    kind: z.enum(QUEUE_KINDS),
    waitedMs,
    note: z.null().optional(),
    choice: z.null().optional(),
  }),
]);
export type ReviewDecisionRecordInput = z.input<typeof reviewDecisionRecordInput>;

/** POST /api/review/decisions: one decision, or a batch (the import). All or none. */
export const reviewDecisionsInput = z.object({
  decisions: z.array(reviewDecisionRecordInput).min(1).max(REVIEW_DECISIONS_MAX_BATCH),
});
export type ReviewDecisionsInput = z.input<typeof reviewDecisionsInput>;

/** `created`: rows written now; `kept`: already there (a retry, or a log imported before). */
export const reviewDecisionsResult = z.object({
  created: z.number().int().nonnegative(),
  kept: z.number().int().nonnegative(),
});
export type ReviewDecisionsResult = z.infer<typeof reviewDecisionsResult>;
