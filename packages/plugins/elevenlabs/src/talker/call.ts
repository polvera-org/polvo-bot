// What the talker keeps on a live call, in memory: the agent and its prompt parts, work handed off
// (each a run in a child session of the call) and its results, approvals that work waits on, what
// the agent did that the transcript does not show, the turn in flight, the page's event listeners,
// how far the transcript is written (`transcript.ts`; the lines themselves go to the call
// session), and the web app's latest report of what is on the owner's screen (cleared when the
// call ends).
//
// Two rules from the voice calls plan §6 live here:
//   - The same turn twice. ElevenLabs retries a turn whose first words are late, with the same
//     conversation and the same input. A turn's key is a hash of the conversation id, the number
//     of input items and the last user item, so a retry has the same key and the next turn does
//     not. A new attempt cancels the one in flight, and `ask_agent` runs at most once per key.
//   - Pending results. A finished hand-off's result stays pending until a reply that carries it
//     completes: an interrupted reply does not drop it (the spike marked it told as it was sent).
//     An approval the work waits on is pending the same way, until a reply that said so completes.
//     Work stopped before it finished is never pending: the owner asked for it, or the call ended.
import { sha256Hex } from "@polvo/base/node";
import type { FastModelTool, SpaceRef } from "@polvo/kernel";
import type { CallEvent, CallScreen, CallTaskState } from "@polvo/shared";

import type { LiveCall, VoiceAgent } from "../scope.js";
import type { FinishedWork, RunningWork, WaitingApproval } from "./prompt.js";
import { createQueue, type Queue } from "./queue.js";
import { createTranscript, type TranscriptState } from "./transcript.js";

/** Hand-off answers kept per call, newest last: a retry comes within seconds. */
const HAND_OFFS_KEPT = 32;

/**
 * Work handed off from the call. `id` is its run's id. It stays here after the hang-up, still
 * `running` when the run had not finished, for the hang-up's transcript (voice calls plan §7).
 */
export interface CallTask {
  id: string;
  /** The short id the talker names it by (`w1`, `w2`, ... in the order the call started them). */
  ref: string;
  title: string;
  state: CallTaskState;
  /** The result in words, once done or failed. */
  result: string;
  /** Reported in a reply that completed. */
  delivered: boolean;
  /** The child session of the call the run works in. Null: not known (reported from outside). */
  sessionId: string | null;
}

/** An approval that work handed off from the call waits on. Gone once answered. */
export interface CallApproval {
  id: string;
  /** The approval's action: "Run a command". */
  title: string;
  /** Set when an agent the hand-off delegated to asked: its name and the hand-off's title. */
  by?: { agent: string; task: string };
  /** Said in a reply that completed. */
  told: boolean;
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
  /**
   * The system prompt, built on the first turn and sent as is on every turn after it, so the
   * provider's prompt cache matches all of it (its fences' tags are drawn once per call).
   */
  prompt: Promise<string> | null;
  tasks: Map<string, CallTask>;
  /** Approvals the work waits on now, by approval id. */
  approvals: Map<string, CallApproval>;
  /** Hand-offs counted against the call's cap: started, or starting now. */
  handOffs: { counted: number; starting: number };
  /** What the agent did on this call that ElevenLabs' transcript does not show. */
  done: string[];
  /** `ask_agent` answers by turn key and position. */
  answers: Map<string, Promise<string>>;
  /** The agent's read tools offered on this call (`read-tools.ts`), resolved once when it starts. */
  readTools: Promise<FastModelTool[]> | null;
  /** Read tool calls run on this call, and their answers by turn key, tool and arguments. */
  reads: { count: number; answers: Map<string, Promise<string>> };
  /** The turn being answered now. */
  attempt: CallAttempt | null;
  /** Called once no turn is being answered (`whenIdle`). */
  idle: Set<() => void>;
  lastTurnKey: string | null;
  listeners: Set<Queue<CallEvent>>;
  transcript: TranscriptState;
  /**
   * What the web app last said is on the owner's screen (`PUT /api/calls/:id/screen`). Null until
   * it reports, and again once the call ends. The plugin keeps no record of its own of the cards:
   * the screen tools run in the page, so the page's report is the only truth.
   */
  screen: CallScreen | null;
  ended: boolean;
}

export function createCallState(space: SpaceRef, live: LiveCall): CallState {
  return {
    space,
    live,
    agent: null,
    prompt: null,
    tasks: new Map(),
    approvals: new Map(),
    handOffs: { counted: 0, starting: 0 },
    done: [],
    answers: new Map(),
    readTools: null,
    reads: { count: 0, answers: new Map() },
    attempt: null,
    idle: new Set(),
    lastTurnKey: null,
    listeners: new Set(),
    transcript: createTranscript(),
    screen: null,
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
  if (call.attempt !== attempt) return;
  call.attempt = null;
  // The turn's last line is queued in the same tick (`answerTurn`'s `finally`), before these run.
  const waiting = [...call.idle];
  call.idle.clear();
  for (const done of waiting) queueMicrotask(done);
}

/**
 * Resolves once no turn is being answered (at once when none is), or after `timeoutMs`: a model
 * stream that does not stop when told must not hold up the hang-up.
 */
export function whenIdle(call: CallState, timeoutMs: number): Promise<void> {
  if (!call.attempt) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      call.idle.delete(done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    timer.unref?.();
    call.idle.add(done);
  });
}

