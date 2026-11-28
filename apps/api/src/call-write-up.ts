// The hang-up's writing (voice calls plan §7, "Hang-up"), once per call, on every way a call ends
// (the owner's hang-up, the reaper, the agent deleted, the plugin switched off, shutdown), and at
// start-up for any call the last process never wrote up (a crash, or a write-up that failed):
//
//   1. The plugin settles the call (`hangUp`): the turn in flight has stopped and every line is
//      stored in the call session.
//   2. A call nobody spoke in (hung up while connecting) leaves nothing: its session is deleted.
//   3. Otherwise the transcript (every line with its time and speaker, then the work started in the
//      call with its result, or "still running") is posted in the agent's chat, from the agent: the
//      chat the call was placed from, else the agent's main chat, as "Call transcript: ..." with a
//      `call` card. The engine carries it to the agent's next turn in that chat
//      (`engine/src/runs/carried.ts`).
//   4. Then the same transcript is the call session's last message, from the agent, as a delegated
//      child's report is; and the session ends. That message is the marker that the write-up is
//      done: it is written last, so a write-up that failed anywhere before it is done again at
//      start-up.
//
// Each post has its own idempotency key, so a second hang-up (or a retry) writes nothing twice. Everything the
// write-up needs is in the database: the lines are the call session's messages, the work its child
// sessions with their latest run, and the chat it was placed from rides in the session's origin
// (`{ kind: "owner", userId, threadId }`, set by `Sessions.createCall`). So the routes' memory of a
// live call is not needed for it, and `writeUpLeftCalls` does the same after a restart.
//
// Host code, not a module: the calls routes and start-up (`compose.ts`) both call it.
import { getAgent, getCurrentSegment, getThread, type CallDetail, type Session } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import type { CallCard } from "@polvo/shared";
import { z } from "zod";

import type { ApiDeps } from "./deps.js";
import {
  CALL_TRANSCRIPT_KEY,
  callCardKey,
  callDurationMs,
  callLinesOf,
  callTasksOf,
  callTranscriptKey,
} from "./dto/calls.js";

/** What the write-up uses of the API's dependencies. */
type WriteUpDeps = Pick<ApiDeps, "engine" | "log">;

/**
 * How far back start-up looks for calls never written up. A write-up fails only with the process
 * or the database; a call older than this is left as it is.
 */
export const LEFT_CALLS_DAYS = 7;

/** The longest result of one piece of work in the transcript; the rest is cut. */
export const MAX_TASK_RESULT_CHARS = 600;

/** The chat message's lead-in; the engine leaves it out when it carries the transcript. */
export const CALL_TRANSCRIPT_LEAD = "Call transcript:";

/** A call the hang-up writes up: which, where it came from, and who placed it. */
export interface EndedCall {
  space: SpaceRef;
  callId: string;
  agentId: string;
  userId: string;
  /** The chat the call was placed from (`POST /api/calls` `threadId`), or null. */
  threadId: string | null;
}

/** What the hang-up did: nothing to say (the session was deleted), or posted. */
export type HangUpResult = { kind: "empty" } | { kind: "posted"; chatMessageId: string | null };

/** `[m:ss]` from the start of the call (`[h:mm:ss]` past an hour). */
export function elapsedLabel(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `[${h}:${String(m).padStart(2, "0")}:${s}]` : `[${m}:${s}]`;
}

/** "4 min 12 s", "45 s", "1 h 3 min". */
export function durationLabel(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return `${m} min ${s} s`;
  return `${s} s`;
}

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * The transcript as text: a heading line, one line per thing said (`[m:ss] Who: words`), then the
 * work started in the call, one line each with its result or "still running". Null when nobody
 * said anything.
 */
export function transcriptText(
  d: CallDetail,
  o: { agentName: string; timezone: string; now: Date },
): string | null {
  const lines = callLinesOf(d);
  if (lines.length === 0) return null;
  const start = d.session.createdAt.getTime();
  const when = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: o.timezone,
  }).format(d.session.createdAt);
  const out = [`Voice call with ${o.agentName}, ${when}, ${durationLabel(callDurationMs(d, o.now))}.`];
  for (const l of lines)
    out.push(
      `${elapsedLabel(l.createdAt.getTime() - start)} ${l.speaker === "owner" ? "Owner" : o.agentName}: ${flat(l.text)}`,
    );
  const tasks = callTasksOf(d);
  if (tasks.length > 0) {
    out.push("Work started in the call:");
    for (const t of tasks) {
      const result = flat(t.result);
      const clipped =
        result.length > MAX_TASK_RESULT_CHARS ? `${result.slice(0, MAX_TASK_RESULT_CHARS - 1)}…` : result;
      const said =
        t.state === "running" ? "still running." : t.state === "done" ? "done." : "failed.";
      out.push(`- ${flat(t.title)}: ${said}${clipped && t.state !== "running" ? ` ${clipped}` : ""}`);
    }
  }
  return out.join("\n");
}

/** The `call` card of the chat message. */
export function callCardFor(d: CallDetail, now: Date): CallCard {
  return {
    kind: "call",
    callSessionId: d.session.id,
    startedAt: d.session.createdAt.toISOString(),
    durationMs: callDurationMs(d, now),
    tasks: callTasksOf(d).map(({ title, state, sessionId }) => ({ title, state, sessionId })),
    carried: false,
  };
}

