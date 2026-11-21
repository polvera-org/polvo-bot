import { z } from "zod";

import { isoDate } from "./common.js";
import { REVIEW_REASONS } from "./review.js";
import { diffFileSchema } from "./sessions.js";

/**
 * Pull request proposals: a chat's branch, pinned at a commit, that should become a pull request.
 * The agent proposes with a tool or the owner with the chat's button; it shows on the lead chat
 * (the chat itself when it is not a child), and nothing leaves the machine until the owner
 * approves it. A stacked proposal sits on its lead's proposal and publishes after it. The closed
 * sets have the same values as `@polvo/db`'s tenant schema (a db test compares them).
 */

/**
 * `proposed` → `approved` → `publishing` → `open` → `merged` or `closed`. Side exits: `failed` (the
 * push or the open failed; the owner may retry), `rejected` (owner), `withdrawn` (whoever proposed
 * it), `blocked` (stacked, and its lower half will not land).
 */
export const PROPOSAL_STATES = [
  "proposed",
  "approved",
  "publishing",
  "open",
  "merged",
  "closed",
  "failed",
  "rejected",
  "withdrawn",
  "blocked",
] as const;
export type ProposalState = (typeof PROPOSAL_STATES)[number];

/** At most one proposal in these states per chat and folder. */
export const LIVE_PROPOSAL_STATES = [
  "proposed",
  "approved",
  "publishing",
  "open",
  "blocked",
  "failed",
] as const satisfies readonly ProposalState[];

/** Wait on the owner. An `open` proposal with commits not pushed yet (`unpushed`) waits too. */
export const WAITING_PROPOSAL_STATES = [
  "proposed",
  "failed",
  "blocked",
] as const satisfies readonly ProposalState[];

/**
 * The moves the engine makes. A live state may also move to itself: an update in place (new
 * title, new tip). `approved` stays `approved` while a stacked proposal waits for its parent to
 * open; it goes back to `proposed` when the tip moved (the approval was for the old one), and so
 * does a `failed` one whose branch moved before the retry.
 */
export const PROPOSAL_TRANSITIONS: Readonly<Record<ProposalState, readonly ProposalState[]>> = {
  proposed: ["proposed", "approved", "rejected", "withdrawn"],
  approved: ["approved", "publishing", "proposed", "rejected", "blocked"],
  publishing: ["open", "failed"],
  open: ["open", "publishing", "merged", "closed", "blocked"],
  failed: ["failed", "approved", "proposed", "rejected", "withdrawn"],
  blocked: ["blocked", "approved", "proposed", "rejected", "withdrawn"],
  merged: [],
  closed: [],
  rejected: [],
  withdrawn: [],
};

/** True when the engine may move a proposal from `from` to `to`. */
export const canMoveProposal = (from: ProposalState, to: ProposalState): boolean =>
  PROPOSAL_TRANSITIONS[from].includes(to);

/** `folder`: into the folder's base branch. `stack`: into the parent proposal's remote branch. */
export const PROPOSAL_BASE_KINDS = ["folder", "stack"] as const;
export type ProposalBaseKind = (typeof PROPOSAL_BASE_KINDS)[number];

export const PROPOSERS = ["agent", "owner"] as const;
export type Proposer = (typeof PROPOSERS)[number];

/** Title: one line, at most this many characters. GitHub's own cap is higher. */
export const PROPOSAL_TITLE_MAX = 120;
/** Body: at most this many characters. */
export const PROPOSAL_BODY_MAX = 20_000;
/** Live proposals one lead chat may have. */
export const PROPOSAL_LIVE_PER_LEAD = 10;
/** Live proposals one space may have. */
export const PROPOSAL_LIVE_PER_SPACE = 50;

export const proposalSchema = z.object({
  id: z.uuid(),
  /** Where it shows: the lead chat, or the chat itself. */
  leadThreadId: z.uuid(),
  source: z.object({
    threadId: z.uuid(),
    title: z.string(),
    agentId: z.uuid().nullable(),
    agentName: z.string().nullable(),
  }),
  /** Set when the source chat is a child. */
  childId: z.uuid().nullable(),
  /** A stacked proposal: the one it sits on. */
  parentId: z.uuid().nullable(),
  workspaceId: z.uuid(),
  workspaceName: z.string().nullable(),
  /** The local `agent/*` branch. */
  branch: z.string(),
  /** `polvo/*` on the remote. */
  remoteBranch: z.string().nullable(),
  baseKind: z.enum(PROPOSAL_BASE_KINDS),
  baseBranch: z.string(),
  /** The commit the owner approves. */
  tipSha: z.string(),
  baseSha: z.string(),
  title: z.string(),
  body: z.string(),
  /**
   * The version of title, body and draft (a hash). An approval sends it back with `tipSha`: the
   * server answers `changed` when either moved since the owner's card was drawn.
   */
  textVersion: z.string(),
  files: z.number().int().nonnegative(),
  lines: z.number().int().nonnegative(),
  /** Warnings, as the review queue's reasons. */
  reasons: z.array(z.enum(REVIEW_REASONS)),
  draft: z.boolean(),
  state: z.enum(PROPOSAL_STATES),
  proposedBy: z.enum(PROPOSERS),
  /**
   * Who wrote the title and body: `agent` when any of it is an agent's (a writeup, a chat title,
   * text an agent gave). The card labels it "Unverified" whoever proposed it.
   */
  textBy: z.enum(PROPOSERS),
  /** `open` with commits not pushed yet: sending them needs the owner's approval. */
  unpushed: z.boolean(),
  /**
   * `open`, and its branch on GitHub gained commits this chat does not have (a fix landed on it):
   * its next update would be refused until the owner syncs (`POST /api/proposals/:id/sync`).
   */
  remoteAhead: z.boolean(),
  prUrl: z.string().nullable(),
  prNumber: z.number().int().positive().nullable(),
  error: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
  decidedAt: isoDate.nullable(),
});
export type ProposalDto = z.infer<typeof proposalSchema>;

