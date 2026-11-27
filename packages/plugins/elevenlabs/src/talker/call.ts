// What the talker keeps on a live call, in memory: the agent and its prompt parts, work handed off
// and its results, what the agent did that the transcript does not show, the turn in flight, the
// page's event listeners, and how far the transcript is written (`transcript.ts`; the lines
// themselves go to the call session).
//
// Two rules from the voice calls plan §6 live here:
//   - The same turn twice. ElevenLabs retries a turn whose first words are late, with the same
//     conversation and the same input. A turn's key is a hash of the conversation id, the number
//     of input items and the last user item, so a retry has the same key and the next turn does
//     not. A new attempt cancels the one in flight, and `ask_agent` runs at most once per key.
//   - Pending results. A finished hand-off's result stays pending until a reply that carries it
//     completes: an interrupted reply does not drop it (the spike marked it told as it was sent).
import { sha256Hex } from "@polvo/base/node";
import type { SpaceRef } from "@polvo/kernel";
import type { CallEvent, CallTaskState } from "@polvo/shared";

import type { LiveCall, VoiceAgent } from "../scope.js";
import type { FinishedWork } from "./prompt.js";
import { createQueue, type Queue } from "./queue.js";
import { createTranscript, type TranscriptState } from "./transcript.js";

/** Hand-off answers kept per call, newest last: a retry comes within seconds. */
const HAND_OFFS_KEPT = 32;

export interface CallTask {
  id: string;
  title: string;
  state: CallTaskState;
  /** The result in words, once done or failed. */
  result: string;
  /** Reported in a reply that completed. */
  delivered: boolean;
}

export interface CallAttempt {
  turnKey: string;
  abort: AbortController;
}

export interface CallState {
  space: SpaceRef;
  live: LiveCall;
  /** The agent as the prompt needs it, read once on the first turn. */
  agent: Promise<VoiceAgent | null> | null;
  tasks: Map<string, CallTask>;
  /** What the agent did on this call that ElevenLabs' transcript does not show. */
  done: string[];
  /** `ask_agent` answers by turn key. */
  handOffs: Map<string, Promise<string>>;
  /** The turn being answered now. */
  attempt: CallAttempt | null;
  lastTurnKey: string | null;
  listeners: Set<Queue<CallEvent>>;
  transcript: TranscriptState;
  ended: boolean;
}

export function createCallState(space: SpaceRef, live: LiveCall): CallState {
  return {
    space,
    live,
    agent: null,
    tasks: new Map(),
    done: [],
    handOffs: new Map(),
    attempt: null,
    lastTurnKey: null,
    listeners: new Set(),
    transcript: createTranscript(),
    ended: false,
  };
}

/** The turn's key: the same for a retry of a turn, different for the next one. */
export function turnKeyOf(
  conversationId: string,
  items: readonly Record<string, unknown>[],
): string {
  const lastUser = items.findLast((i) => i.role === "user") ?? null;
  return sha256Hex(JSON.stringify([conversationId, items.length, lastUser])).slice(0, 16);
}

/** Starts answering a turn: the attempt in flight, if any, is cancelled. */
export function beginAttempt(call: CallState, turnKey: string): CallAttempt {
  call.attempt?.abort.abort();
  const attempt = { turnKey, abort: new AbortController() };
  call.attempt = attempt;
  call.lastTurnKey = turnKey;
  return attempt;
}

export function endAttempt(call: CallState, attempt: CallAttempt): void {
  if (call.attempt === attempt) call.attempt = null;
}

/** Runs `start` once per turn key; a retried turn gets the first answer. */
export function handOffOnce(
  call: CallState,
  turnKey: string,
  start: () => Promise<string>,
): Promise<string> {
  const known = call.handOffs.get(turnKey);
  if (known) return known;
  const p = start();
  call.handOffs.set(turnKey, p);
  if (call.handOffs.size > HAND_OFFS_KEPT) call.handOffs.delete(call.handOffs.keys().next().value!);
  return p;
}

export function emit(call: CallState, event: CallEvent): void {
  for (const l of call.listeners) {
    if (l.ended)
      call.listeners.delete(l); // its reader stopped
    else l.push(event);
  }
}

/** The call's events from now on, ending with `ended`. */
export function listen(call: CallState): AsyncIterable<CallEvent> {
  const q = createQueue<CallEvent>();
  if (call.ended) {
    q.push({ type: "ended" });
    q.end();
    return q.read();
  }
  call.listeners.add(q);
  return q.read();
}

/** A hand-off started, finished or failed. A result stays pending until a reply carries it. */
export function reportTask(
  call: CallState,
  t: { id: string; title: string; state: CallTaskState; result?: string },
): void {
  const prev = call.tasks.get(t.id);
  call.tasks.set(t.id, {
    id: t.id,
    title: t.title,
    state: t.state,
    result: t.result ?? prev?.result ?? "",
    delivered: prev?.delivered ?? false,
  });
  emit(call, { type: "task", id: t.id, state: t.state, title: t.title });
}

/** Finished work not yet reported in a completed reply. */
export function pendingWork(call: CallState): { ids: string[]; work: FinishedWork[] } {
  const ready = [...call.tasks.values()].filter((t) => t.state !== "running" && !t.delivered);
  return {
    ids: ready.map((t) => t.id),
    work: ready.map((t) => ({
      title: t.title,
      failed: t.state === "failed",
      result: t.result || "(no result)",
    })),
  };
}

/** A reply that carried these results completed. */
export function markDelivered(call: CallState, ids: readonly string[]): void {
  for (const id of ids) {
    const t = call.tasks.get(id);
    if (t) t.delivered = true;
  }
}

/** The call is over: the turn in flight stops, and every listener hears `ended` and is closed. */
export function endCallState(call: CallState): void {
  if (call.ended) return;
  call.ended = true;
  call.attempt?.abort.abort();
  emit(call, { type: "ended" });
  for (const l of call.listeners) l.end();
  call.listeners.clear();
}
