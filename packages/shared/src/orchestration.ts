import { z } from "zod";

import { isoDate } from "./common.js";

/**
 * Orchestration: a lead chat starts child chats (`spawn`), each on its own copy, and merges their
 * work back. The closed sets have the same values as `@polvo/db`'s tenant schema (a db test
 * compares them; `shared` does not import `db`).
 */

/** How a chat began: the owner opened it, a channel conversation made it, or a lead's `spawn`. */
export const THREAD_ORIGINS = ["owner", "channel", "child"] as const;
export type ThreadOrigin = (typeof THREAD_ORIGINS)[number];

/**
 * `stacked`: cut from the lead's branch, merged into it. `independent`: from the base branch, ends in a
 * pull request. `scratch`: no copy, no branch, no merge; it works in a scratch folder and its report
 * is the result.
 */
export const CHILD_KINDS = ["stacked", "independent", "scratch"] as const;
export type ChildKind = (typeof CHILD_KINDS)[number];

export const CHILD_STATES = [
  "queued",
  "running",
  "waiting",
  "reported",
  "conflicts",
  "in_review",
  "pr_open",
  "merged",
  "rejected",
  "stopped",
  "failed",
  // A scratch child whose run ended with an answer. Not busy: it frees its place under the limit.
  "done",
] as const;
export type ChildState = (typeof CHILD_STATES)[number];

export const CHECK_RESULTS = ["passed", "failed", "not_run"] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];

export const REVIEW_KINDS = ["child_merge", "pull_request"] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];

export const REVIEW_STATES = ["open", "approved", "rejected", "sent_back", "done"] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];

export const childSchema = z.object({
  id: z.uuid(),
  leadThreadId: z.uuid(),
  threadId: z.uuid(),
  agentId: z.uuid(),
  agentName: z.string(),
  title: z.string(),
  kind: z.enum(CHILD_KINDS),
  state: z.enum(CHILD_STATES),
  /** The copy is gone and the chat is archived. */
  closed: z.boolean(),
  /** `agent/<slug>`. */
  branch: z.string().nullable(),
  workspaceId: z.uuid().nullable(),
  workspaceName: z.string().nullable(),
  files: z.number().int().nonnegative(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  /**
   * Commits the child's branch has beyond where it started. `files` counts only what is not
   * committed yet, so a child changed nothing when both are 0: there is nothing to merge.
   */
  commits: z.number().int().nonnegative(),
  /** The child's folder has a remote the app may push to, so a pull request can be opened. */
  canOpenPr: z.boolean(),
  /** Commits on the lead's branch (stacked) or the base branch (independent) that the child lacks. */
  behind: z.number().int().nonnegative(),
  checks: z.enum(CHECK_RESULTS),
  /** True when `checks` was recorded for an older commit than the child's tip. */
  checksStale: z.boolean(),
  costMicrousd: z.number().int().nonnegative(),
  /** How many queued runs start before this child's run. Null when it is not queued. */
  queueAhead: z.number().int().nonnegative().nullable(),
  prUrl: z.string().nullable(),
  mergedSha: z.string().nullable(),
  /** The live review item of this child, if any. */
  reviewItemId: z.uuid().nullable(),
  reportedAt: isoDate.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type ChildDto = z.infer<typeof childSchema>;

/** GET /api/threads/:id/children */
export const childListSchema = z.object({ items: z.array(childSchema) });
export type ChildList = z.infer<typeof childListSchema>;

/** POST /api/children/:id/stop */
export const childStopInput = z.object({ discard: z.boolean().default(false) });
export type ChildStopInput = z.input<typeof childStopInput>;

/**
 * What a merge did. `queued`: approved, and it happens when the lead's run ends. `in_review`: the
 * owner pressed merge on a child that is over a limit; an open review item now shows the reasons.
 * `waiting`: an independent child's pull request waits for its approval.
 */
export const MERGE_OUTCOMES = [
  "merged",
  "queued",
  "conflicts",
  "changed",
  "waiting",
  "in_review",
] as const;
export type MergeOutcome = (typeof MERGE_OUTCOMES)[number];
export const childMergeResult = z.object({ child: childSchema, outcome: z.enum(MERGE_OUTCOMES) });
export type ChildMergeResult = z.infer<typeof childMergeResult>;

/** `messages.card` of a host message in the lead's chat. One entry per child it is about. */
export const childNoteCardSchema = z.object({
  kind: z.literal("child_note"),
  entries: z
    .array(
      z.object({
        childId: z.uuid(),
        childThreadId: z.uuid(),
        agentId: z.uuid(),
        title: z.string(),
        /** The child's state when the note was written. The web picks the wording from it. */
        state: z.enum(CHILD_STATES),
        /** The first 600 characters of the report. */
        summary: z.string(),
      }),
    )
    .min(1),
});
export type ChildNoteCard = z.infer<typeof childNoteCardSchema>;

/** GET /api/instance/capacity */
export const capacitySchema = z.object({
  max: z.number().int().positive(),
  running: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
});
export type CapacityDto = z.infer<typeof capacitySchema>;