/**
 * The session of the chat to post in: the call's own chat when it can take it, else the main one.
 * Null only for a deleted agent; a failed read throws.
 */
async function chatSessionOf(deps: WriteUpDeps, e: EndedCall): Promise<string | null> {
  if (e.threadId) {
    const thread = await getThread(e.space, e.threadId);
    if (thread && thread.agentId === e.agentId && !thread.archivedAt) {
      const segment = await getCurrentSegment(e.space, thread.id);
      if (segment) return segment.id;
    }
  }
  const agent = await getAgent(e.space, e.agentId);
  if (!agent || agent.deletedAt) return null;
  return (await deps.engine.sessions.agentThread(e.space, e.agentId)).sessionId;
}

/**
 * Writes the call up, once: the transcript in the agent's chat, then in the call session, then ends
 * the session; or deletes the session of a call nobody spoke in. Call after the plugin settled it.
 * Throws on a failure part way; the next start-up does the rest.
 */
export async function writeUpCall(deps: WriteUpDeps, e: EndedCall, now: Date): Promise<HangUpResult> {
  const { sessions } = deps.engine;
  const d = await sessions.getCall(e.space, e.callId);
  if (!d) return { kind: "empty" };
  const agentName = (await getAgent(e.space, e.agentId))?.name ?? "The agent";
  const text = transcriptText(d, { agentName, timezone: e.space.timezone, now });
  if (text === null) {
    try {
      await sessions.deleteCall(e.space, e.callId, { by: { userId: e.userId } });
    } catch (err) {
      // Work of the call is going (it cannot be, with nothing said): the session is ended instead.
      deps.log.warn({ err, callId: e.callId }, "calls: could not delete a call nobody spoke in; ended it instead");
      await sessions.endCall(e.space, e.callId);
    }
    return { kind: "empty" };
  }
  const author = { kind: "agent" as const, agentId: e.agentId };
  // The card first, the call session's transcript last: the transcript is the marker that the
  // write-up is done (`writeUpLeftCalls` selects calls without it), so a failure in between is
  // retried at the next start, and the card's key makes the repeat return the row already posted.
  // A failed lookup of the chat throws for the same reason; only a deleted agent has no chat.
  const chat = await chatSessionOf(deps, e);
  const posted = chat
    ? await sessions.post(e.space, chat, {
        author,
        text: `${CALL_TRANSCRIPT_LEAD} ${text}`,
        card: callCardFor(d, now),
        idempotencyKey: callCardKey(e.callId),
      })
    : null;
  await sessions.post(e.space, e.callId, { author, text, idempotencyKey: callTranscriptKey(e.callId) });
  await sessions.endCall(e.space, e.callId);
  return { kind: "posted", chatMessageId: posted?.messageId ?? null };
}

const callOrigin = z.object({ userId: z.string(), threadId: z.string().nullish() });

/**
 * Who placed a call and the chat it came from, as the call session's origin keeps them. Null when
 * the origin names no owner. A call from before the chat was kept there has no `threadId`: its
 * write-up goes to the agent's main chat.
 */
export function callOriginOf(session: Pick<Session, "originRef">): { userId: string; threadId: string | null } | null {
  const parsed = callOrigin.safeParse(session.originRef);
  return parsed.success ? { userId: parsed.data.userId, threadId: parsed.data.threadId ?? null } : null;
}

/**
 * At start-up, before any request: no call outlives the process. A call session left open was cut
 * off; it ends at its last line. Then every call without its transcript message (open until now,
 * or ended while its write-up failed at any point, since that message is written last) is written
 * up as a hang-up would: the card in the chat it came from (else the agent's main chat) and the
 * transcript in the call, or the session deleted when nobody spoke. Only calls active in the last
 * LEFT_CALLS_DAYS days are looked at, so each start stays cheap. The keys make it safe to run
 * again. Answers how many it wrote up or deleted.
 */
export async function writeUpLeftCalls(deps: WriteUpDeps, space: SpaceRef): Promise<number> {
  const { sessions } = deps.engine;
  await sessions.endOpenCalls(space);
  let done = 0;
  const activeSince = new Date(Date.now() - LEFT_CALLS_DAYS * 24 * 60 * 60 * 1000);
  for (const s of await sessions.callsWithout(space, { ...CALL_TRANSCRIPT_KEY, activeSince })) {
    const origin = callOriginOf(s);
    if (!s.agentId || !origin) {
      deps.log.warn({ spaceId: space.id, callId: s.id }, "calls: a call left from before the restart names no agent or owner; left as it is");
      continue;
    }
    try {
      const e: EndedCall = { space, callId: s.id, agentId: s.agentId, userId: origin.userId, threadId: origin.threadId };
      await writeUpCall(deps, e, s.endedAt ?? s.lastActivityAt);
      done += 1;
    } catch (err) {
      deps.log.warn({ err, spaceId: space.id, callId: s.id }, "calls: could not write up a call left from before the restart; the next start tries again");
    }
  }
  return done;
}
