// Threads (chats) and segments (direction 2). An agent has one default chat, which never ends,
// and any number of other chats: opened by the owner (New chat), made by a channel conversation
// (a Slack thread), or started by a lead's `spawn` (a child chat). A chat is an ordered list of
// segments, and a segment is one session (one harness conversation, one checkout, one pinned
// harness and model).
//
//   first message       -> the default chat and its first segment are created
//   New chat            -> `create`: another chat with its first segment
//   a message           -> starts or resumes a run in the current segment; queued if one is active
//   /clear              -> a new segment; unsaved work must be decided first (commit or discard)
//   workspace change    -> a new segment in the other workspace
//   harness/model switch after the first run
//                       -> a new segment seeded with a hand-over note: the old agent's own, asked
//                          on a fork without the thread's lock, or else the record of its turns
//   context nearly full -> the harness compacts itself, or the engine summarises and opens a
//                          new segment seeded with the summary; the owner does nothing. A
//                          resumed chat the harness cannot measure counts as nearly full past
//                          the runner's bound (CHAT_RUNS_BOUND, CHAT_INPUT_TOKENS_BOUND)
//
// Everything that changes a thread runs under that thread's mutex, in arrival order.
import type {
  Disposable,
  Origin,
  SpaceRef,
  StartRunInput,
  StartSegmentInput,
  StartedRun,
  ThreadRef,
} from "@polvo/kernel";
import {
  appendMessage,
  createThread,
  ensureCurrentSegment,
  getActiveRun,
  getAgent,
  getCurrentSegment,
  getOrCreateDefaultThread,
  getOrCreateRoutineThread,
  getRunByIdempotencyKey,
  getSession,
  getThread,
  getWorkspace,
  listChildren,
  listQueuedMessages,
  listSessionRuns,
  listThreadSegments,
  markThreadRead,
  moveSessionWorkspaces,
  deleteSessionWorkspace,
  getSessionWorkspace,
  setThreadArchived,
  setThreadTitle,
  settleQueuedMessage,
  startSegment as dbStartSegment,
  updateSession,
  withSpaceTx,
} from "@polvo/db";
import type {
  Message,
  SegmentReason as DbSegmentReason,
  Session,
  SessionChanges,
  Thread,
} from "@polvo/db";
import { KeyedMutex, isWorkspaceError } from "@polvo/workspaces";

import { inSpace, tenantOf } from "../core/context.js";
import type { EngineDeps, Spaces } from "../core/context.js";
import { EngineError, isEngineError, pausedError } from "../core/errors.js";
import { Tasks, deferred } from "../core/util.js";
import type { Deferred } from "../core/util.js";
import type { EngineRuns, FinishedRun, InternalStart } from "../runs/index.js";
import type { SessionActions } from "../sessions/actions.js";
import { checkoutRefOf } from "../sessions/workdir.js";
import type { Presence } from "./presence.js";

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
  /**
   * The engine's background tasks, so shutdown and `idle()` wait for `onIdle` listeners. Omitted
   * (tests, or a compose that does not pass it yet): a set of its own.
   */
  tasks?: Tasks;
}

