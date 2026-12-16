// Threads: a chat's messages. One starts a run in the current segment, or waits its turn while a
// run is going or the thread is being compacted; a waiting one starts when the thread is free.
import type { Origin, SpaceRef } from "@polvo/kernel";
import {
  appendMessage,
  ensureCurrentSegment,
  getActiveRun,
  getAgent,
  getCurrentSegment,
  getRunByIdempotencyKey,
  getSession,
  listQueuedMessages,
  listThreadSegments,
} from "@polvo/db";
import type { Message, Session, Thread } from "@polvo/db";

import { EngineError, pausedError } from "../core/errors.js";
import type { MessageAttachment } from "../runs/index.js";
import type { ThreadsCtx } from "./ctx.js";
import { key, refOf, threadOf } from "./ctx.js";
import { authorOf } from "./types.js";
import type { EngineThreads, SendResult } from "./types.js";

export type Outgoing = Parameters<EngineThreads["send"]>[2];

/** A repeat of a message that already started a run answers with that run. */
export async function alreadySent(
  space: SpaceRef,
  threadId: string,
  msg: Outgoing,
): Promise<SendResult | null> {
  if (!msg.idempotencyKey) return null;
  const k = msg.idempotencyKey;
  const run = await getRunByIdempotencyKey(space, k);
  const dup = run ? { run, session: await getSession(space, run.sessionId) } : null;
  if (!dup?.session) return null;
  return { kind: "started", ...refOf(threadId, dup.session), runId: dup.run.id, messageId: "" };
}

/** Stores a message that has to wait its turn. */
export async function enqueue(
  c: ThreadsCtx,
  space: SpaceRef,
  threadId: string,
  segment: Session,
  msg: Outgoing,
): Promise<SendResult> {
  const { message } = await appendMessage(space, {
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
  });
  c.state.liveQueued.add(message.id);
  c.state.queuedOrigins.set(message.id, msg.origin);
  c.presence.changed(space, threadId);
  return { kind: "queued", ...refOf(threadId, segment), messageId: message.id };
}

export async function agentThread(space: SpaceRef, threadId: string): Promise<Thread> {
  const thread = await threadOf(space, threadId);
  if (thread.kind !== "agent")
    throw new EngineError("not_a_chat", "A routine's thread cannot be written to.");
  if (thread.archivedAt) throw new EngineError("archived", "This chat is archived.");
  // A paused agent's chat takes no message, not even one to wait in line (the run start refuses too).
  const agentId = thread.agentId;
  const agent = agentId ? await getAgent(space, agentId) : null;
  if (agent?.pausedAt) throw pausedError(agent.name);
  return thread;
}

export async function send(
  c: ThreadsCtx,
  space: SpaceRef,
  threadId: string,
  msg: Outgoing,
): Promise<SendResult> {
  if (c.state.compacting.has(threadId)) {
    // A summary is being written and holds the thread. The message does not wait for it: it is
    // stored now, in order, and starts in the new segment as soon as that exists.
    await agentThread(space, threadId);
    const dup = await alreadySent(space, threadId, msg);
    if (dup) return dup;
    // A thread that is being compacted has a segment; if it somehow has none, take the slow path.
    const segment = await getCurrentSegment(space, threadId);
    if (segment) {
      const queued = await enqueue(c, space, threadId, segment, msg);
      // The summary may have finished in between, after it looked for waiting messages.
      if (!c.state.compacting.has(threadId)) void drain(c, space, threadId);
      return queued;
    }
  }
  return c.locks.run(key(space, threadId), async () => {
    await agentThread(space, threadId);
    const dup = await alreadySent(space, threadId, msg);
    if (dup) return dup;
    const s = await ensureCurrentSegment(space, threadId);
    const { segment, busy } = { segment: s, busy: await getActiveRun(space, s.id) };
    if (busy || c.state.compacting.has(threadId)) return enqueue(c, space, threadId, segment, msg);
    // A card rides on the message row: store it first (inside the mutex), and hand its id to
    // the runner, which then writes no message of its own. A retry finds the same row.
    let messageId: string | undefined;
    if (msg.card) {
      const card = msg.card;
      const { message } = await appendMessage(space, {
        sessionId: segment.id,
        author: authorOf(msg.origin),
        text: msg.text,
        attachments: msg.attachments ?? [],
        card,
        idempotencyKey: msg.idempotencyKey ? `run:${msg.idempotencyKey}` : null,
      });
      messageId = message.id;
    }
    const started = await c.runs.startInSession(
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

/** Waiting messages of the thread's recent segments, oldest first. A compaction leaves them one segment back. */
export async function queuedIn(space: SpaceRef, threadId: string): Promise<Message[]> {
  const segments = (await listThreadSegments(space, threadId)).slice(-4);
  const all: Message[] = [];
  for (const s of segments) all.push(...(await listQueuedMessages(space, s.id)));
  return all.sort((a, b) => a.seq - b.seq);
}

/** Starts the oldest waiting message in the current segment. Call under the thread's mutex. */
export async function startNext(
  c: ThreadsCtx,
  space: SpaceRef,
  threadId: string,
  only: (m: Message) => boolean,
): Promise<SendResult | null> {
  const next = (await queuedIn(space, threadId)).find(only);
  if (!next) return null;
  const rt = await c.spaces.resolve(space);
  const s = await ensureCurrentSegment(space, threadId);
  const { segment, busy } = { segment: s, busy: await getActiveRun(space, s.id) };
  if (busy || c.state.compacting.has(threadId)) return null;
  // After a restart the origin is rebuilt from the row. A host message (author `system`) stays
  // a host message: it must not become the owner's.
  const origin: Origin =
    c.state.queuedOrigins.get(next.id) ??
    (next.authorKind === "channel" && next.authorRef
      ? { kind: "channel", channelId: next.authorRef, conversationKey: "" }
      : next.authorKind === "system"
        ? { kind: "delegation", parentRunId: next.authorRef ?? "" }
        : { kind: "owner", userId: next.authorRef ?? rt.owner.userId });
  const attachments = (
    Array.isArray(next.attachments) ? next.attachments : []
  ) as MessageAttachment[];
  const started = await c.runs.startInSession(
    space,
    segment,
    { prompt: next.text, origin },
    { queuedMessageId: next.id, ...(attachments.length ? { attachments } : {}) },
  );
  c.state.liveQueued.delete(next.id);
  c.state.queuedOrigins.delete(next.id);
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
export function drain(c: ThreadsCtx, space: SpaceRef, threadId: string): Promise<void> {
  return c.locks.run(key(space, threadId), async () => {
    try {
      await startNext(c, space, threadId, (m) => c.state.liveQueued.has(m.id));
    } catch (err) {
      c.log.error({ threadId, err }, "could not start a queued message");
    }
  });
}
