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
 * - `pr_tick`: an independent child's open pull request to tick off (`POST
 *   /api/review/:sourceId/decision`, `done`).
 * - `ready_child`: a stacked child that ended with changes, also one that failed, and any ended
 *   child whose copy could not be read (`POST /api/children/:sourceId/merge`, `POST
 *   /api/children/:sourceId/stop` with `discard: true` to close).
 * - `child_pr`: an independent child that ended with changes and has a remote (`POST
 *   /api/children/:sourceId/merge` asks for its pull request; `stop` closes).
 * - `proposal`: a pull request proposal (added with the proposals).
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
  "ready_child",
  "child_pr",
  "proposal",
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
  /** The approval, review item, child or proposal id: what the decision route takes. */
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