/** The author row the runner would write for this origin (runner `authorOf`). */
function authorOf(origin: Origin): { kind: "owner" | "automation" | "system" | "channel"; ref: string } {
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

const DB_REASON: Record<StartSegmentInput["reason"], DbSegmentReason> = {
  new: "new",
  clear: "clear",
  compact: "compact",
  "workspace-changed": "workspace_changed",
};

export function createThreads(t: ThreadsDeps): EngineThreads {
  const { deps, spaces, runs, actions, presence } = t;
  const { config, redactor, workspaces, events } = deps;
  const log = deps.log.child({ area: "threads" });
  const locks = new KeyedMutex();
  const key = (space: SpaceRef, threadId: string) => `${space.id}:${threadId}`;
  /** Threads whose last run left the context nearly full: a summary is on its way. */
  const compacting = new Map<string, Deferred<void>>();
  /** Messages queued while this process was up. Only these start by themselves (architecture 5.5). */
  const liveQueued = new Set<string>();
  const tasks = t.tasks ?? new Tasks();
  const idleListeners = new Set<(run: FinishedRun) => void | Promise<void>>();

  const refOf = (threadId: string, s: Session): ThreadRef => ({
    threadId,
    sessionId: s.id,
    segmentIndex: s.segmentIndex ?? 0,
  });

  async function threadOf(space: SpaceRef, threadId: string): Promise<Thread> {
    const thread = await inSpace(space, (db) => getThread(db, threadId));
    if (!thread) throw new EngineError("not_found", "That thread does not exist.");
    return thread;
  }

  /**
   * The thread's open segment, created if this is its first use. Creating one is a read followed
   * by a write in `@polvo/db`, so two callers at once would each open a segment: it happens under
   * the thread's mutex, like everything else that changes a thread.
   */
  async function currentRef(space: SpaceRef, threadId: string): Promise<ThreadRef> {
    const open = await inSpace(space, (db) => getCurrentSegment(db, threadId));
    if (open) return refOf(threadId, open);
    return locks.run(key(space, threadId), async () =>
      refOf(threadId, await inSpace(space, (db) => ensureCurrentSegment(db, threadId))),
    );
  }

  // --- messages -----------------------------------------------------------------------------

  type Outgoing = Parameters<EngineThreads["send"]>[2];

  /** A repeat of a message that already started a run answers with that run. */
  async function alreadySent(
    space: SpaceRef,
    threadId: string,
    msg: Outgoing,
  ): Promise<SendResult | null> {
    if (!msg.idempotencyKey) return null;
    const k = msg.idempotencyKey;
    const dup = await inSpace(space, async (db) => {
      const run = await getRunByIdempotencyKey(db, k);
      return run ? { run, session: await getSession(db, run.sessionId) } : null;
    });
    if (!dup?.session) return null;
    return { kind: "started", ...refOf(threadId, dup.session), runId: dup.run.id, messageId: "" };
  }

  /** Stores a message that has to wait its turn. */
  async function enqueue(
    space: SpaceRef,
    threadId: string,
    segment: Session,
    msg: Outgoing,
  ): Promise<SendResult> {
    const { message } = await inSpace(space, (db) =>
      appendMessage(db, {
        sessionId: segment.id,
        author:
          msg.origin.kind === "channel"
            ? { kind: "channel", ref: msg.origin.channelId }
            : msg.origin.kind === "owner"
              ? { kind: "owner", ref: msg.origin.userId }
              : msg.origin.kind === "delegation"
                ? { kind: "system", ref: msg.origin.parentRunId }
                : { kind: "system" },
        text: msg.text,
        attachments: msg.attachments ?? [],
        ...(msg.card ? { card: msg.card } : {}),
        status: "queued",
        idempotencyKey: msg.idempotencyKey ? `run:${msg.idempotencyKey}` : null,
      }),
    );
    liveQueued.add(message.id);
    queuedOrigins.set(message.id, msg.origin);
    presence.changed(space, threadId);
    return { kind: "queued", ...refOf(threadId, segment), messageId: message.id };
  }

  async function agentThread(space: SpaceRef, threadId: string): Promise<Thread> {
    const thread = await threadOf(space, threadId);
    if (thread.kind !== "agent")
      throw new EngineError("not_a_chat", "A routine's thread cannot be written to.");
    if (thread.archivedAt) throw new EngineError("archived", "This chat is archived.");
    // A paused agent's chat takes no message, not even one to wait in line (the run start refuses too).
    const agentId = thread.agentId;
    const agent = agentId ? await inSpace(space, (db) => getAgent(db, agentId)) : null;
    if (agent?.pausedAt) throw pausedError(agent.name);
    return thread;
  }

  async function send(space: SpaceRef, threadId: string, msg: Outgoing): Promise<SendResult> {
    if (compacting.has(threadId)) {
      // A summary is being written and holds the thread. The message does not wait for it: it is
      // stored now, in order, and starts in the new segment as soon as that exists.
      await agentThread(space, threadId);
      const dup = await alreadySent(space, threadId, msg);
      if (dup) return dup;
      // A thread that is being compacted has a segment; if it somehow has none, take the slow path.
      const segment = await inSpace(space, (db) => getCurrentSegment(db, threadId));
      if (segment) {
        const queued = await enqueue(space, threadId, segment, msg);
        // The summary may have finished in between, after it looked for waiting messages.
        if (!compacting.has(threadId)) void drain(space, threadId);
        return queued;
      }
    }
    return locks.run(key(space, threadId), async () => {
      await agentThread(space, threadId);
      const dup = await alreadySent(space, threadId, msg);
      if (dup) return dup;
      const { segment, busy } = await inSpace(space, async (db) => {
        const s = await ensureCurrentSegment(db, threadId);
        return { segment: s, busy: await getActiveRun(db, s.id) };
      });
      if (busy || compacting.has(threadId)) return enqueue(space, threadId, segment, msg);
      // A card rides on the message row: store it first (inside the mutex), and hand its id to
      // the runner, which then writes no message of its own. A retry finds the same row.
      let messageId: string | undefined;
      if (msg.card) {
        const card = msg.card;
        const { message } = await inSpace(space, (db) =>
          appendMessage(db, {
            sessionId: segment.id,
            author: authorOf(msg.origin),
            text: msg.text,
            attachments: msg.attachments ?? [],
            card,
            idempotencyKey: msg.idempotencyKey ? `run:${msg.idempotencyKey}` : null,
          }),
        );
        messageId = message.id;
      }
      const started = await runs.startInSession(
        space,
        segment,
        {
          prompt: msg.text,
          origin: msg.origin,
          ...(msg.harness ? { harness: msg.harness } : {}),
          ...(msg.model ? { model: msg.model } : {}),
          ...(msg.idempotencyKey ? { idempotencyKey: msg.idempotencyKey } : {}),
        },
        {
          ...(msg.attachments?.length ? { attachments: msg.attachments } : {}),
          ...(messageId ? { messageId } : {}),
        },
      );
      return {
        kind: "started",
        threadId,
        sessionId: started.sessionId,
        segmentIndex: started.segmentIndex ?? 0,
        runId: started.runId,
        messageId: started.messageId,
      };
    });
  }

  const queuedOrigins = new Map<string, Origin>();

  /** Waiting messages of the thread's recent segments, oldest first. A compaction leaves them one segment back. */
  async function queuedIn(space: SpaceRef, threadId: string): Promise<Message[]> {
    return inSpace(space, async (db) => {
      const segments = (await listThreadSegments(db, threadId)).slice(-4);
      const all: Message[] = [];
      for (const s of segments) all.push(...(await listQueuedMessages(db, s.id)));
      return all.sort((a, b) => a.seq - b.seq);
    });
  }

  /** Starts the oldest waiting message in the current segment. Call under the thread's mutex. */
  async function startNext(
    space: SpaceRef,
    threadId: string,
    only: (m: Message) => boolean,
  ): Promise<SendResult | null> {
    const next = (await queuedIn(space, threadId)).find(only);
    if (!next) return null;
    const rt = await spaces.resolve(space);
    const { segment, busy } = await inSpace(space, async (db) => {
      const s = await ensureCurrentSegment(db, threadId);
      return { segment: s, busy: await getActiveRun(db, s.id) };
    });
    if (busy || compacting.has(threadId)) return null;
    // After a restart the origin is rebuilt from the row. A host message (author `system`) stays
    // a host message: it must not become the owner's.
    const origin: Origin =
      queuedOrigins.get(next.id) ??
      (next.authorKind === "channel" && next.authorRef
        ? { kind: "channel", channelId: next.authorRef, conversationKey: "" }
        : next.authorKind === "system"
          ? { kind: "delegation", parentRunId: next.authorRef ?? "" }
          : { kind: "owner", userId: next.authorRef ?? rt.owner.userId });
    const attachments = (Array.isArray(next.attachments) ? next.attachments : []) as {
      path: string;
      mime: string;
    }[];
    const started = await runs.startInSession(
      space,
      segment,
      { prompt: next.text, origin },
      { queuedMessageId: next.id, ...(attachments.length ? { attachments } : {}) },
    );
    liveQueued.delete(next.id);
    queuedOrigins.delete(next.id);
    return {
      kind: "started",
      threadId,
      sessionId: started.sessionId,
      segmentIndex: started.segmentIndex ?? 0,
      runId: started.runId,
      messageId: next.id,
    };
  }

  /** Starts the oldest message queued in this process, if the thread is free. Never throws. */
  function drain(space: SpaceRef, threadId: string): Promise<void> {
    return locks.run(key(space, threadId), async () => {
      try {
        await startNext(space, threadId, (m) => liveQueued.has(m.id));
      } catch (err) {
        log.error({ threadId, err: redactor.redactError(err) }, "could not start a queued message");
      }
    });
  }

  // --- segments -----------------------------------------------------------------------------

  /**
   * Ends the current segment and opens the next. The one place a segment starts after the first.
   * Call under the thread's mutex.
   */
  async function nextSegment(
    space: SpaceRef,
    thread: Thread,
    p: {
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
      /** Compaction: carry the folder whatever its state. Nothing is ever lost to a compaction. */
      keepWork?: boolean;
    },
  ): Promise<CommandResult> {
    const rt = await spaces.resolve(space);
    const { current, busy } = await inSpace(space, async (db) => {
      const s = thread.currentSessionId ? await getSession(db, thread.currentSessionId) : null;
      return { current: s, busy: s ? await getActiveRun(db, s.id) : null };
    });
    if (busy) return { ok: false, reason: "busy", runId: busy.id };
    if (current && runs.isActive(current.id)) return { ok: false, reason: "busy", runId: null };
    const by = p.by ?? { userId: rt.owner.userId };
    if (current && p.reason === "new" && !p.pin && p.workspaceId === undefined && !p.decision) {
      // /new on a segment nothing has happened in: it already is the new conversation.
      const empty = await inSpace(
        space,
        async (db) =>
          (await listSessionRuns(db, current.id)).length === 0 &&
          (await listQueuedMessages(db, current.id)).length === 0,
      );
      // (A segment seeded by a compaction is not that: it continues the old conversation.)
      if (empty && !current.summary)
        return { ok: true, ref: refOf(thread.id, current), carried: !!current.checkoutPath };
    }

    if (p.workspaceId) {
      const id = p.workspaceId;
      const workspace = await inSpace(space, (db) => getWorkspace(db, id));
      if (!workspace || workspace.archivedAt)
        throw new EngineError("workspace_unavailable", "That workspace does not exist.");
    }
    const sameWorkspace =
      p.workspaceId === undefined || p.workspaceId === (current?.workspaceId ?? null);

    let carry = false;
    let discarded = false;
    const ref = current ? checkoutRefOf(spaces, rt, current) : null;
    if (current && ref) {
      let state: Awaited<ReturnType<typeof workspaces.carryCheckout>> | null = null;
      try {
        state = await workspaces.carryCheckout(ref);
      } catch (err) {
        if (isWorkspaceError(err, "busy") || isEngineError(err, "busy"))
          return { ok: false, reason: "busy", runId: null };
        // The folder is gone or unreadable: there is nothing to carry and nothing to lose track of.
        log.warn(
          { sessionId: current.id, err: redactor.redactError(err) },
          "could not read the checkout",
        );
      }
      if (state) {
        carry = sameWorkspace;
        if (!state.clean && !p.keepWork) {
          if (p.decision === "commit") {
            await actions.commitRef(space, rt, current, ref, {
              message: p.commitMessage ?? "",
              by,
            });
          } else if (p.decision === "discard") {
            await actions.discardRef(space, current, ref, { confirm: true, by });
            discarded = true;
          } else {
            const st = await workspaces.status(ref);
            return {
              ok: false,
              reason: "unsaved_work",
              files: st.stat.files.length,
              additions: st.stat.ins,
              deletions: st.stat.del,
              appCommits: st.appCommits,
              options: ["commit", "discard"],
            };
          }
        } else if (p.decision === "discard" && !p.keepWork) {
          await actions.discardRef(space, current, ref, { confirm: true, by });
          discarded = true;
        }
        if (discarded) carry = false;
      }
    } else if (current?.checkoutPath && !current.workspaceId) {
      // A scratch folder has no git to hold its files, so it simply continues unless discarded.
      if (p.decision === "discard" && !p.keepWork) {
        await actions.discard(space, current.id, { confirm: true, by });
        discarded = true;
      } else carry = sameWorkspace;
    }

    const next = await withSpaceTx(tenantOf(space), async (db) => {
      // Re-read inside the transaction: the folder fields may have changed in a commit above.
      const from = current ? await getSession(db, current.id) : null;
      const created = await dbStartSegment(db, thread.id, {
        reason: p.reason,
        ...(p.summary !== undefined ? { summary: p.summary } : {}),
        ...(p.workspaceId !== undefined ? { workspaceId: p.workspaceId } : {}),
        ...(p.pin
          ? {
              harness: p.pin.harness,
              model: p.pin.model,
              pickedBy: p.pin.pickedBy as "owner" | "router" | "fallback" | "agent_default" | null,
              pickReason: p.pin.pickReason,
            }
          : {}),
      });
      if (!created) throw new EngineError("not_found", "That thread does not exist.");
      // The extra folders always come along: the question above is about the default folder only,
      // and their work is never lost to a segment change.
      if (from) await moveSessionWorkspaces(db, from.id, created.id);
      if (!carry && created.workspaceId) {
        // The new default was an extra folder of the last segment: its checkout, work included,
        // becomes the default one, so the folder is never there twice.
        const extra = await getSessionWorkspace(db, created.id, created.workspaceId);
        if (extra) {
          await deleteSessionWorkspace(db, created.id, created.workspaceId);
          if (extra.checkoutPath)
            return (
              (await updateSession(db, created.id, {
                slug: extra.slug,
                branch: extra.branch,
                baseSha: extra.baseSha,
                tipSha: extra.tipSha,
                checkoutPath: extra.checkoutPath,
                changes: extra.changes as SessionChanges,
              })) ?? created
            );
        }
      }
      if (!carry || !from?.checkoutPath) return created;
      const moved = await updateSession(db, created.id, {
        slug: from.slug,
        branch: from.branch,
        baseSha: from.baseSha,
        tipSha: from.tipSha,
        checkoutPath: from.checkoutPath,
        changes: from.changes as SessionChanges,
      });
      // One folder, one owner: the ended segment keeps its branch name for the record, not the path.
      await updateSession(db, from.id, { checkoutPath: null });
      return moved ?? created;
    });
    events.emit("session.changed", { spaceId: space.id, sessionId: next.id, threadId: thread.id });
    await presence.refresh(space, thread.id);
    return { ok: true, ref: refOf(thread.id, next), carried: carry && !!next.checkoutPath };
  }

  /** `/compact` by hand. Nothing said yet: nothing to summarise, the segment stays. */
  async function compactNow(
    space: SpaceRef,
    thread: Thread,
    by: { userId: string },
  ): Promise<CommandResult> {
    const { current, busy, said } = await inSpace(space, async (db) => {
      const s = thread.currentSessionId ? await getSession(db, thread.currentSessionId) : null;
      return {
        current: s,
        busy: s ? await getActiveRun(db, s.id) : null,
        said: s ? (await listSessionRuns(db, s.id)).length > 0 : false,
      };
    });
    if (busy) return { ok: false, reason: "busy", runId: busy.id };
    if (current && runs.isActive(current.id)) return { ok: false, reason: "busy", runId: null };
    if (!current) return nextSegment(space, thread, { reason: "new", by });
    if (!said) return { ok: true, ref: refOf(thread.id, current), carried: !!current.checkoutPath };
    // Shown as `compacting` at once; a message sent meanwhile waits for the new segment.
    const pending = deferred<void>();
    compacting.set(thread.id, pending);
    presence.setBusy(thread.id, true);
    await presence.refresh(space, thread.id);
    try {
      return (
        (await compactSegment(space, thread.id, current, by)) ?? {
          ok: false,
          reason: "busy",
          runId: null,
        }
      );
    } finally {
      compacting.delete(thread.id);
      presence.setBusy(thread.id, false);
      pending.resolve();
      await presence.refresh(space, thread.id);
    }
  }

  /**
   * A fresh conversation (/clear) starts in the agent's default folder as it is now (null:
   * scratch), not in the folder the last one used. Undefined: it already is there, or no agent.
   */
  async function freshFolder(space: SpaceRef, thread: Thread): Promise<string | null | undefined> {
    const agentId = thread.agentId;
    if (!agentId) return undefined;
    return inSpace(space, async (db) => {
      const agent = await getAgent(db, agentId);
      if (!agent || agent.deletedAt) return undefined;
      const current = thread.currentSessionId ? await getSession(db, thread.currentSessionId) : null;
      const want = agent.defaultWorkspaceId ?? null;
      if (want) {
        const ws = await getWorkspace(db, want);
        if (!ws || ws.archivedAt) return undefined;
      }
      return (current?.workspaceId ?? null) === want ? undefined : want;
    });
  }

  async function command(
    space: SpaceRef,
    threadId: string,
    cmd: ThreadCommand,
  ): Promise<CommandResult> {
    if (compacting.has(threadId)) return { ok: false, reason: "busy", runId: null };
    return locks.run(key(space, threadId), async () => {
      const thread = await threadOf(space, threadId);
      if (compacting.has(threadId)) return { ok: false, reason: "busy", runId: null };
      if (cmd.kind === "compact") return compactNow(space, thread, cmd.by);
      // A child chat keeps its copy: /clear carries the folder as a compaction does.
      if (thread.parentThreadId)
        return nextSegment(space, thread, { reason: cmd.kind, by: cmd.by, keepWork: true });
      const folder = await freshFolder(space, thread);
      const result = await nextSegment(space, thread, {
        reason: cmd.kind,
        by: cmd.by,
        ...(folder !== undefined ? { workspaceId: folder } : {}),
        ...(cmd.decision ? { decision: cmd.decision } : {}),
        ...(cmd.commitMessage !== undefined ? { commitMessage: cmd.commitMessage } : {}),
      });
      return result;
    });
  }

  // --- compaction ---------------------------------------------------------------------------

  /** Called by the runner just before a run's terminal event is written. Synchronous. */
  function beforeRunEnds(
    info: Parameters<NonNullable<Parameters<EngineRuns["setHooks"]>[0]["beforeEnd"]>>[0],
  ): void {
    const { threadId, harness, contextTokens, contextLimitTokens, chatBound, end } = info;
    if (!threadId || !harness || harness.capabilities.compaction !== "engine") return;
    if (end.endReason === "shutdown" || end.endReason === "restart") return;
    // Nearly full: as the harness reports it, or, for a resumed chat it cannot see into, past the
    // runner's bound.
    const full =
      chatBound ||
      (!!contextTokens &&
        !!contextLimitTokens &&
        contextTokens / contextLimitTokens >= config.compactAt);
    if (!full) return;
    if (compacting.has(threadId)) return;
    compacting.set(threadId, deferred<void>());
    presence.setBusy(threadId, true);
  }

  /** A new segment seeded with a summary of `session`, same folder and pick. Under the thread lock. */
  async function compactSegment(
    space: SpaceRef,
    threadId: string,
    session: Session,
    by?: { userId: string },
  ): Promise<CommandResult | null> {
    const { summary } = await runs.summarize(space, session.id);
    const thread = await threadOf(space, threadId);
    // Only if the segment is still the current one (a /new may have come first).
    if (thread.currentSessionId !== session.id) return null;
    const fresh = (await inSpace(space, (db) => getSession(db, session.id))) ?? session;
    return nextSegment(space, thread, {
      reason: "compact",
      summary,
      keepWork: true,
      ...(by ? { by } : {}),
      ...(fresh.harness
        ? {
            pin: {
              harness: fresh.harness,
              model: fresh.model,
              pickedBy: fresh.pickedBy,
              pickReason: fresh.pickReason,
            },
          }
        : {}),
    });
  }

  async function compact(space: SpaceRef, threadId: string, session: Session): Promise<void> {
    try {
      const result = await compactSegment(space, threadId, session);
      if (result && !result.ok)
        log.warn({ threadId, reason: result.reason }, "compaction could not open a segment");
    } catch (err) {
      log.error({ threadId, err: redactor.redactError(err) }, "compaction failed");
    }
  }

  /** After every run of a thread: compact if the context is nearly full, then start what was waiting. */
  async function afterRun(info: FinishedRun): Promise<void> {
    const { space, threadId, session } = info;
    if (!threadId) return;
    await locks.run(key(space, threadId), async () => {
      const pending = compacting.get(threadId);
      if (pending) {
        try {
          await compact(space, threadId, session);
        } finally {
          compacting.delete(threadId);
          presence.setBusy(threadId, false);
          pending.resolve();
          await presence.refresh(space, threadId);
        }
      }
      if (info.outcome.endReason === "shutdown") return;
      let next: SendResult | null = null;
      try {
        next = await startNext(space, threadId, (m) => liveQueued.has(m.id));
      } catch (err) {
        log.error({ threadId, err: redactor.redactError(err) }, "could not start a queued message");
      }
      if (next) return;
      // Started while the mutex is held, not awaited: each listener runs up to its first await
      // before the chat's next run can start.
      for (const fn of [...idleListeners])
        tasks.spawn(
          async () => fn(info),
          (err) =>
            log.error({ threadId, err: redactor.redactError(err) }, "an idle listener failed"),
        );
    });
  }

  // --- switching harness or model --------------------------------------------------------------

  /** Hand-over notes made for a switch that is waiting on the owner's unsaved-work answer. */
  const handOverNotes = new Map<string, { runs: number; note: string }>();
  /** Hand-over notes being made, by session: two switches at once ask the old agent once. */
  const handOverAsks = new Map<string, { runs: number; note: Promise<string | null> }>();

  /** The runner's hand-over note of `sessionId`. Never throws: a switch goes on without one. */
  async function handOverNote(
    space: SpaceRef,
    sessionId: string,
    o: { askMs?: number },
  ): Promise<string | null> {
    try {
      return await runs.handOver(space, sessionId, o);
    } catch (err) {
      log.warn({ sessionId, err: redactor.redactError(err) }, "could not write a hand-over note");
      return null;
    }
  }

  /**
   * The hand-over note for switching the thread's current segment to `pick`, made without the
   * thread's lock. Null when the switch would not open a segment (nothing ran, the same pick) or a
   * run is going (the switch is refused as busy). `runs`: how many runs the note has seen.
   */
  async function switchNote(
    space: SpaceRef,
    threadId: string,
    pick: { harness: string; model: string | null },
  ): Promise<{ sessionId: string; runs: number; note: string | null } | null> {
    const seen = await inSpace(space, async (db) => {
      const s = await getCurrentSegment(db, threadId);
      if (!s) return null;
      return {
        session: s,
        runs: (await listSessionRuns(db, s.id)).length,
        busy: (await getActiveRun(db, s.id)) !== null,
      };
    });
    if (!seen || seen.runs === 0 || seen.busy || runs.isActive(seen.session.id)) return null;
    const { session } = seen;
    if (session.harness === pick.harness && session.model === pick.model) return null;
    const kept = handOverNotes.get(session.id);
    if (kept?.runs === seen.runs)
      return { sessionId: session.id, runs: seen.runs, note: kept.note };
    const asking = handOverAsks.get(session.id);
    if (asking?.runs === seen.runs)
      return { sessionId: session.id, runs: seen.runs, note: await asking.note };
    const entry = {
      runs: seen.runs,
      note: handOverNote(space, session.id, {
        askMs: config.handOverAskMs ?? HANDOVER_ASK_TIMEOUT_MS,
      }),
    };
    handOverAsks.set(session.id, entry);
    try {
      return { sessionId: session.id, runs: seen.runs, note: await entry.note };
    } finally {
      if (handOverAsks.get(session.id) === entry) handOverAsks.delete(session.id);
    }
  }

  /** While a summary is being written every command is refused at once, not kept waiting for it. */
  const BUSY: CommandResult = { ok: false, reason: "busy", runId: null };

  runs.setHooks({ beforeEnd: beforeRunEnds });
  runs.onFinished(afterRun);

  // --- the kernel's entry points ------------------------------------------------------------

  async function startRun(
    space: SpaceRef,
    threadId: string,
    input: StartRunInput,
    internal: InternalStart = {},
  ): Promise<StartedRun> {
    // A summary in flight finishes first, so the run lands in the new segment.
    await compacting.get(threadId)?.promise;
    return locks.run(key(space, threadId), async () => {
      const thread = await threadOf(space, threadId);
      if (thread.kind === "agent" && thread.agentId !== input.agentId)
        throw new EngineError("invalid", "That thread belongs to another agent.");
      let segment = await inSpace(space, (db) => ensureCurrentSegment(db, threadId));
      if (thread.kind === "routine") {
        // A routine's thread has no agent of its own. A conversation belongs to one agent, so a
        // run by another agent gets a segment of its own.
        const last = (await inSpace(space, (db) => listSessionRuns(db, segment.id))).at(-1);
        if (last && last.agentId !== input.agentId) {
          const moved = await nextSegment(space, thread, { reason: "new", keepWork: true });
          if (!moved.ok) throw new EngineError("busy", "A run is already active in this thread.");
          segment = (await inSpace(space, (db) => getSession(db, moved.ref.sessionId))) ?? segment;
        }
      }
      return runs.startInSession(
        space,
        segment,
        {
          prompt: input.prompt,
          origin: input.origin,
          ...(input.harness ? { harness: input.harness } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        },
        { ...internal, agentId: input.agentId },
      );
    });
  }

  // --- many chats ---------------------------------------------------------------------------

  async function create(space: SpaceRef, agentId: string, o: ChatCreate = {}): Promise<ThreadRef> {
    const origin = o.origin ?? "owner";
    if ((origin === "channel") !== Boolean(o.originKey))
      throw new EngineError("invalid", "A conversation key is given for a chat a channel made, and only then.");
    if ((origin === "child") !== Boolean(o.parentThreadId))
      throw new EngineError("invalid", "A lead's chat is given for a child chat, and only then.");
    const title = (o.title ?? "").trim().slice(0, 120);
    const workspaceId = o.workspaceId;
    const thread = await withSpaceTx(tenantOf(space), async (db) => {
      const agent = await getAgent(db, agentId);
      if (!agent) throw new EngineError("not_found", "That agent does not exist.");
      if (agent.deletedAt) throw new EngineError("agent_deleted", "This agent was deleted.");
      if (agent.pausedAt) throw pausedError(agent.name);
      if (workspaceId) {
        const ws = await getWorkspace(db, workspaceId);
        if (!ws || ws.archivedAt)
          throw new EngineError("workspace_unavailable", "That workspace does not exist.");
      }
      if (o.parentThreadId) {
        const parent = await getThread(db, o.parentThreadId);
        if (!parent || parent.kind !== "agent")
          throw new EngineError("not_found", "That lead chat does not exist.");
      }
      const row = await createThread(db, {
        agentId,
        title,
        origin,
        originKey: o.originKey ?? null,
        parentThreadId: o.parentThreadId ?? null,
      });
      const segment = await ensureCurrentSegment(
        db,
        row.id,
        workspaceId !== undefined ? { workspaceId } : {},
      );
      return refOf(row.id, segment);
    });
    presence.changed(space, thread.threadId);
    return thread;
  }

  async function rename(space: SpaceRef, threadId: string, title: string): Promise<void> {
    const clean = title.trim();
    if (!clean || clean.length > 120)
      throw new EngineError("invalid", "A chat's title has 1 to 120 characters.");
    await locks.run(key(space, threadId), async () => {
      const thread = await threadOf(space, threadId);
      if (thread.kind !== "agent")
        throw new EngineError("not_a_chat", "A routine's thread is named after its routine.");
      if (thread.isDefault)
        throw new EngineError("default_chat", "The agent's main chat is named after the agent.");
      await inSpace(space, (db) => setThreadTitle(db, threadId, clean));
    });
    presence.changed(space, threadId);
  }

  async function archive(
    space: SpaceRef,
    threadId: string,
    o: { host?: boolean } = {},
  ): Promise<void> {
    if (compacting.has(threadId))
      throw new EngineError("busy", "This chat is being summarised. Try again in a moment.");
    const done = await locks.run(key(space, threadId), async () => {
      const thread = await threadOf(space, threadId);
      if (thread.archivedAt) return false;
      if (thread.kind !== "agent")
        throw new EngineError("not_a_chat", "A routine's thread cannot be archived.");
      if (thread.isDefault)
        throw new EngineError("default_chat", "The agent's main chat cannot be archived.");
      if (thread.parentThreadId && !o.host)
        throw new EngineError(
          "child_chat",
          "A child chat is closed by its lead: stop or merge it from the lead's chat.",
        );
      const { open, active, current } = await inSpace(space, async (db) => {
        const s = await getCurrentSegment(db, threadId);
        return {
          open: await listChildren(db, threadId, { open: true }),
          active: s ? await getActiveRun(db, s.id) : null,
          current: s,
        };
      });
      if (open.length > 0)
        throw new EngineError("lead_chat", "Stop or merge this chat's children first.");
      if (active || compacting.has(threadId) || (current && runs.isActive(current.id)))
        throw new EngineError("busy", "The agent is working in this chat. Stop it first.", {
          runId: active?.id ?? null,
        });
      await inSpace(space, (db) => setThreadArchived(db, threadId, true));
      return true;
    });
    if (done) presence.changed(space, threadId);
  }

  async function unarchive(space: SpaceRef, threadId: string): Promise<void> {
    const done = await locks.run(key(space, threadId), async () => {
      const thread = await threadOf(space, threadId);
      if (!thread.archivedAt) return false;
      if (thread.parentThreadId)
        throw new EngineError("child_chat", "A child chat is closed by its lead and stays archived.");
      const agentId = thread.agentId;
      const agent = agentId ? await inSpace(space, (db) => getAgent(db, agentId)) : null;
      if (thread.kind === "agent" && (!agent || agent.deletedAt))
        throw new EngineError("agent_deleted", "This agent was deleted. Its chat stays archived.");
      await inSpace(space, (db) => setThreadArchived(db, threadId, false));
      return true;
    });
    if (done) presence.changed(space, threadId);
  }

  return {
    async open(space, agentId) {
      const thread = await inSpace(space, (db) => getOrCreateDefaultThread(db, agentId));
      return currentRef(space, thread.id);
    },
    async openRoutine(space, automationId) {
      const thread = await inSpace(space, (db) => getOrCreateRoutineThread(db, automationId));
      return currentRef(space, thread.id);
    },
    create,
    rename,
    archive,
    unarchive,
    onIdle(fn) {
      idleListeners.add(fn);
      return { dispose: () => void idleListeners.delete(fn) };
    },
    send,
    command,
    changeWorkspace(space, threadId, workspaceId, o) {
      if (compacting.has(threadId)) return Promise.resolve(BUSY);
      return locks.run(key(space, threadId), async () => {
        const thread = await threadOf(space, threadId);
        if (thread.parentThreadId)
          throw new EngineError("child_chat", "A child chat keeps the folder it was started in.");
        if (compacting.has(threadId)) return { ok: false, reason: "busy", runId: null };
        const current = await inSpace(space, (db) => ensureCurrentSegment(db, threadId));
        if ((current.workspaceId ?? null) === workspaceId)
          return { ok: true, ref: refOf(threadId, current), carried: true };
        const untouched =
          !current.checkoutPath &&
          (await inSpace(space, (db) => listSessionRuns(db, current.id))).length === 0;
        if (untouched) {
          // Nothing has happened in this segment yet: it simply moves.
          const moved = await inSpace(space, (db) =>
            updateSession(db, current.id, { workspaceId }),
          );
          presence.changed(space, threadId);
          return { ok: true, ref: refOf(threadId, moved ?? current), carried: false };
        }
        return nextSegment(
          space,
          { ...thread, currentSessionId: current.id },
          {
            reason: "workspace_changed",
            workspaceId,
            by: o.by,
            ...(o.decision ? { decision: o.decision } : {}),
            ...(o.commitMessage !== undefined ? { commitMessage: o.commitMessage } : {}),
          },
        );
      });
    },
    async setModel(space, threadId, pick, o) {
      if (compacting.has(threadId)) return BUSY;
      // The pick is checked first: it reads nothing of the thread, and a refusal should not wait
      // for a hand-over note.
      await threadOf(space, threadId);
      const harness = deps.registry(space.id).harness(pick.harness);
      if (!harness)
        throw new EngineError(
          "harness_unavailable",
          `The harness "${pick.harness}" is not enabled in this space.`,
        );
      if (
        pick.model !== null &&
        !(await harness.models().catch(() => [])).some((m) => m.id === pick.model)
      )
        throw new EngineError(
          "harness_unavailable",
          `The harness "${pick.harness}" does not offer the model "${pick.model}".`,
        );
      const pin = { ...pick, pickedBy: "owner" as const, pickReason: "Picked by hand." };
      // Outside the thread's lock: asking the old agent can take up to `handOverAskMs`, and no
      // message or command of the thread waits on it meanwhile.
      const early = await switchNote(space, threadId, pick);
      return locks.run(key(space, threadId), async () => {
        const thread = await threadOf(space, threadId);
        if (compacting.has(threadId)) return { ok: false, reason: "busy", runId: null };
        const current = await inSpace(space, (db) => ensureCurrentSegment(db, threadId));
        const { ran, active } = await inSpace(space, async (db) => ({
          ran: (await listSessionRuns(db, current.id)).length,
          active: await getActiveRun(db, current.id),
        }));
        if (!ran) {
          const pinned = await inSpace(space, (db) => updateSession(db, current.id, pin));
          presence.changed(space, threadId);
          return { ok: true, ref: refOf(threadId, pinned ?? current), carried: true };
        }
        if (current.harness === pick.harness && current.model === pick.model)
          return { ok: true, ref: refOf(threadId, current), carried: true };
        // While a run is going the switch is refused here, before nextSegment: a run does not take
        // the thread lock to end, so nextSegment's own busy check could pass a moment later and
        // open the new segment with no note (review R1). A note made now would miss that run's
        // outcome anyway. The owner switches again once the run has ended.
        if (active !== null || runs.isActive(current.id)) {
          handOverNotes.delete(current.id);
          return { ok: false, reason: "busy", runId: active?.id ?? null };
        }
        // The note is for this segment as it is now, or it is made again from the record (no ask:
        // that is quick, and the lock is held). The new segment is created with it, so its first
        // run can never start without it.
        const fresh = early && early.sessionId === current.id && early.runs === ran;
        const summary = fresh ? early.note : await handOverNote(space, current.id, {});
        // Pinned after the first run (CHAT-6): another harness or model is another conversation.
        const result = await nextSegment(
          space,
          { ...thread, currentSessionId: current.id },
          {
            reason: "new",
            pin,
            by: o.by,
            ...(summary ? { summary } : {}),
            ...(o.decision ? { decision: o.decision } : {}),
            ...(o.commitMessage !== undefined ? { commitMessage: o.commitMessage } : {}),
          },
        );
        // Kept while the owner is asked about unsaved work, so the answer does not ask again. Only
        // then: after a busy refusal the run that was going ends without changing the run count,
        // and a kept note would skip its outcome.
        if (result.ok || result.reason !== "unsaved_work") handOverNotes.delete(current.id);
        else if (summary !== null) handOverNotes.set(current.id, { runs: ran, note: summary });
        return result;
      });
    },
    async startSegment(space, threadId, input) {
      await compacting.get(threadId)?.promise;
      return locks.run(key(space, threadId), async () => {
        const thread = await threadOf(space, threadId);
        const result = await nextSegment(space, thread, {
          reason: DB_REASON[input.reason],
          ...(input.summary !== undefined ? { summary: input.summary } : {}),
          ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
          // A compaction never loses work. The other reasons need the owner's decision, which this
          // entry point cannot carry: it refuses, and the caller uses `command` instead.
          ...(input.reason === "compact" ? { keepWork: true } : {}),
        });
        if (result.ok) return result.ref;
        if (result.reason === "busy")
          throw new EngineError("busy", "A run is in progress in this thread.", {
            runId: result.runId,
          });
        throw new EngineError(
          "unsaved_work",
          "This thread's folder has unsaved work. Commit or discard it first.",
          {
            files: result.files,
            additions: result.additions,
            deletions: result.deletions,
            appCommits: result.appCommits,
          },
        );
      });
    },
    startRun,
    async markRead(space, threadId) {
      await inSpace(space, (db) => markThreadRead(db, threadId));
      presence.changed(space, threadId);
    },
    queued: queuedIn,
    sendQueued(space, threadId, o = {}) {
      const only = o.messageId;
      return locks.run(key(space, threadId), () =>
        startNext(space, threadId, only ? (m) => m.id === only : () => true),
      );
    },
    removeQueued(space, threadId, messageId) {
      return locks.run(key(space, threadId), async () => {
        const mine = (await queuedIn(space, threadId)).some((m) => m.id === messageId);
        if (!mine) return false;
        const row = await inSpace(space, (db) =>
          settleQueuedMessage(db, messageId, { status: "cancelled" }),
        );
        liveQueued.delete(messageId);
        queuedOrigins.delete(messageId);
        presence.changed(space, threadId);
        return row !== null;
      });
    },
    isCompacting: (threadId) => compacting.has(threadId),
  };
}
