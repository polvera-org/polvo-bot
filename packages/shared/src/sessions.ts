import { z } from "zod";

import { isoDate } from "./common.js";
import { RUN_STATES, type RunEvent, type RunState } from "./run-events.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`). Replaces dex's chats.
 *
 * A session is the engine's unit: one harness conversation with one agent in one workspace. Its
 * harness and model are pinned at the first prompt (by the owner or the router) and never change.
 * It works on its own worktree branch `agent/<slug>`. Each prompt starts a run (see run-events.ts).
 *
 * The product's unit is the thread (threads.ts): a session is one *segment* of a thread. The web
 * app talks to `/threads`; `/sessions` stays for the engine and for delegated work.
 */

export const runStateSchema = z.enum(RUN_STATES as [RunState, ...RunState[]]);

export const SESSION_STATUSES = [
  "idle",
  "running",
  "awaiting_approval",
  "error",
  "archived",
] as const;
export const sessionStatus = z.enum(SESSION_STATUSES);
export type SessionStatus = z.infer<typeof sessionStatus>;

/** What happened to the worktree changes. */
export const SESSION_CHANGES = [
  "none",
  "uncommitted",
  "committed",
  "discarded",
  "pr_open",
] as const;
export const sessionChanges = z.enum(SESSION_CHANGES);
export type SessionChanges = z.infer<typeof sessionChanges>;

export const sessionSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  agentId: z.uuid(),
  /** Null = per-space scratch directory, no git actions. */
  workspaceId: z.uuid().nullable(),
  /** Harness plugin id (`claude`, `cursor`). Pinned. */
  harness: z.string(),
  /** Model id within the harness. Pinned. */
  model: z.string(),
  /** Who picked harness + model. */
  pickedBy: z.enum(["owner", "router", "agent"]),
  /** `agent/<slug>`; null without a workspace. */
  branch: z.string().nullable(),
  status: sessionStatus,
  changes: sessionChanges,
  /** Set once a PR was opened. */
  prUrl: z.string().nullable(),
  /** Parent session when this one was started by a delegation. */
  parentSessionId: z.uuid().nullable(),
  /** The thread this session is a segment of. Null for delegated work (see `parentSessionId`). */
  threadId: z.uuid().nullable(),
  /** Position in the thread: 0 for the first segment, +1 on every `/new` or `/clear`. */
  segmentIndex: z.number().int().nonnegative(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type SessionDto = z.infer<typeof sessionSchema>;

export const sessionCreateInput = z.object({
  agentId: z.uuid(),
  /** Omitted → the agent's default workspace. Null → scratch. */
  workspaceId: z.uuid().nullable().optional(),
  /** Omitted → the router picks from the first prompt. */
  harness: z.string().min(1).max(64).optional(),
  model: z.string().min(1).max(200).optional(),
  title: z.string().trim().max(200).optional(),
});
export type SessionCreateInput = z.input<typeof sessionCreateInput>;

export const sessionPatchInput = z.object({
  title: z.string().trim().max(200).optional(),
  archived: z.boolean().optional(),
});
export type SessionPatchInput = z.input<typeof sessionPatchInput>;

/** A message the owner sent. Assistant output lives in the run event stream. */
export const messageSchema = z.object({
  id: z.uuid(),
  sessionId: z.uuid(),
  /** The run this prompt started. */
  runId: z.uuid().nullable(),
  text: z.string(),
  createdAt: isoDate,
});
export type MessageDto = z.infer<typeof messageSchema>;

export const messageCreateInput = z.object({
  text: z.string().trim().min(1).max(20_000),
  /** Client timezone, so the agent reads "today" in local time. */
  timezone: z.string().max(64).optional(),
});
export type MessageCreateInput = z.input<typeof messageCreateInput>;

export const runSchema = z.object({
  id: z.uuid(),
  sessionId: z.uuid(),
  agentId: z.uuid(),
  status: runStateSchema,
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  /** Last event seq; the transcript is complete up to here. */
  lastSeq: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative().nullable(),
  startedAt: isoDate.nullable(),
  finishedAt: isoDate.nullable(),
  createdAt: isoDate,
});
export type RunDto = z.infer<typeof runSchema>;

export const messageCreateResult = z.object({ message: messageSchema, run: runSchema });
export type MessageCreateResult = z.infer<typeof messageCreateResult>;

/**
 * `GET /sessions/:id`: everything to draw the transcript. `events` holds every event of the
 * session's finished runs (replayed through the same reducer as the live view); the active run,
 * if any, is streamed from `/runs/:id/events`.
 */
export interface SessionDetail {
  session: SessionDto;
  messages: MessageDto[];
  runs: RunDto[];
  events: RunEvent[];
  activeRun: RunDto | null;
}

export const approvalDecisionInput = z.object({ decision: z.enum(["approve", "deny"]) });
export type ApprovalDecisionInput = z.infer<typeof approvalDecisionInput>;

/* ---- session actions: diff, commit, discard, open PR ---- */

export const diffFileSchema = z.object({
  path: z.string(),
  status: z.enum(["added", "modified", "deleted", "renamed"]),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  /** Unified diff for this file. */
  patch: z.string(),
});
export type DiffFile = z.infer<typeof diffFileSchema>;

export const sessionDiffSchema = z.object({
  sessionId: z.uuid(),
  branch: z.string(),
  base: z.string(),
  files: z.array(diffFileSchema),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});
export type SessionDiff = z.infer<typeof sessionDiffSchema>;

export const commitInput = z.object({ message: z.string().trim().min(1).max(2000) });
export type CommitInput = z.infer<typeof commitInput>;

export const commitResult = z.object({
  session: sessionSchema,
  commit: z.object({ sha: z.string(), message: z.string() }),
});
export type CommitResult = z.infer<typeof commitResult>;

export const pullRequestInput = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().max(20_000).optional(),
});
export type PullRequestInput = z.infer<typeof pullRequestInput>;

export const pullRequestResult = z.object({
  session: sessionSchema,
  pr: z.object({ url: z.string(), number: z.number().int().positive() }),
});
export type PullRequestResult = z.infer<typeof pullRequestResult>;
