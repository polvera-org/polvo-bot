// The hang-up's writing (voice calls plan §7, "Hang-up"), once per call, on every way a call ends
// (the owner's hang-up, the reaper, the agent deleted, the plugin switched off, shutdown), and at
// start-up for any call the last process never wrote up (a crash, or a write-up that failed):
//
//   1. The plugin settles the call (`hangUp`): the turn in flight has stopped and every line is
//      stored in the call session.
//   2. A call nobody spoke in (hung up while connecting) leaves nothing: its session is deleted.
//   3. Otherwise the transcript is written (every line with its time and speaker, then the work
//      started in the call with its result, or "still running", or "stopped when the call ended,
//      not finished" for work the call's end stopped), and the voice model summarises it
//      for the agent (`call-summary.ts`; a short call is not summarised, and a summary that fails or
//      takes too long is skipped). The summary is stored on the call session (`sessions.summary`)
//      first: a call that has one is not summarised again.
//   4. The transcript is posted in the agent's chat, from the agent: the chat the call was placed
//      from, else the agent's main chat, as "Call transcript: ..." with a `call` card that holds the
//      summary. The engine carries the summary (else the transcript) to the agent's next turn in
//      that chat (`engine/src/runs/carried.ts`).
//   5. Then the same transcript is the call session's last message, from the agent, as a delegated
//      child's report is; and the session ends. That message is the marker that the write-up is
//      done: it is written last, so a write-up that failed anywhere before it is done again at
//      start-up.
//
// Each post has its own idempotency key, so a second hang-up (or a retry) writes nothing twice. Everything the
// write-up needs is in the database: the lines are the call session's messages, the work its child
// sessions with their latest run, and the chat it was placed from rides in the session's origin
// (`{ kind: "owner", userId, threadId }`, set by `Sessions.createCall`). So the routes' memory of a
// live call is not needed for it, and `callsLeft` with `writeUpCalls` do the same after a restart.
//
// The summary holds the write-up for at most CALL_SUMMARY_TIMEOUT_MS: the card waits for it, so it
// is posted once and whole. The web app's chat holds a message sent meanwhile until the hang-up's
// answer (at most 25 s), so the agent reads the card first.
//
// Host code, not a module: the calls routes and start-up (`compose.ts`) both call it.
import { isRecord } from "@polvo/base";
import { getAgent, getCurrentSegment, getPluginState, getThread, updateSession, type CallDetail, type Session } from "@polvo/db";
import { FastModel, type SpaceRef } from "@polvo/kernel";
import type { CallCard } from "@polvo/shared";
import { z } from "zod";

import { CALL_SUMMARY_MIN_CHARS, summariseCall } from "./call-summary.js";
import type { ApiDeps } from "./deps.js";
import {
  CALL_TRANSCRIPT_KEY,
  callCardKey,
  callDurationMs,
  callLinesOf,
  callTasksOf,
  callTranscriptKey,
} from "./dto/calls.js";
import { ELEVENLABS_PLUGIN_ID, voiceModelSettings } from "./plugins/registry.js";

/** What the write-up uses of the API's dependencies. */
type WriteUpDeps = Pick<ApiDeps, "engine" | "log" | "kernel" | "redactor">;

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

/** What the transcript says of a piece of work stopped because the call ended. */
export const STOPPED_AT_END = "stopped when the call ended, not finished.";

/**
 * Whether the call's end stopped this work: its run was cancelled with reason `parent` (the call
 * session is its parent), or the hang-up asked it to stop (`stopped`) and it was still ending.
 */
const stoppedAtEnd = (t: { state: string; endReason: string | null; sessionId: string }, stopped: ReadonlySet<string>) =>
  (t.state === "stopped" && t.endReason === "parent") || (t.state === "running" && stopped.has(t.sessionId));

/**
 * The transcript as text: a heading line, one line per thing said (`[m:ss] Who: words`), then the
 * work started in the call, one line each with its result, "still running", or that the call's end
 * stopped it. `stopped`: the child sessions the hang-up asked to stop. Null when nobody said
 * anything.
 */
export function transcriptText(
  d: CallDetail,
  o: { agentName: string; timezone: string; now: Date; stopped?: ReadonlySet<string> },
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
  const stopped = o.stopped ?? new Set<string>();
  if (tasks.length > 0) {
    out.push("Work started in the call:");
    for (const t of tasks) {
      const result = flat(t.result);
      const clipped =
        result.length > MAX_TASK_RESULT_CHARS ? `${result.slice(0, MAX_TASK_RESULT_CHARS - 1)}…` : result;
      const atEnd = stoppedAtEnd(t, stopped);
      const said = atEnd
        ? STOPPED_AT_END
        : t.state === "running"
          ? "still running."
          : t.state === "done"
            ? "done."
            : t.state === "stopped"
              ? "stopped before it finished."
              : "failed.";
      out.push(`- ${flat(t.title)}: ${said}${clipped && t.state !== "running" ? ` ${clipped}` : ""}`);
    }
  }
  return out.join("\n");
}

/**
 * The `call` card of the chat message, with the call's summary when it has one. Work the hang-up
 * asked to stop (`stopped`) and still ending is on it as stopped.
 */
export function callCardFor(
  d: CallDetail,
  now: Date,
  summary: string | null = null,
  stopped: ReadonlySet<string> = new Set(),
): CallCard {
  return {
    kind: "call",
    callSessionId: d.session.id,
    startedAt: d.session.createdAt.toISOString(),
    durationMs: callDurationMs(d, now),
    tasks: callTasksOf(d).map(({ title, state, sessionId }) => ({
      title,
      state: state === "running" && stopped.has(sessionId) ? "stopped" : state,
      sessionId,
    })),
    carried: false,
    ...(summary ? { summary } : {}),
  };
}