/** Runs `start` once per turn key; a retried turn gets the first answer. */
export function handOffOnce(
  call: CallState,
  turnKey: string,
  start: () => Promise<string>,
): Promise<string> {
  const known = call.answers.get(turnKey);
  if (known) return known;
  const p = start();
  call.answers.set(turnKey, p);
  if (call.answers.size > HAND_OFFS_KEPT) call.answers.delete(call.answers.keys().next().value!);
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

/**
 * A hand-off started, finished, failed or was stopped. A result stays pending until a reply carries
 * it; `delivered`: nothing to tell (work stopped is never news).
 */
export function reportTask(
  call: CallState,
  t: {
    id: string;
    title: string;
    state: CallTaskState;
    result?: string;
    sessionId?: string;
    delivered?: boolean;
  },
): void {
  const prev = call.tasks.get(t.id);
  call.tasks.set(t.id, {
    id: t.id,
    ref: prev?.ref ?? `w${call.tasks.size + 1}`,
    title: t.title,
    state: t.state,
    result: t.result ?? prev?.result ?? "",
    delivered: t.delivered ?? prev?.delivered ?? false,
    sessionId: t.sessionId ?? prev?.sessionId ?? null,
  });
  emit(call, { type: "task", id: t.id, state: t.state, title: t.title });
}

/**
 * Work handed off asks for the owner's OK (`waiting`), or no longer does (answered, ran out). The
 * page shows or settles the approval card; the talker is told once. Repeats change nothing. `by`:
 * an agent the hand-off delegated to asks; the page hears its name.
 */
export function reportApproval(
  call: CallState,
  a: { id: string; title: string; waiting: boolean; by?: { agent: string; task: string } },
): void {
  if (a.waiting) {
    if (call.approvals.has(a.id)) return;
    call.approvals.set(a.id, { id: a.id, title: a.title, ...(a.by ? { by: a.by } : {}), told: false });
  } else if (!call.approvals.delete(a.id)) return;
  emit(call, {
    type: "approval",
    id: a.id,
    title: a.title,
    waiting: a.waiting,
    ...(a.by ? { agent: a.by.agent } : {}),
  });
}

/** What the next reply should carry: finished work, and approvals, not yet told in a completed reply. */
export interface Pending {
  ids: string[];
  work: FinishedWork[];
  approvalIds: string[];
  /** The approvals waiting, not yet told. */
  waiting: WaitingApproval[];
}

export function pendingWork(call: CallState): Pending {
  const ready = [...call.tasks.values()].filter(
    (t) => (t.state === "done" || t.state === "failed") && !t.delivered,
  );
  const untold = [...call.approvals.values()].filter((a) => !a.told);
  return {
    ids: ready.map((t) => t.id),
    work: ready.map((t) => ({
      title: t.title,
      failed: t.state === "failed",
      result: t.result || "(no result)",
    })),
    approvalIds: untold.map((a) => a.id),
    waiting: untold.map((a) => ({ title: a.title, ...(a.by ? { by: a.by } : {}) })),
  };
}

/** Work handed off that is still running, oldest first, by the short id the talker names it by. */
export function runningWork(call: CallState): RunningWork[] {
  return [...call.tasks.values()]
    .filter((t) => t.state === "running")
    .map((t) => ({ ref: t.ref, title: t.title }));
}

/** A reply that carried these results and approvals completed. */
export function markDelivered(call: CallState, p: Pick<Pending, "ids" | "approvalIds">): void {
  for (const id of p.ids) {
    const t = call.tasks.get(id);
    if (t) t.delivered = true;
  }
  for (const id of p.approvalIds) {
    const a = call.approvals.get(id);
    if (a) a.told = true;
  }
}

/** The web app's report of the owner's screen; the next turn's prompt says it. */
export function reportScreen(call: CallState, screen: CallScreen): void {
  if (call.ended) return;
  call.screen = screen;
}

/**
 * The call is over: the turn in flight stops, every listener hears `ended` and is closed, and the
 * screen report is forgotten.
 */
export function endCallState(call: CallState): void {
  call.screen = null;
  if (call.ended) return;
  call.ended = true;
  call.attempt?.abort.abort();
  emit(call, { type: "ended" });
  for (const l of call.listeners) l.end();
  call.listeners.clear();
}

/** How long the hang-up waits for a turn still being answered to write its last line. */
export const SETTLE_TURN_MS = 5_000;

/**
 * The hang-up's wait (voice calls plan §7): the call has ended (`endCallState`), so the turn in
 * flight is stopping. Once it has stopped (its cut-off line is queued then) or `turnMs` passed,
 * every queued write is awaited, and the transcript is closed: what the hang-up reads from the call
 * session is then every line there will ever be.
 */
export async function settleTranscript(call: CallState, turnMs = SETTLE_TURN_MS): Promise<void> {
  await whenIdle(call, turnMs);
  let chain: Promise<void>;
  do {
    chain = call.transcript.chain;
    await chain;
  } while (chain !== call.transcript.chain);
  call.transcript.closed = true;
}
