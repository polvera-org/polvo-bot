// Threads (chats) and segments: the public types and constants, and what the service's modules
// share (the service re-exports the public ones).
import type {
  Disposable,
  Origin,
  SpaceRef,
  StartRunInput,
  StartSegmentInput,
  StartedRun,
  ThreadRef,
} from "@polvo/kernel";
import type { Message, SegmentReason as DbSegmentReason, Session } from "@polvo/db";

import type { EngineAudit } from "../audit/index.js";
import type { EngineDeps, Spaces } from "../core/context.js";
import type { Tasks } from "../core/util.js";
import type { EngineExtension } from "../extension/index.js";
import type { EngineRuns, FinishedRun, InternalStart } from "../runs/index.js";
import type { SessionActions } from "../sessions/actions.js";
import type { Presence } from "./presence.js";
import type { ThreadWorkspace } from "./view.js";

export type SendResult =
  | {
      kind: "started";
      threadId: string;
      sessionId: string;
      segmentIndex: number;
      runId: string;
      messageId: string;
    }
  /** A run is active (or the thread is being compacted): the message waits its turn (CHAT-13). */
  | {
      kind: "queued";
      threadId: string;
      sessionId: string;
      segmentIndex: number;
      messageId: string;
    };

/**
 * How long a harness or model switch waits for the old agent's own hand-over note (a forked ask)
 * before it hands over the record of the turns instead. `EngineConfig.handOverAskMs` overrides it.
 */
export const HANDOVER_ASK_TIMEOUT_MS = 60_000;

/** The owner's answer to "this folder has unsaved work". */
export type WorkDecision = "commit" | "discard" | "carry";

export type CommandResult =
  | { ok: true; ref: ThreadRef; carried: boolean }
  /** Nothing happened. Ask the owner, then call again with a decision. */
  | {
      ok: false;
      reason: "unsaved_work";
      files: number;
      additions: number;
      deletions: number;
      /** Commits made in the app that exist only on this branch. Discard removes them too. */
      appCommits: number;
      options: WorkDecision[];
    }
  | { ok: false; reason: "busy"; runId: string | null };

/** One folder of a pick: `baseBranch` null is the folder's own base branch. */
export interface FolderPick {
  workspaceId: string;
  baseBranch: string | null;
}

/**
 * What the composer picks. `folders[0]` is the start folder (the cwd); `[]` is no folder. A
 * `harness` without `model` is Auto (the model is cleared); a `model` alone keeps the harness.
 */
export interface ThreadPick {
  harness?: string;
  model?: string | null;
  folders?: FolderPick[];
}

export interface ThreadCommand {
  /**
   * `clear`: a fresh conversation (earlier messages hidden). `compact`: summarise the
   * conversation and carry on from the summary, keeping the folder. (`new` is gone: another
   * conversation is another chat, `create`.)
   */
  kind: "clear" | "compact";
  decision?: WorkDecision;
  commitMessage?: string;
  by: { userId: string };
}

/** Options of `EngineThreads.create`. */
export interface ChatCreate {
  title?: string;
  /** Default "owner". */
  origin?: "owner" | "channel" | "child";
  /** `<channelId>:<conversationKey>`. Required for "channel", refused otherwise. */
  originKey?: string;
  /** The lead's chat. Required for "child", refused otherwise. */
  parentThreadId?: string;
  /** The first segment's folder. Omitted: the agent's default folder. Null: Scratch. */
  workspaceId?: string | null;
  /** The plugin id that keeps the chat from being deleted (`threads.protected_by`). */
  protectedBy?: string;
}