/**
 * The call's summary for its agent: the one stored on the call session (a write-up that stopped
 * after it), else the voice model's, stored there now. Null for a short call, without the fast
 * model, or when the summary failed: the agent then gets the transcript. Throws only when the
 * summary could not be stored.
 */
async function summaryOf(deps: WriteUpDeps, e: EndedCall, d: CallDetail, transcript: string): Promise<string | null> {
  const kept = d.session.summary?.trim();
  if (kept) return kept;
  if (transcript.length < CALL_SUMMARY_MIN_CHARS) return null;
  const fastModel = deps.kernel.services.maybe(FastModel);
  if (!fastModel) return null;
  // The talker's model, from the Voice calls plugin's settings (its default when they cannot be read).
  const config = await getPluginState(e.space, ELEVENLABS_PLUGIN_ID).then(
    (state) => (isRecord(state?.config) ? state.config : {}),
    (err: unknown) => {
      deps.log.warn({ err, callId: e.callId }, "calls: the Voice calls plugin's settings could not be read; summarising with its default model");
      return {};
    },
  );
  const settings = voiceModelSettings(config);
  const written = await summariseCall({
    fastModel,
    space: e.space,
    agentId: e.agentId,
    callId: e.callId,
    transcript,
    model: { model: settings.model, fallbackModel: settings.fallbackModel },
    log: deps.log,
  });
  if (!written) return null;
  // Written from the transcript, which was redacted as it was stored; redacted again all the same.
  const summary = deps.redactor.redact(written);
  await updateSession(e.space, e.callId, { summary });
  return summary;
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
 * Writes the call up, once: the summary on the call session, the transcript and the summary in the
 * agent's chat, then the transcript in the call session, then ends the session; or deletes the
 * session of a call nobody spoke in. Call after the plugin settled it. Throws on a failure part way;
 * the next start-up does the rest. `summarise: false` (shutting down) writes it up without asking
 * for a summary; the agent then gets the transcript. `stopped`: the child sessions of the work the
 * call's end asked to stop (the plugin's `hangUp`), said as stopped even while their runs end.
 */
export async function writeUpCall(
  deps: WriteUpDeps,
  e: EndedCall,
  now: Date,
  o: { summarise?: boolean; stopped?: readonly string[] } = {},
): Promise<HangUpResult> {
  const { sessions } = deps.engine;
  const d = await sessions.getCall(e.space, e.callId);
  if (!d) return { kind: "empty" };
  const agentName = (await getAgent(e.space, e.agentId))?.name ?? "The agent";
  const stopped = new Set(o.stopped ?? []);
  const text = transcriptText(d, { agentName, timezone: e.space.timezone, now, stopped });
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
  // A failed lookup of the chat throws for the same reason; only a deleted agent has no chat, and
  // its call is not summarised: there is nobody to read it.
  const chat = await chatSessionOf(deps, e);
  const summary = chat && o.summarise !== false ? await summaryOf(deps, e, d, text) : null;
  const posted = chat
    ? await sessions.post(e.space, chat, {
        author,
        text: `${CALL_TRANSCRIPT_LEAD} ${text}`,
        card: callCardFor(d, now, summary, stopped),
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

/** A call a restart cut off, or whose write-up stopped part way, and when it ended. */
export interface LeftCall {
  call: EndedCall;
  endedAt: Date;
}

/**
 * At start-up, before any request: no call outlives the process. A call session left open was cut
 * off; it ends at its last line. Answers every call without its transcript message (open until
 * now, or ended while its write-up failed at any point, since that message is written last), for
 * `writeUpCalls`. Only calls active in the last LEFT_CALLS_DAYS days are looked at, so each start
 * stays cheap. Read before the server listens, so a call started after that is never among them.
 */
export async function callsLeft(deps: WriteUpDeps, space: SpaceRef): Promise<LeftCall[]> {
  const { sessions } = deps.engine;
  await sessions.endOpenCalls(space);
  const left: LeftCall[] = [];
  const activeSince = new Date(Date.now() - LEFT_CALLS_DAYS * 24 * 60 * 60 * 1000);
  for (const s of await sessions.callsWithout(space, { ...CALL_TRANSCRIPT_KEY, activeSince })) {
    const origin = callOriginOf(s);
    if (!s.agentId || !origin) {
      deps.log.warn({ spaceId: space.id, callId: s.id }, "calls: a call left from before the restart names no agent or owner; left as it is");
      continue;
    }
    left.push({
      call: { space, callId: s.id, agentId: s.agentId, userId: origin.userId, threadId: origin.threadId },
      endedAt: s.endedAt ?? s.lastActivityAt,
    });
  }
  return left;
}

/**
 * Writes up the calls `callsLeft` found, as a hang-up would: the summary (once: a call that has
 * one keeps it), the card in the chat it came from (else the agent's main chat) and the transcript
 * in the call, or the session deleted when nobody spoke. The keys make it safe to run again; a
 * call that fails is tried again at the next start. Answers how many it wrote up or deleted.
 */
export async function writeUpCalls(deps: WriteUpDeps, left: readonly LeftCall[]): Promise<number> {
  let done = 0;
  for (const { call, endedAt } of left) {
    try {
      await writeUpCall(deps, call, endedAt);
      done += 1;
    } catch (err) {
      deps.log.warn(
        { err, spaceId: call.space.id, callId: call.callId },
        "calls: could not write up a call left from before the restart; the next start tries again",
      );
    }
  }
  return done;
}

/** `callsLeft` then `writeUpCalls`, in one go. */
export async function writeUpLeftCalls(deps: WriteUpDeps, space: SpaceRef): Promise<number> {
  return writeUpCalls(deps, await callsLeft(deps, space));
}
