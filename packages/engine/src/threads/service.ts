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
//                          the runner's bound (CHAT_RUNS_BOUND)
//
// Everything that changes a thread runs under that thread's mutex, in arrival order.
//
// The service is split by concern (health design 6.4): this file builds the context (`ctx.ts`),
// wires the modules' cross-calls (`c.ops`) and returns the public object.
//
//   types.ts      public types and constants      messages.ts   send, queue, drain
//   segments.ts   next segment, /clear, /compact  compaction.ts compaction by the engine
//   handover.ts   harness or model switch, runs   chats.ts      create, rename, archive, delete
//                                                               (a chat, or a voice call)
import type { SpaceRef, ThreadRef } from "@polvo/kernel";
import {
  ensureCurrentSegment,
  getActiveRun,
  getCurrentSegment,
  getOrCreateDefaultThread,
  getOrCreateRoutineThread,
  listSessionRuns,
  markThreadRead,
  settleQueuedMessage,
  updateSession,
} from "@polvo/db";
import { KeyedMutex } from "@polvo/workspaces";

import { EngineError } from "../core/errors.js";
import { Tasks } from "../core/util.js";
import { archive, create, remove, removeCall, rename, unarchive } from "./chats.js";
import { afterRun, beforeRunEnds, compactSegment } from "./compaction.js";
import type { ThreadsCtx, ThreadsOps } from "./ctx.js";
import { key, refOf, threadOf } from "./ctx.js";
import { handOverNote, segmentNote, startRun, switchNote } from "./handover.js";
import { applyPick, checkModel } from "./pick.js";
import { workspaceOf } from "./view.js";
import { queuedIn, send, startNext } from "./messages.js";
import { command, nextSegment } from "./segments.js";
import { DB_REASON } from "./types.js";
import type { CommandResult, EngineThreads, ThreadsDeps } from "./types.js";

export { HANDOVER_ASK_TIMEOUT_MS } from "./types.js";
export type {
  ChatCreate,
  CommandResult,
  EngineThreads,
  SendResult,
  FolderPick,
  ThreadCommand,
  ThreadPick,
  ThreadsDeps,
  WorkDecision,
} from "./types.js";

/** While a summary is being written every command is refused at once, not kept waiting for it. */
const BUSY: CommandResult = { ok: false, reason: "busy", runId: null };