export interface EngineThreads {
  /** The agent's DEFAULT chat and its current segment, created on first use. */
  open(space: SpaceRef, agentId: string): Promise<ThreadRef>;
  /** The thread of an automation's runs and its current segment, created on first use. */
  openRoutine(space: SpaceRef, automationId: string): Promise<ThreadRef>;
  /**
   * A new chat that is not the default one, with its first segment. Throws `not_found` for an
   * unknown agent, `agent_deleted`, `agent_unavailable` (paused), `workspace_unavailable`,
   * `invalid` for origin fields that do not fit, and the database's unique violation when a
   * channel chat with the same `originKey` exists (`threads_origin_key_uq`).
   */
  create(space: SpaceRef, agentId: string, o?: ChatCreate): Promise<ThreadRef>;
  /** Throws `default_chat` for a default chat (it is named after its agent). */
  rename(space: SpaceRef, threadId: string, title: string): Promise<void>;
  /**
   * Throws EngineError "default_chat" for a default chat, "busy" when the chat has an active run,
   * "child_chat" for a child chat unless `o.host` is true (orchestration archives its own children),
   * "lead_chat" for a chat with children that are not closed. Archiving an archived chat does nothing.
   */
  archive(space: SpaceRef, threadId: string, o?: { host?: boolean }): Promise<void>;
  /** Throws "child_chat" for a child chat, "agent_deleted" when the agent is gone. */
  unarchive(space: SpaceRef, threadId: string): Promise<void>;
  /**
   * Deletes a chat for good: its segments, messages, runs and their events, approvals, folders and
   * bindings, and the chats its lead's `spawn` started (they have no other lead), in one
   * transaction; then its folders and run folders on disk, best-effort. The runs' cost stays in
   * the budget. Throws `not_found`, `not_a_chat` (a routine's thread), `default_chat`, `refused`
   * with `reason: "protected"` (a plugin keeps it), `child_chat` (it goes with its lead),
   * `lead_chat` (children not closed) and `busy` (a run is queued or running, or a summary is
   * being written). Once the chat's agent is deleted, `default_chat` and `protected` no longer
   * refuse, and its open children are first stopped and closed by the extensions
   * (`orphanChatDeleting`; their work stays on their branches), so `lead_chat` refuses only a
   * child that could not be closed (or that error, `child_busy` or `unavailable`, is thrown).
   */
  delete(space: SpaceRef, threadId: string, o: { by: { userId: string } }): Promise<void>;
  /**
   * Deletes a voice call for good, as `delete` does a chat: the call session, its transcript and
   * the sessions handed off from it (their `root_session_id` names it), with their runs,
   * approvals and folders, then their files. Here beside `delete` because it shares its walk and
   * its file removal; reached through `EngineSessions.deleteCall`. Throws `not_found` (no such
   * call) and `busy` (work of the call is still going).
   */
  deleteCall(space: SpaceRef, sessionId: string, o: { by: { userId: string } }): Promise<void>;
  /**
   * Called after a run of a chat ended and no waiting message was started after it. At that moment
   * the chat has no active run. Not called when the run ended with reason `shutdown`. Each
   * listener starts while the chat's mutex is held and is not awaited: a listener that takes its
   * own lock before its first `await` gets it before the chat's next run can start.
   */
  onIdle(fn: (run: FinishedRun) => void | Promise<void>): Disposable;
  /** Throws `archived` for an archived chat. */
  send(
    space: SpaceRef,
    threadId: string,
    msg: {
      text: string;
      origin: Origin;
      attachments?: { path: string; mime: string }[];
      idempotencyKey?: string;
      /** A pick by hand for a segment that has not run yet (CHAT-7). */
      harness?: string;
      model?: string;
      /** Stored in `messages.card` of the message this call creates. */
      card?: Record<string, unknown>;
    },
  ): Promise<SendResult>;
  command(space: SpaceRef, threadId: string, cmd: ThreadCommand): Promise<CommandResult>;
  /** `workspaceId` null: no workspace (scratch). */
  changeWorkspace(
    space: SpaceRef,
    threadId: string,
    workspaceId: string | null,
    o: { decision?: WorkDecision; commitMessage?: string; by: { userId: string } },
  ): Promise<CommandResult>;
  /** Pins harness and model. Before the segment's first run it edits the segment; after, it starts a new one. */
  setModel(
    space: SpaceRef,
    threadId: string,
    pick: { harness: string; model: string | null },
    o: { decision?: WorkDecision; commitMessage?: string; by: { userId: string } },
  ): Promise<CommandResult>;
  /**
   * The composer's pick (workspace-composer plan S4): folders first, then harness and model, under
   * one hold of the thread's lock, so a pick that needs a new segment opens one, not two. Absent
   * fields stay as they are; the same pick again changes nothing (I6). A harness with no model is
   * Auto. Everything is checked before anything changes: a refusal (throw, `busy`,
   * `unsaved_work`) leaves the chat as it was (I4, I5). Throws `invalid` for a branch name that
   * cannot be used (I3), `workspace_unavailable` (with `reason: "not_ready"` for a folder still
   * being copied), `harness_unavailable`, `child_chat` for a child chat's folders.
   */
  applyPick(
    space: SpaceRef,
    threadId: string,
    pick: ThreadPick,
    o: { decision?: WorkDecision; commitMessage?: string; by: { userId: string } },
  ): Promise<CommandResult>;
  /** What the composer's strip shows: the segment's harness and model, and its folders measured. */
  workspace(space: SpaceRef, threadId: string): Promise<ThreadWorkspace>;
  /** `applyPick` with folders only. */
  setFolders(
    space: SpaceRef,
    threadId: string,
    folders: FolderPick[],
    o: { decision?: WorkDecision; commitMessage?: string; by: { userId: string } },
  ): Promise<CommandResult>;
  /** The kernel's `Sessions.startSegment`. Throws `busy` or `unsaved_work` instead of returning them. */
  startSegment(space: SpaceRef, threadId: string, input: StartSegmentInput): Promise<ThreadRef>;
  /** For the kernel's `Runs.start` with a `threadId`. */
  startRun(
    space: SpaceRef,
    threadId: string,
    input: StartRunInput,
    internal?: InternalStart,
  ): Promise<StartedRun>;
  markRead(space: SpaceRef, threadId: string): Promise<void>;
  /** Messages waiting in the thread, oldest first. */
  queued(space: SpaceRef, threadId: string): Promise<Message[]>;
  /**
   * Starts the oldest waiting message now (after a restart nothing starts by itself). With
   * `messageId`, starts that waiting message and no other. Null: nothing to send (or that message
   * is not waiting), or a run is active.
   */
  sendQueued(
    space: SpaceRef,
    threadId: string,
    o?: { messageId?: string },
  ): Promise<SendResult | null>;
  removeQueued(space: SpaceRef, threadId: string, messageId: string): Promise<boolean>;
  /** True while the engine is summarising the thread into a new segment. */
  isCompacting(threadId: string): boolean;
}

