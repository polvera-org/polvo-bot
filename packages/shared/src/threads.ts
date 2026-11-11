import { z } from "zod";

import type { AutomationRunDto } from "./automations.js";
import { isoDate } from "./common.js";
import type { RunEvent } from "./run-events.js";
import type { ApprovalDto, MessageDto, RunDto, SessionDto } from "./sessions.js";

/**
 * The product's unit of conversation (frozen at `contract-freeze`, settled by `integrate-chat`).
 *
 * A thread is the one conversation the owner has with an agent in a space, or the place a routine
 * posts its runs. It never ends. Underneath it is an ordered list of *segments*; each segment is
 * one engine session (one harness conversation, one checkout, one pinned harness and model). The
 * owner sees a single scroll; segment boundaries are quiet dividers.
 *
 * `/new` ends the current segment and keeps the earlier messages above a divider. `/clear` also
 * hides them. When the harness compacts its own context, the segment stays and the run that was
 * going records `context.compacted`. When the engine does it, a new segment starts, seeded with a
 * summary (divider reason `compact`).
 *
 * A thread is endless, so its scroll is read in pages, newest first (`ThreadTranscript`).
 */

export const THREAD_KINDS = ["agent", "routine"] as const;
export const threadKind = z.enum(THREAD_KINDS);
export type ThreadKind = z.infer<typeof threadKind>;

/** What the other side is doing right now, as the chat list shows it. */
/** `compacting`: the conversation is being summed up; nothing can be sent until it is done. */
export const THREAD_STATES = ["idle", "working", "compacting", "waiting_approval", "error"] as const;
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
  /** The workspace's name, as the owner called it. Null with no workspace. */
  workspaceName: z.string().nullable(),
  /** `agent/<slug>`; null without a workspace or before the first prompt. */
  branch: z.string().nullable(),
  /**
   * The other folders the agent can reach in this segment, besides `workspaceName` (the default,
   * its current directory). Absent or empty: the default only. A harness that cannot be given more
   * folders (Cursor) works in the default one only.
   */
  extraFolders: z.array(z.object({ workspaceId: z.uuid(), name: z.string() })).optional(),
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
  /**
   * The thread's agent was deleted. Its thread stays readable (the history is the owner's), but
   * takes no new messages. Omitted means false.
   */
  agentDeleted: z.boolean().optional(),
  segment: threadSegmentSchema,
  /** When `/clear` last hid the earlier messages. Null if nothing is hidden. */
  clearedAt: isoDate.nullable(),
  createdAt: isoDate,
  /** Time of the last activity; the chat list sorts on it. */
  updatedAt: isoDate,
});
export type ThreadDto = z.infer<typeof threadSchema>;

/**
 * Why a divider sits in the scroll: a segment boundary the owner can see. (`clear` draws no
 * divider: what was above it is hidden, see `ThreadDto.clearedAt`.)
 */
export const THREAD_DIVIDER_REASONS = ["new", "compact", "workspace-changed"] as const;
export type ThreadDividerReason = (typeof THREAD_DIVIDER_REASONS)[number];

/** Tokens around a compaction. Null where the harness never said (before) or nothing was kept. */
export interface CompactionNumbers {
  tokensBefore: number | null;
  /** About: the summary's length / 4. */
  tokensAfter: number | null;
}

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
  | (ThreadItemBase & {
      kind: "divider";
      reason: ThreadDividerReason;
      /** `compact` only: how much the conversation held before, and about how much the summary is. */
      compaction?: CompactionNumbers;
    })
  | (ThreadItemBase & { kind: "routine_run"; run: AutomationRunDto; summary: string | null });

/** Items per page of `GET /threads/:id/messages` when `limit` is not given. */
export const THREAD_PAGE_SIZE = 40;

/** `GET /threads/:id/messages?before=<cursor>&limit=<n>`. */
export const threadPageQuery = z.object({
  /** `prevCursor` of the page after this one. Omitted: the newest page. */
  before: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(THREAD_PAGE_SIZE),
});
export type ThreadPageQuery = z.input<typeof threadPageQuery>;

/**
 * `GET /threads/:id/messages`: one page of the scroll, oldest first within the page. The newest
 * page comes first; `prevCursor` fetches the page before it, until it is null.
 *
 * `runs` and `events` cover the runs started by this page's messages. `events` holds every event
 * of the finished ones; the active run, if any, streams from `/runs/:id/events`.
 */
export interface ThreadTranscript {
  thread: ThreadDto;
  items: ThreadItem[];
  runs: RunDto[];
  events: RunEvent[];
  /** Pass as `before` to read the page before this one. Null: this page starts the thread. */
  prevCursor: string | null;
  /** Newest page only: the run in flight, if any. */
  activeRun: RunDto | null;
  /** Newest page only: the current segment's session (changes act on it). Null before a prompt. */
  session: SessionDto | null;
  /** Newest page only: approvals of this thread that still wait for the owner. */
  approvals: ApprovalDto[];
}

/**
 * What happens to work nobody kept or discarded when a conversation ends (`/new`, `/clear`, or a
 * program or workspace change): keep it in the project's history, throw it away, or take it along
 * into the next conversation. The engine's `WorkDecision`.
 */
export const WORK_DECISIONS = ["commit", "discard", "carry"] as const;
export const workDecision = z.enum(WORK_DECISIONS);
export type WorkDecision = z.infer<typeof workDecision>;

/** The owner's answer to "unsaved work", sent again with the call that was refused. */
const workAnswer = {
  decision: workDecision.optional(),
  /** With `decision: "commit"`. Omitted: a message the app writes. */
  commitMessage: z.string().trim().min(1).max(2000).optional(),
};

/**
 * `POST /threads/:id/reset`: `/new` keeps the earlier messages above a divider, `/clear` hides them.
 * With unsaved work and no `decision` it answers 409 `conflict` with `UnsavedWorkDetails`; the
 * screen asks, then sends the same call again with the answer.
 */
export const threadResetInput = z.object({ mode: z.enum(["new", "clear", "compact"]), ...workAnswer });
export type ThreadResetInput = z.infer<typeof threadResetInput>;

/** 409 `conflict` details for `/new`, `/clear` and settings changes: what the unsaved work is. */
export const unsavedWorkDetails = z.object({
  reason: z.literal("unsaved_work"),
  /** Changed files nobody kept or discarded. */
  files: z.number().int().nonnegative(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  /** Commits made in the app that are not in the workspace's base yet. */
  appCommits: z.number().int().nonnegative(),
  /** The answers this case allows. */
  options: z.array(workDecision),
});
export type UnsavedWorkDetails = z.infer<typeof unsavedWorkDetails>;

/** 409 `conflict` details while a run is going: stop it or wait. */
export const busyDetails = z.object({ reason: z.literal("busy"), runId: z.string().optional() });
export type BusyDetails = z.infer<typeof busyDetails>;

/**
 * `PATCH /threads/:id`: what the conversation thinks with, and where it works. A model of the same
 * program applies from the next message. A different program or workspace starts a new
 * conversation (a new segment), because the old one lives in the old program's store.
 */
export const threadSettingsInput = z
  .object({
    harness: z.string().min(1).max(64),
    model: z.string().min(1).max(200),
    /** Null = no folder, just chat. */
    workspaceId: z.uuid().nullable(),
  })
  .partial()
  .extend(workAnswer);
export type ThreadSettingsInput = z.infer<typeof threadSettingsInput>;

/** States in which the agent is busy: the avatar moves and the composer offers Stop. */
export const isThreadBusy = (state: ThreadState): boolean =>
  state === "working" || state === "waiting_approval";