export function createThreads(t: ThreadsDeps): EngineThreads {
  const { deps, spaces, runs, actions, presence } = t;
  const { config, redactor, workspaces, events } = deps;
  const ops = {} as ThreadsOps;
  const c: ThreadsCtx = {
    deps,
    spaces,
    runs,
    actions,
    presence,
    audit: t.audit ?? null,
    extensions: t.extensions ?? (() => []),
    config,
    redactor,
    workspaces,
    events,
    log: deps.log.child({ area: "threads" }),
    locks: new KeyedMutex(),
    tasks: t.tasks ?? new Tasks(),
    idleListeners: new Set(),
    state: {
      compacting: new Map(),
      liveQueued: new Set(),
      queuedOrigins: new Map(),
      handOverNotes: new Map(),
      handOverAsks: new Map(),
    },
    ops,
  };
  Object.assign(ops, {
    nextSegment: (space, thread, p) => nextSegment(c, space, thread, p),
    compactSegment: (space, threadId, session, by, fallback) =>
      compactSegment(c, space, threadId, session, { by, fallback }),
    startNext: (space, threadId, only) => startNext(c, space, threadId, only),
  } satisfies ThreadsOps);

  /**
   * The thread's open segment, created if this is its first use. Creating one is a read followed
   * by a write in `@polvo/db`, so two callers at once would each open a segment: it happens under
   * the thread's mutex, like everything else that changes a thread.
   */
  async function currentRef(space: SpaceRef, threadId: string): Promise<ThreadRef> {
    const open = await getCurrentSegment(space, threadId);
    if (open) return refOf(threadId, open);
    return c.locks.run(key(space, threadId), async () =>
      refOf(threadId, await ensureCurrentSegment(space, threadId)),
    );
  }

  runs.setHooks({ beforeEnd: (info) => beforeRunEnds(c, info) });
  runs.onFinished((info) => afterRun(c, info));

  return {
    async open(space, agentId) {
      const thread = await getOrCreateDefaultThread(space, agentId);
      return currentRef(space, thread.id);
    },
    async openRoutine(space, automationId) {
      const thread = await getOrCreateRoutineThread(space, automationId);
      return currentRef(space, thread.id);
    },
    create: (space, agentId, o) => create(c, space, agentId, o),
    rename: (space, threadId, title) => rename(c, space, threadId, title),
    archive: (space, threadId, o) => archive(c, space, threadId, o),
    unarchive: (space, threadId) => unarchive(c, space, threadId),
    delete: (space, threadId, o) => remove(c, space, threadId, o),
    deleteCall: (space, sessionId, o) => removeCall(c, space, sessionId, o),
    onIdle(fn) {
      c.idleListeners.add(fn);
      return { dispose: () => void c.idleListeners.delete(fn) };
    },
    send: (space, threadId, msg) => send(c, space, threadId, msg),
    command: (space, threadId, cmd) => command(c, space, threadId, cmd),
    async changeWorkspace(space, threadId, workspaceId, o) {
      if (c.state.compacting.has(threadId)) return BUSY;
      // Another start folder continues from a hand-over note, as a harness switch does; asked
      // outside the lock (it can take a while), made again from the record when stale.
      const open = await getCurrentSegment(space, threadId);
      const early =
        open && (open.workspaceId ?? null) !== workspaceId
          ? await segmentNote(c, space, threadId)
          : null;
      return c.locks.run(key(space, threadId), async () => {
        const thread = await threadOf(space, threadId);
        if (thread.parentThreadId)
          throw new EngineError("child_chat", "A child chat keeps the folder it was started in.");
        if (c.state.compacting.has(threadId)) return { ok: false, reason: "busy", runId: null };
        const current = await ensureCurrentSegment(space, threadId);
        if ((current.workspaceId ?? null) === workspaceId)
          return { ok: true, ref: refOf(threadId, current), carried: true };
        const untouched =
          !current.checkoutPath && (await listSessionRuns(space, current.id)).length === 0;
        if (untouched) {
          // Nothing has happened in this segment yet: it simply moves.
          const moved = await updateSession(space, current.id, { workspaceId });
          c.presence.changed(space, threadId);
          return { ok: true, ref: refOf(threadId, moved ?? current), carried: false };
        }
        const ran = (await listSessionRuns(space, current.id)).length;
        const fresh = early && early.sessionId === current.id && early.runs === ran;
        // Nothing said here yet: the note this segment began with is still the one to hand on.
        const summary =
          ran === 0
            ? current.summary
            : fresh
              ? early.note
              : await handOverNote(c, space, current.id, {});
        const result = await nextSegment(
          c,
          space,
          { ...thread, currentSessionId: current.id },
          {
            reason: "workspace_changed",
            workspaceId,
            by: o.by,
            ...(summary ? { summary } : {}),
            ...(o.decision ? { decision: o.decision } : {}),
            ...(o.commitMessage !== undefined ? { commitMessage: o.commitMessage } : {}),
          },
        );
        if (result.ok || result.reason !== "unsaved_work") c.state.handOverNotes.delete(current.id);
        else if (summary !== null)
          c.state.handOverNotes.set(current.id, { runs: ran, note: summary });
        return result;
      });
    },
    applyPick: (space, threadId, pick, o) => applyPick(c, space, threadId, pick, o),
    setFolders: (space, threadId, folders, o) => applyPick(c, space, threadId, { folders }, o),
    workspace: (space, threadId) => workspaceOf(c, space, threadId),
    async setModel(space, threadId, pick, o) {
      if (c.state.compacting.has(threadId)) return BUSY;
      // The pick is checked first: it reads nothing of the thread, and a refusal should not wait
      // for a hand-over note.
      await threadOf(space, threadId);
      await checkModel(c, space, pick);
      const pin = { ...pick, pickedBy: "owner" as const, pickReason: "Picked by hand." };
      // Outside the thread's lock: asking the old agent can take up to `handOverAskMs`, and no
      // message or command of the thread waits on it meanwhile.
      const early = await switchNote(c, space, threadId, pick);
      return c.locks.run(key(space, threadId), async () => {
        const thread = await threadOf(space, threadId);
        if (c.state.compacting.has(threadId)) return { ok: false, reason: "busy", runId: null };
        const current = await ensureCurrentSegment(space, threadId);
        const { ran, active } = {
          ran: (await listSessionRuns(space, current.id)).length,
          active: await getActiveRun(space, current.id),
        };
        if (!ran) {
          const pinned = await updateSession(space, current.id, pin);
          c.presence.changed(space, threadId);
          return { ok: true, ref: refOf(threadId, pinned ?? current), carried: true };
        }
        if (current.harness === pick.harness && current.model === pick.model)
          return { ok: true, ref: refOf(threadId, current), carried: true };
        // While a run is going the switch is refused here, before nextSegment: a run does not take
        // the thread lock to end, so nextSegment's own busy check could pass a moment later and
        // open the new segment with no note (review R1). A note made now would miss that run's
        // outcome anyway. The owner switches again once the run has ended.
        if (active !== null || c.runs.isActive(current.id)) {
          c.state.handOverNotes.delete(current.id);
          return { ok: false, reason: "busy", runId: active?.id ?? null };
        }
        // The note is for this segment as it is now, or it is made again from the record (no ask:
        // that is quick, and the lock is held). The new segment is created with it, so its first
        // run can never start without it.
        const fresh = early && early.sessionId === current.id && early.runs === ran;
        const summary = fresh ? early.note : await handOverNote(c, space, current.id, {});
        // Pinned after the first run (CHAT-6): another harness or model is another conversation.
        const result = await nextSegment(
          c,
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
        if (result.ok || result.reason !== "unsaved_work") c.state.handOverNotes.delete(current.id);
        else if (summary !== null)
          c.state.handOverNotes.set(current.id, { runs: ran, note: summary });
        return result;
      });
    },
    async startSegment(space, threadId, input) {
      await c.state.compacting.get(threadId)?.promise;
      return c.locks.run(key(space, threadId), async () => {
        const thread = await threadOf(space, threadId);
        const result = await nextSegment(c, space, thread, {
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
    startRun: (space, threadId, input, internal) => startRun(c, space, threadId, input, internal),
    async markRead(space, threadId) {
      await markThreadRead(space, threadId);
      c.presence.changed(space, threadId);
    },
    queued: queuedIn,
    sendQueued(space, threadId, o = {}) {
      const only = o.messageId;
      return c.locks.run(key(space, threadId), () =>
        startNext(c, space, threadId, only ? (m) => m.id === only : () => true),
      );
    },
    removeQueued(space, threadId, messageId) {
      return c.locks.run(key(space, threadId), async () => {
        const mine = (await queuedIn(space, threadId)).some((m) => m.id === messageId);
        if (!mine) return false;
        const row = await settleQueuedMessage(space, messageId, { status: "cancelled" });
        c.state.liveQueued.delete(messageId);
        c.state.queuedOrigins.delete(messageId);
        c.presence.changed(space, threadId);
        return row !== null;
      });
    },
    isCompacting: (threadId) => c.state.compacting.has(threadId),
  };
}