export interface ThreadsDeps {
  deps: EngineDeps;
  spaces: Spaces;
  runs: EngineRuns;
  actions: SessionActions;
  presence: Presence;
  /** The audit log, for a deleted chat. Omitted (tests): not audited. */
  audit?: EngineAudit;
  /**
   * The engine's background tasks, so shutdown and `idle()` wait for `onIdle` listeners. Omitted
   * (tests, or a compose that does not pass it yet): a set of its own.
   */
  tasks?: Tasks;
  /**
   * The registered extensions, read at each delete (`orphanChatDeleting`). Omitted (tests that
   * build the service alone): none.
   */
  extensions?: () => readonly EngineExtension[];
}

/** The author row the runner would write for this origin (runner `authorOf`). */
export function authorOf(origin: Origin): {
  kind: "owner" | "automation" | "system" | "channel";
  ref: string;
} {
  switch (origin.kind) {
    case "owner":
      return { kind: "owner", ref: origin.userId };
    case "channel":
      return { kind: "channel", ref: origin.channelId };
    case "automation":
      return { kind: "automation", ref: origin.automationId };
    case "delegation":
      return { kind: "system", ref: origin.parentRunId };
  }
}

export const DB_REASON: Record<StartSegmentInput["reason"], DbSegmentReason> = {
  new: "new",
  clear: "clear",
  compact: "compact",
  "workspace-changed": "workspace_changed",
};

/** What `nextSegment` opens, and how it treats the folder's work. */
export interface NextSegment {
  reason: DbSegmentReason;
  decision?: WorkDecision;
  commitMessage?: string;
  by?: { userId: string };
  summary?: string;
  /** Undefined: keep the current workspace. */
  workspaceId?: string | null;
  pin?: {
    harness: string;
    model: string | null;
    pickedBy: Session["pickedBy"];
    pickReason: string | null;
  };
  /** The divider's record for the new segment (`SegmentStart.compactionCard`): a compaction's numbers and notice. */
  compactionCard?: Record<string, unknown>;
  /** Compaction: carry the folder whatever its state. Nothing is ever lost to a compaction. */
  keepWork?: boolean;
  /**
   * Do not carry the main checkout, even in the same folder: the old segment keeps it and its
   * branch, and the new one is cut afresh (a new target branch after the owner kept the work).
   */
  fresh?: boolean;
}
