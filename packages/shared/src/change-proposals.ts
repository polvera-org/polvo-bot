import { z } from "zod";
import { automationGraphSchema, graphIssueSchema } from "./automations.js";
import { isoDate } from "./common.js";

export const CHANGE_PROPOSAL_KINDS = ["skill", "agent_prompt", "automation"] as const;
export const CHANGE_PROPOSAL_STATES = [
  "open",
  "approved",
  "changes_requested",
  "rejected",
  "withdrawn",
] as const;
export const CHANGE_PROPOSAL_TITLE_MAX = 140;
export const CHANGE_PROPOSAL_REASON_MAX = 2000;
export const CHANGE_PROPOSAL_NOTE_MAX = 4000;
export const CHANGE_PROPOSAL_MAX_OPEN = 50;
/** How many proposals one list returns when the caller names no `limit`, and at most. */
export const CHANGE_PROPOSAL_LIST_LIMIT = 50;
export const CHANGE_PROPOSAL_LIST_MAX = 200;

const action = z.enum(["create", "update"]);
export const changeProposalPayloads = {
  skill: z.object({
    action,
    name: z.string(),
    description: z.string(),
    body: z.string(),
    attachToSelf: z.boolean().optional(),
  }),
  agent_prompt: z.object({ instructions: z.string() }),
  automation: z.object({
    action,
    name: z.string(),
    description: z.string(),
    enabled: z.boolean(),
    dailyCapMicrousd: z.number().nullable(),
    graph: automationGraphSchema,
  }),
};

const optionalId = z.string().nullable();
export const changeProposalSummarySchema = z.object({
  id: z.string(),
  kind: z.enum(CHANGE_PROPOSAL_KINDS),
  state: z.enum(CHANGE_PROPOSAL_STATES),
  targetId: optionalId,
  title: z.string().trim().min(1).max(CHANGE_PROPOSAL_TITLE_MAX),
  reason: z.string().trim().min(1).max(CHANGE_PROPOSAL_REASON_MAX),
  baseHash: optionalId,
  proposerAgentId: optionalId,
  proposerRunId: optionalId,
  sourceThreadId: optionalId,
  supersedesId: optionalId,
  appliedVersion: optionalId,
  decisionNote: z.string().nullable(),
  decidedBy: optionalId,
  decidedAt: isoDate.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});

/** `GET /api/change-proposals`: newest first, one state or all, never more than the limit. */
export const changeProposalListQuery = z.object({
  state: z.enum(CHANGE_PROPOSAL_STATES).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(CHANGE_PROPOSAL_LIST_MAX)
    .default(CHANGE_PROPOSAL_LIST_LIMIT),
});
export type ChangeProposalListQuery = z.input<typeof changeProposalListQuery>;

const detail = changeProposalSummarySchema.extend({
  currentHash: z.string().nullable(),
  current: z.json().nullable(),
  beforeSnapshot: z.json().nullable(),
  drifted: z.boolean(),
  targetMissing: z.boolean(),
  /** Some text of the proposal was masked (it looked like a secret): it cannot be approved. */
  redacted: z.boolean(),
  summaryLines: z.array(z.string()),
});
export const changeProposalDetailSchema = z.discriminatedUnion("kind", [
  detail.extend({
    kind: z.literal("skill"),
    payload: changeProposalPayloads.skill,
    usedBy: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
    /** Paths of the skill's support files: a proposal never changes them. */
    supportFiles: z.array(z.string()).optional(),
  }),
  detail.extend({
    kind: z.literal("agent_prompt"),
    payload: changeProposalPayloads.agent_prompt,
    /** The agent whose prompt it is; absent when that agent no longer exists. */
    agentName: z.string().optional(),
  }),
  detail.extend({
    kind: z.literal("automation"),
    payload: changeProposalPayloads.automation,
    graphDiff: z.json().optional(),
    issues: z.array(graphIssueSchema).optional(),
  }),
]);
export const changeProposalDecisionInput = z
  .object({
    decision: z.enum(["approve", "request_changes", "reject"]),
    note: z.string().trim().max(CHANGE_PROPOSAL_NOTE_MAX).optional(),
    reviewedHash: z.string().nullable().optional(),
    force: z.boolean().optional(),
  })
  .refine((v) => v.decision !== "request_changes" || !!v.note, {
    message: "A note is required to request changes.",
  })
  .refine((v) => !v.force || v.reviewedHash !== undefined, {
    message: "A forced approval needs the reviewed target hash.",
  });
export const changeProposalDecisionResult = z.object({ proposal: changeProposalDetailSchema });
export type ChangeProposalDetail = z.infer<typeof changeProposalDetailSchema>;
export type ChangeProposalSummary = z.infer<typeof changeProposalSummarySchema>;
export type ChangeProposalDecision = z.infer<typeof changeProposalDecisionInput>;
