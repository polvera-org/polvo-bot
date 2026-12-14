import { z } from "zod";

import type { AutomationRunDto } from "./automations.js";
import { isoDate } from "./common.js";
import { CHILD_KINDS, CHILD_STATES, THREAD_ORIGINS } from "./orchestration.js";
import type { ChildNoteCard } from "./orchestration.js";
import type { CallCard, RunEvent } from "./run-events.js";
import {
  pickedFolders,
  sessionChanges,
  workAnswer,
  workDecision,
  type ApprovalDto,
  type MessageDto,
  type RunDto,
  type SessionDto,
} from "./sessions.js";

/**
 * The product's unit of conversation (frozen at `contract-freeze`, settled by `integrate-chat`).
 *
 * A thread (a chat) is a conversation the owner has with an agent in a space, or the place a
 * routine posts its runs. An agent has one default chat, which never ends, and any number of
 * others: opened by the owner, made by a channel conversation, or started by a lead (`spawn`).
 * Underneath a chat is an ordered list of *segments*; each segment is one engine session (one
 * harness conversation, one checkout, one pinned harness and model). The owner sees a single
 * scroll; segment boundaries are quiet dividers.
 *
 * `/clear` ends the current segment and hides the earlier messages. When the harness compacts its
 * own context, the segment stays and the run that was going records `context.compacted`. When the
 * engine does it, a new segment starts, seeded with a summary (divider reason `compact`).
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
  // Many chats per agent (orchestration). Each has a default, so the web mock and rows built
  // before them still compile; the type below marks them optional.
  /**
   * When the owner last wrote in the chat; null if never. Ranks an agent's other chats, and is the
   * time the sidebar shows for one (the creation time stands in when null).
   */
  lastOwnerAt: isoDate.nullable().default(null),
  /** The agent's first chat. It never ends and is not archived by hand. */
  isDefault: z.boolean().default(true),
  origin: z.enum(THREAD_ORIGINS).default("owner"),
  /** The lead's chat, for a child chat. */
  parentThreadId: z.uuid().nullable().default(null),
  archived: z.boolean().default(false),
  /** Set for a child chat. */
  child: z
    .object({ id: z.uuid(), kind: z.enum(CHILD_KINDS), state: z.enum(CHILD_STATES) })
    .nullable()
    .default(null),
  /** On a default chat: how many other chats the agent has (not archived, not children). */
  otherChats: z.number().int().nonnegative().default(0),
  /**
   * The owner may delete the chat (`DELETE /api/threads/:id`). False for a routine's thread, an
   * agent's default chat, a chat a plugin keeps (Slack's direct message) and a child chat (it
   * goes with its lead). A chat that is working is refused at delete time (409 `busy`).
   */
  canDelete: z.boolean().default(false),
});
/** Fields added for many chats per agent. Optional in the type only; the schema fills them in. */
type ThreadDtoAdded =
  | "isDefault"
  | "origin"
  | "parentThreadId"
  | "archived"
  | "child"
  | "otherChats"
  | "lastOwnerAt"
  | "canDelete";
/**
 * `title`: the agent's name for a default chat; for any other chat its own title, or "New chat"
 * when that is empty.
 */
export type ThreadDto = Omit<z.infer<typeof threadSchema>, ThreadDtoAdded> &
  Partial<Pick<z.infer<typeof threadSchema>, ThreadDtoAdded>>;
/** What the API serves: every field present. */
export type ThreadDtoOutput = z.infer<typeof threadSchema>;

/**
 * Why a divider sits in the scroll: a segment boundary the owner can see. (`clear` draws no
 * divider: what was above it is hidden, see `ThreadDto.clearedAt`.) `handover`: the chat moved to
 * another harness, model or start folder and carries on from a summary (`ThreadItem.handover`).
 */
export const THREAD_DIVIDER_REASONS = ["new", "compact", "workspace-changed", "handover"] as const;
export type ThreadDividerReason = (typeof THREAD_DIVIDER_REASONS)[number];

/** Tokens around a compaction, as the divider shows them. Null where not reported or not measured yet. */
export interface CompactionNumbers {
  /** Whole conversation context tokens before compaction, or null if unreported. */
  tokensBefore: number | null;
  /** Whole conversation context tokens after compaction (harness post-compact report or next run's first contextTokens), or null until measured. */
  tokensAfter: number | null;
  /** True when `tokensAfter` is a harness estimate (pi, Codex, crabagent) rather than an exact provider count. */
  tokensAfterEstimated?: boolean;
  path?: "native" | "engine";
  trigger?: "auto" | "manual";
  summarySource?: "harness" | "auxiliary" | "transcript_clip";
  /** Plain-English note shown directly under the divider whenever a fallback ran. */
  fallbackNotice?: string | null;
}

const tokenCount = z.number().int().nonnegative();