/**
 * GET /api/proposals/:id/diff: what the proposal changes, as pinned (`baseSha..tipSha`), with the
 * files and patches of the chat's "Changes" view. Secrets are masked, private files listed and
 * never shown, and patches past the size caps are left out (`truncated`).
 */
export const proposalDiffSchema = z.object({
  proposalId: z.uuid(),
  /** Where it goes out from and into, as the card says. */
  branch: z.string(),
  base: z.string(),
  baseSha: z.string(),
  tipSha: z.string(),
  files: z.array(diffFileSchema),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  /** Some patches were left out: too many files, or too large. */
  truncated: z.boolean(),
});
export type ProposalDiff = z.infer<typeof proposalDiffSchema>;

/** GET /api/threads/:id/proposals: the lead chat's stack, bottom first. */
export const proposalListSchema = z.object({ items: z.array(proposalSchema) });
export type ProposalList = z.infer<typeof proposalListSchema>;

const proposalTitle = z
  .string()
  .trim()
  .min(1)
  .max(PROPOSAL_TITLE_MAX)
  .refine((v) => !/[\r\n]/.test(v), { message: "The title is one line." });
const proposalBody = z.string().max(PROPOSAL_BODY_MAX);

/**
 * POST /api/threads/:id/proposals: the owner's "Open a pull request". Title and body default to the
 * agent's writeup. `stack`: `auto` stacks an open stacked child on its lead; `none` targets the
 * folder's base branch.
 */
export const proposalCreateInput = z.object({
  workspaceId: z.uuid().optional(),
  title: proposalTitle.optional(),
  body: proposalBody.optional(),
  draft: z.boolean().optional(),
  stack: z.enum(["auto", "none"]).default("auto"),
});
export type ProposalCreateInput = z.input<typeof proposalCreateInput>;

/** PATCH /api/proposals/:id. `refresh`: re-read the branch tip and the numbers. */
export const proposalPatchInput = z
  .object({
    title: proposalTitle.optional(),
    body: proposalBody.optional(),
    draft: z.boolean().optional(),
    refresh: z.literal(true).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: "Nothing to change.",
  });
export type ProposalPatchInput = z.input<typeof proposalPatchInput>;

const sha = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/, "A full commit id.");
const textVersion = z.string().min(1).max(64);

/** What the owner's card showed: the commit and the text version. An approval holds for these. */
export const proposalSeenSchema = z.object({ tipSha: sha, textVersion });
export type ProposalSeen = z.infer<typeof proposalSeenSchema>;

/**
 * POST /api/proposals/:id/decision. Owner only. `retry` is for a `failed` proposal. `approve` and
 * `retry` carry what the card showed (`tipSha`, `textVersion`): when the proposal moved or its
 * text changed since, the answer is `changed` and nothing goes out.
 */
export const PROPOSAL_DECISIONS = ["approve", "reject", "retry"] as const;
export type ProposalDecision = (typeof PROPOSAL_DECISIONS)[number];
export const proposalDecisionInput = z
  .object({
    decision: z.enum(PROPOSAL_DECISIONS),
    note: z.string().trim().max(4000).optional(),
    tipSha: sha.optional(),
    textVersion: textVersion.optional(),
  })
  .refine(
    (v) => v.decision === "reject" || (v.tipSha !== undefined && v.textVersion !== undefined),
    {
      message: "Approving needs the commit and text version the card showed.",
      path: ["tipSha"],
    },
  );
export type ProposalDecisionInput = z.input<typeof proposalDecisionInput>;

/**
 * POST /api/proposals/:id/approve-stack: what each card of the stack showed. A proposal the stack
 * would approve that is not listed, or that moved or changed since, stops it with `changed`.
 */
export const proposalStackInput = z.object({
  items: z
    .array(proposalSeenSchema.extend({ id: z.uuid() }))
    .min(1)
    .max(50),
});
export type ProposalStackInput = z.input<typeof proposalStackInput>;

/**
 * What a decision did. `publishing`: approved and on its way out. `waiting_parent`: approved; it
 * publishes when the proposal under it is open. `changed`: the commit or the text is not what the
 * owner's card showed (or the branch moved since it was proposed, and it went back to
 * `proposed`): nothing went out; look again. `rejected`: the owner said no.
 */
export const PROPOSAL_OUTCOMES = ["publishing", "waiting_parent", "changed", "rejected"] as const;
export type ProposalOutcome = (typeof PROPOSAL_OUTCOMES)[number];
export const proposalDecisionResult = z.object({
  proposal: proposalSchema,
  outcome: z.enum(PROPOSAL_OUTCOMES),
});
export type ProposalDecisionResult = z.infer<typeof proposalDecisionResult>;

/** POST /api/proposals/:id/approve-stack: one decision per proposal, bottom-up, up to the one pressed. */
export const proposalStackResult = z.object({ items: z.array(proposalDecisionResult) });
export type ProposalStackResult = z.infer<typeof proposalStackResult>;
