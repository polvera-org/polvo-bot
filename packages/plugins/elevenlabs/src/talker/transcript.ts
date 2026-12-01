// A call's transcript, written on the server as the call runs (voice calls plan §7), so the page
// cannot write it: the owner's words as ElevenLabs hands them over in each request (its own
// speech-to-text, final by then), and the agent's words as the talker streamed them. Each line is
// one message in the call session, with the idempotency key `call:<session id>:line:<n>`. Writes
// are queued per call, so the lines keep their order; a failed write is logged and the call goes
// on.
//
// What a line holds, exactly:
//   - Owner: each user item of the request's `input` not written before (counted by position, so a
//     retried turn adds nothing). The page's `[[polvo-done]]` nudge is not the owner speaking, and
//     neither is ElevenLabs' `...` after a silence (`isSilenceText`).
//   - Agent: what the talker said in one attempt, written when it ends. A reply the owner
//     interrupted is written as far as it was streamed, which can be more than was heard.
import { Redact, Sessions, type Author } from "@polvo/kernel";

import type { Scope } from "../scope.js";
import type { CallState } from "./call.js";
import { POLVO_DONE, isSilenceText, textOf } from "./convert.js";

/** The longest line kept, in characters; the rest of a longer one is cut. */
export const MAX_LINE_CHARS = 4000;

export interface TranscriptState {
  /** User items of the conversation already looked at. */
  ownerSeen: number;
  /** The number of the next line. */
  next: number;
  /** The writes queued so far; never rejects. */
  chain: Promise<void>;
  /** The hang-up read the transcript (`settleTranscript`): a later line is not written. */
  closed: boolean;
}

export const createTranscript = (): TranscriptState => ({
  ownerSeen: 0,
  next: 1,
  chain: Promise.resolve(),
  closed: false,
});

/** The idempotency key of a call's line. Keys are unique per space, so the session id is in it. */
export const lineKey = (sessionId: string, n: number) => `call:${sessionId}:line:${n}`;

function write(s: Scope, call: CallState, author: Author, raw: string): void {
  const sessionId = call.live.sessionId;
  if (!sessionId || call.transcript.closed) return;
  // Redacted whole before the cut: a cut first can split a secret past matching (the session
  // redacts the line again when it stores it).
  const redactor = s.ctx.services.maybe(Redact);
  const masked = redactor ? redactor.redact(raw) : raw;
  const text = masked.replace(/\s+/g, " ").trim().slice(0, MAX_LINE_CHARS);
  if (!text) return;
  const sessions = s.ctx.services.maybe(Sessions);
  if (!sessions) return;
  const n = call.transcript.next++;
  call.transcript.chain = call.transcript.chain
    .then(() => sessions.post(s.space, sessionId, { author, text, idempotencyKey: lineKey(sessionId, n) }))
    .then(
      () => undefined,
      (err: unknown) => {
        s.ctx.log.warn({ err, sessionId, line: n }, "elevenlabs: a line of the call's transcript could not be written");
      },
    );
}

/** The owner's lines in this request that were not written yet. */
export function writeOwnerLines(s: Scope, call: CallState, items: readonly Record<string, unknown>[]): void {
  const userId = call.live.userId;
  if (!call.live.sessionId || !userId) return;
  const said = items.filter((i) => i.role === "user");
  // ElevenLabs sends the whole conversation each time. Should it ever send less, only its last
  // line can be new.
  if (said.length < call.transcript.ownerSeen) call.transcript.ownerSeen = Math.max(0, said.length - 1);
  for (const item of said.slice(call.transcript.ownerSeen)) {
    const text = textOf(item.content);
    if (text.trim() !== POLVO_DONE && !isSilenceText(text)) write(s, call, { kind: "owner", userId }, text);
  }
  call.transcript.ownerSeen = said.length;
}

/** What the agent said in one attempt at a turn. */
export function writeAgentLine(s: Scope, call: CallState, text: string): void {
  write(s, call, { kind: "agent", agentId: call.live.agentId }, text);
}