/** The `card` of a silent `system` message that records a compaction (`kind: "compaction"`). */
export const compactionCardSchema = z.object({
  kind: z.literal("compaction"),
  path: z.enum(["native", "engine"]),
  trigger: z.enum(["auto", "manual"]),
  /** A missing count reads as null: not reported (before) or not measured yet (after). */
  tokensBefore: tokenCount.nullable().default(null),
  tokensAfter: tokenCount.nullable().default(null),
  tokensAfterEstimated: z.boolean().optional(),
  summarySource: z.enum(["harness", "auxiliary", "transcript_clip"]).optional(),
  fallbackNotice: z.string().nullish(),
});
export type CompactionCard = z.infer<typeof compactionCardSchema>;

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
      /** `handover` only: what the chat continues on, and the start folder's name when it moved. */
      handover?: { harness: string | null; model: string | null; workspaceName: string | null };
    })
  | (ThreadItemBase & { kind: "routine_run"; run: AutomationRunDto; summary: string | null })
  /** A host message in a lead's chat about its children (a report, a review decision, a pull request). */
  | (ThreadItemBase & {
      kind: "child_note";
      text: string;
      note: ChildNoteCard;
      /** The lead's run the note woke, when it started one: its answer is drawn under the card. */
      runId?: string | null;
    })
  /**
   * A voice call that ended (voice calls plan §7): the host's message in the chat with the `call`
   * card. `text` is the message ("Call transcript: ..."), for a call deleted since (`gone`), whose
   * lines can no longer be read from `GET /api/calls/:id`. `agentId`: the agent called.
   */
  | (ThreadItemBase & { kind: "call"; agentId: string; text: string; card: CallCard; gone: boolean });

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
 * `POST /threads/:id/reset`: `/clear` hides the earlier messages, `compact` sums them up. (`new`
 * is gone: the owner starts another chat instead.) With unsaved work and no `decision` it answers
 * 409 `conflict` with `UnsavedWorkDetails`; the screen asks, then sends the same call again with
 * the answer.
 */
export const threadResetInput = z.object({ mode: z.enum(["clear", "compact"]), ...workAnswer });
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
    /** Null = no folder, just chat. Shorthand for `folders: [{ workspaceId }]`. */
    workspaceId: z.uuid().nullable(),
    /** The whole folder set, as the composer's pick sends it (`workspacePick.folders`). */
    folders: pickedFolders,
    /** A chat's own title. Not for a default chat (its title is the agent's name). */
    title: z.string().trim().min(1).max(120),
    /** Archive or unarchive. Not for a default chat. */
    archived: z.boolean(),
  })
  .partial()
  .extend(workAnswer);
export type ThreadSettingsInput = z.infer<typeof threadSettingsInput>;

/** `GET /api/threads/:id/workspace`: what the composer's strip shows, in one call. */
export const threadWorkspaceSchema = z.object({
  harness: z.string().nullable(),
  model: z.string().nullable(),
  folders: z.array(
    z.object({
      workspaceId: z.uuid(),
      name: z.string(),
      /** `plain`: not a git folder, so no base branch. */
      kind: z.enum(["git", "plain"]),
      primary: z.boolean(),
      /** The effective target: the chat's pick, else the folder's default. */
      baseBranch: z.string().nullable(),
      defaultBaseBranch: z.string().nullable(),
      /** Local `agent/<slug>`; null before the first run. */
      branch: z.string().nullable(),
      /** `polvo/<slug>` once pushed. */
      remoteBranch: z.string().nullable(),
      behind: z.number().int().nonnegative().nullable(),
      ahead: z.number().int().nonnegative().nullable(),
      changes: sessionChanges,
      status: z.enum(["ready", "cloning", "failed", "archived"]),
    }),
  ),
  /** The agent's own folder set, to pre-fill a fresh chat. */
  agentDefaults: z.array(z.uuid()),
  /** `MAX_PICKED_FOLDERS`, or 1 when the harness takes no extra folders. */
  maxFolders: z.number().int(),
});
export type ThreadWorkspaceDto = z.infer<typeof threadWorkspaceSchema>;

/**
 * `POST /api/agents/:id/chat` (no body) answers the agent's main chat as a `ThreadDto`, made on
 * first use. 409 `no_direct_chat` for an agent only other agents ask, 409 `paused` when a paused
 * agent has none yet.
 */

/** `POST /api/agents/:id/threads`: a new chat with the agent. */
export const threadCreateInput = z.object({ title: z.string().trim().min(1).max(120).optional() });
export type ThreadCreateInput = z.input<typeof threadCreateInput>;

/** `GET /api/agents/:id/threads`: one agent's chats, newest activity first. */
export const agentThreadsQuery = z.object({
  // `z.stringbool`, not `z.coerce.boolean`: coercion reads the string "false" as true.
  archived: z.stringbool().default(false),
  children: z.stringbool().default(false),
  /** `nextCursor` of the previous page. */
  before: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type AgentThreadsQuery = z.input<typeof agentThreadsQuery>;

/** `GET /api/agents/:id/threads` */
export interface AgentThreadsPage {
  items: ThreadDto[];
  nextCursor: string | null;
}

/** States in which the agent is busy: the avatar moves and the composer offers Stop. */
export const isThreadBusy = (state: ThreadState): boolean =>
  state === "working" || state === "waiting_approval";
