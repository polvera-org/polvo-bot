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
 * GET /api/review. `items`: state open or approved, oldest first. `ready`: stacked children that
 * finished with changes and wait for the owner's merge or close (no item: nothing was past a
 * limit), across every lead, oldest first. `open`: the badge count, open items plus `ready`.
 */
export const reviewListSchema = z.object({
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
