import { z } from "zod";

import type { AutomationRunDto } from "./automations.js";
import { isoDate } from "./common.js";
import type { RunEvent } from "./run-events.js";
import type { MessageDto, RunDto, SessionDto } from "./sessions.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`). The product's unit of conversation.
 *
 * A thread is the one conversation the owner has with an agent in a space, or the place a routine
 * posts its runs. It never ends. Underneath it is an ordered list of *segments*; each segment is
 * one engine session (one harness conversation, one checkout, one pinned harness and model). The
 * owner sees a single scroll; segment boundaries are quiet dividers.
 *
 * `/new` ends the current segment and keeps the earlier messages above a divider. `/clear` also
 * hides them. When the harness compacts its context, the segment stays and a divider is recorded.
 */

export const THREAD_KINDS = ["agent", "routine"] as const;
export const threadKind = z.enum(THREAD_KINDS);
export type ThreadKind = z.infer<typeof threadKind>;

/** What the other side is doing right now, as the chat list shows it. */
export const THREAD_STATES = ["idle", "working", "waiting_approval", "error"] as const;
export const threadState = z.enum(THREAD_STATES);
export type ThreadState = z.infer<typeof threadState>;

/** The last line of a thread, for the chat list preview. */
export const threadPreviewSchema = z.object({
  /** One line of plain text (markdown stripped, whitespace collapsed). */
  text: z.string(),
  at: isoDate,
  /** `owner` = you wrote it, `agent` = the agent answered, `routine` = a run posted it. */
  from: z.enum(["owner", "agent", "routine"]),
});
export type ThreadPreview = z.infer<typeof threadPreviewSchema>;

/** The segment the next message goes to. */
export const threadSegmentSchema = z.object({
  /** 0 for the first segment; +1 on every `/new`, `/clear` or workspace change. */
  index: z.number().int().nonnegative(),
  /** The engine session behind it. Null until the first prompt of the segment. */
  sessionId: z.uuid().nullable(),
  /** Harness plugin id (`claude`, `cursor`). Null = the router picks on the first prompt. */
  harness: z.string().nullable(),
  /** Model id within the harness. Null = the router picks on the first prompt. */
  model: z.string().nullable(),
  /** Who picked harness and model; null while nothing is picked yet. */
  pickedBy: z.enum(["owner", "router", "agent"]).nullable(),
  /** Null = the space's scratch folder (no git actions). */
  workspaceId: z.uuid().nullable(),
  /** `agent/<slug>`; null without a workspace or before the first prompt. */
  branch: z.string().nullable(),
});
export type ThreadSegment = z.infer<typeof threadSegmentSchema>;

export const threadSchema = z.object({
  id: z.uuid(),
  kind: threadKind,
  /** `agent` threads: the agent. `routine` threads: the agent the routine uses most, if any. */
  agentId: z.uuid().nullable(),
  /** `routine` threads only. */
  automationId: z.uuid().nullable(),
  /** The agent's or the routine's name, so the list needs no second request. */
  title: z.string(),
  /** Null for a thread nobody has written in yet. */
  lastMessage: threadPreviewSchema.nullable(),
  /** Answers and run cards that arrived since the owner last opened the thread. */
  unreadCount: z.number().int().nonnegative(),
  state: threadState,
  segment: threadSegmentSchema,
  createdAt: isoDate,
  /** Time of the last activity; the chat list sorts on it. */
  updatedAt: isoDate,
});
export type ThreadDto = z.infer<typeof threadSchema>;

/** Why a divider sits in the scroll. */
export const THREAD_DIVIDER_REASONS = ["new", "compacted", "workspace"] as const;
export type ThreadDividerReason = (typeof THREAD_DIVIDER_REASONS)[number];

interface ThreadItemBase {
  id: string;
  at: string;
  segmentIndex: number;
}

/**
 * One entry of the scroll, oldest first. Agent output is not an item: it lives in the run event
 * stream of the run a `message` started (`message.runId`), exactly as for sessions.
 */
export type ThreadItem =
  | (ThreadItemBase & { kind: "message"; message: MessageDto })
  | (ThreadItemBase & { kind: "divider"; reason: ThreadDividerReason })
  | (ThreadItemBase & { kind: "routine_run"; run: AutomationRunDto; summary: string | null });

/**
 * `GET /threads/:id/messages`: everything to draw the scroll. `events` holds every event of the
 * finished runs of the visible segments; the active run, if any, streams from `/runs/:id/events`.
 */
export interface ThreadTranscript {
  thread: ThreadDto;
  items: ThreadItem[];
  runs: RunDto[];
  events: RunEvent[];
  activeRun: RunDto | null;
  /** The current segment's session (diff, commit, discard, PR act on it). Null before a prompt. */
  session: SessionDto | null;
}

/** `POST /threads/:id/reset`: `/new` keeps the earlier messages above a divider, `/clear` hides them. */
export const threadResetInput = z.object({ mode: z.enum(["new", "clear"]) });
export type ThreadResetInput = z.infer<typeof threadResetInput>;

/** States in which the agent is busy: the avatar moves and the composer offers Stop. */
export const isThreadBusy = (state: ThreadState): boolean =>
  state === "working" || state === "waiting_approval";
