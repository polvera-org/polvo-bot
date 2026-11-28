// A voice call as the wire carries it (voice calls plan §8): the Calls list's rows, one call's
// transcript and the work handed off in it, and the `call` card of the message the hang-up posts in
// the agent's chat (`call-write-up.ts` writes it; `load.ts` draws it as a thread item).
import type { CallDetail, CallSessionRow, Message, Session } from "@polvo/db";
import type { CallCard, CallDetailDto, CallLineDto, CallSummary, CallTaskDto, CallTaskState } from "@polvo/shared";

/** The idempotency key of the transcript the hang-up posts as the call session's last message. */
export const callTranscriptKey = (callId: string) => `call:${callId}:transcript`;

/** A call's transcript key around its id (finds the calls never written up). */
export const CALL_TRANSCRIPT_KEY = { keyPrefix: "call:", keySuffix: ":transcript" } as const;

/** The idempotency key of the message the hang-up posts in the agent's chat. */
export const callCardKey = (callId: string) => `call:${callId}:card`;

/** The longest `firstWords` of a row of the Calls list. */
const FIRST_WORDS_CHARS = 120;

/**
 * A run's state as the call's task list says it: not finished yet, done, stopped, or failed. Only a
 * stop someone asked for is "stopped" (reason `user`, or `parent`: the call ended), as the engine's
 * own children read it; a run cancelled for another reason, such as a shutdown, failed.
 */
export function callTaskStateOf(status: string | null | undefined, endReason?: string | null): CallTaskState {
  if (!status || status === "queued" || status === "running") return "running";
  if (status === "succeeded") return "done";
  return status === "cancelled" && (endReason === "user" || endReason === "parent") ? "stopped" : "failed";
}

/** The lines said in the call, in order: the owner's and the agent's, not the hang-up's transcript. */
export function callLinesOf(d: CallDetail): (CallLineDto & { createdAt: Date })[] {
  const key = callTranscriptKey(d.session.id);
  return d.messages
    .filter((m: Message) => m.idempotencyKey !== key && (m.authorKind === "owner" || m.authorKind === "agent"))
    .map((m) => ({
      id: m.id,
      speaker: m.authorKind === "owner" ? ("owner" as const) : ("agent" as const),
      at: m.createdAt.toISOString(),
      createdAt: m.createdAt,
      text: m.text,
    }));
}

/**
 * The work handed off in the call, oldest first, each with its latest run's state now, and why it
 * ended (`parent`: stopped because the call ended).
 */
export function callTasksOf(d: CallDetail): (CallTaskDto & { result: string; endReason: string | null })[] {
  return d.children.map(({ session, run }) => {
    const report = run?.report && typeof run.report === "object" ? (run.report as { summary?: unknown }) : null;
    return {
      sessionId: session.id,
      title: session.title || "Work from the call",
      state: callTaskStateOf(run?.status, run?.endReason),
      result: typeof report?.summary === "string" ? report.summary.trim() : "",
      endReason: run?.endReason ?? null,
    };
  });
}

/** How long the call took; until now while it is live. */
export const callDurationMs = (d: CallDetail, now: Date): number =>
  Math.max(0, (d.session.endedAt ?? now).getTime() - d.session.createdAt.getTime());

/** A row of the Calls list from the session, its first line and its task count. */
function summaryOf(
  session: Session,
  o: { live: boolean; firstLine: string; taskCount: number },
): CallSummary {
  const first = o.firstLine.replace(/\s+/g, " ").trim();
  const endedAt = session.endedAt;
  return {
    id: session.id,
    agentId: session.agentId ?? "",
    startedAt: session.createdAt.toISOString(),
    endedAt: endedAt ? endedAt.toISOString() : null,
    durationMs: endedAt ? Math.max(0, endedAt.getTime() - session.createdAt.getTime()) : null,
    live: o.live,
    firstWords: first.length > FIRST_WORDS_CHARS ? `${first.slice(0, FIRST_WORDS_CHARS - 1)}…` : first,
    taskCount: o.taskCount,
  };
}

/** A row of the Calls list, as `listCalls` reads it (no messages loaded). `live`: the calls routes still hold it. */
export const callRowDto = (row: CallSessionRow, o: { live: boolean }): CallSummary =>
  summaryOf(row, { live: o.live, firstLine: row.firstLine ?? "", taskCount: row.taskCount });

/** A row of the Calls list from a call read whole. `live`: the calls routes still hold it. */
const callSummaryDto = (d: CallDetail, o: { live: boolean }): CallSummary =>
  summaryOf(d.session, { live: o.live, firstLine: callLinesOf(d)[0]?.text ?? "", taskCount: d.children.length });

/** One call: its row, every line and its tasks. */
export function callDetailDto(d: CallDetail, o: { live: boolean }): CallDetailDto {
  return {
    ...callSummaryDto(d, o),
    lines: callLinesOf(d).map(({ id, speaker, at, text }) => ({ id, speaker, at, text })),
    tasks: callTasksOf(d).map(({ sessionId, title, state }) => ({ sessionId, title, state })),
  };
}

/** A message's `call` card, when it is one (anything else in `card` is not). */
export function callCardOf(card: unknown): CallCard | null {
  if (!card || typeof card !== "object") return null;
  const c = card as Partial<CallCard>;
  if (c.kind !== "call" || typeof c.callSessionId !== "string" || typeof c.startedAt !== "string") return null;
  return {
    kind: "call",
    callSessionId: c.callSessionId,
    startedAt: c.startedAt,
    durationMs: typeof c.durationMs === "number" ? c.durationMs : 0,
    tasks: Array.isArray(c.tasks)
      ? c.tasks
          .filter((t) => t && typeof t.title === "string" && typeof t.sessionId === "string")
          .map((t) => ({
            title: t.title,
            state: t.state === "done" || t.state === "failed" || t.state === "stopped" ? t.state : ("running" as const),
            sessionId: t.sessionId,
          }))
      : [],
    carried: c.carried === true,
    ...(typeof c.summary === "string" && c.summary.trim() ? { summary: c.summary } : {}),
  };
}
