// The calls routes' own record of live calls: which call session goes with which ElevenLabs
// conversation, who placed it, and whether the page is still following it. The plugin keeps the
// conversation itself (`ElevenLabsControl`); this keeps what only the routes need, in memory, for
// the life of the process.
//
// The reaper: a closed tab must not leave a live call holding the space's cap. Every `everyMs` it
// ends a call when
//   - the plugin no longer has it live (switched off in the space): only its session is ended; or
//   - no event stream has been open for `graceMs` (since the last one closed, or since the start
//     when none ever opened), AND ElevenLabs has not asked for a turn for `quietMs` (since its last
//     turn, or since the start when none came).
// A page that is open follows the events, and a call that is talking reaches the voice route, so
// a live call is never ended while either is true.
import type { SpaceRef } from "@polvo/kernel";

export interface CallReaperTimings {
  /** How long a call may go without an open event stream. */
  graceMs: number;
  /** How long ElevenLabs may go without asking for a turn. */
  quietMs: number;
  /** How often the reaper looks. */
  everyMs: number;
}

export const CALL_REAPER: CallReaperTimings = { graceMs: 30_000, quietMs: 60_000, everyMs: 10_000 };

export interface LiveCallEntry {
  space: SpaceRef;
  /** The call session's id: the call's id on the API. */
  callId: string;
  conversationId: string;
  agentId: string;
  /** The signed-in owner who placed it: the only one who may follow or end it. */
  userId: string;
  /** The chat it was placed from, where the hang-up posts its transcript; null: the agent's main chat. */
  threadId: string | null;
  startedAt: number;
  /** Event streams open now. */
  streams: number;
  /** When the last stream closed; the start until one opens. */
  unwatchedSince: number;
}

/** Why the server ended a call. */
export type ReapReason = "gone" | "abandoned";

export interface LiveCalls {
  add(entry: Omit<LiveCallEntry, "streams" | "unwatchedSince">): LiveCallEntry;
  get(callId: string): LiveCallEntry | null;
  /** Forgets the call; false when it was not there (a second hang-up). */
  remove(callId: string): boolean;
  /** Live calls in a space. */
  countIn(spaceId: string): number;
  all(): LiveCallEntry[];
  /** A stream opened for the call; call the answer when it closes. */
  watch(callId: string): () => void;
  /** One pass of the reaper (the timer calls it; tests may too). */
  sweep(): Promise<void>;
  start(): void;
  stop(): void;
}

export interface LiveCallsDeps {
  timings: CallReaperTimings;
  now: () => number;
  /** When ElevenLabs last asked for a turn; null when never, undefined when the call is not live there. */
  lastTurn(entry: LiveCallEntry): number | null | undefined;
  /** Ends the call everywhere (the plugin, the session, the audit row). Must not throw. */
  reap(entry: LiveCallEntry, why: ReapReason): Promise<void>;
}

export function createLiveCalls(d: LiveCallsDeps): LiveCalls {
  const calls = new Map<string, LiveCallEntry>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let sweeping: Promise<void> | null = null;

  const abandoned = (e: LiveCallEntry, at: number, turn: number | null): boolean =>
    e.streams === 0 && at - e.unwatchedSince >= d.timings.graceMs && at - (turn ?? e.startedAt) >= d.timings.quietMs;

  async function pass(): Promise<void> {
    const at = d.now();
    for (const e of [...calls.values()]) {
      const turn = d.lastTurn(e);
      const why: ReapReason | null = turn === undefined ? "gone" : abandoned(e, at, turn) ? "abandoned" : null;
      if (why && calls.get(e.callId) === e) await d.reap(e, why);
    }
  }

  // One pass at a time: a slow database does not stack them up.
  const sweep = (): Promise<void> => (sweeping ??= pass().finally(() => (sweeping = null)));

  return {
    add(entry) {
      const e: LiveCallEntry = { ...entry, streams: 0, unwatchedSince: entry.startedAt };
      calls.set(e.callId, e);
      return e;
    },
    get: (callId) => calls.get(callId) ?? null,
    remove: (callId) => calls.delete(callId),
    countIn: (spaceId) => [...calls.values()].filter((e) => e.space.id === spaceId).length,
    all: () => [...calls.values()],
    watch(callId) {
      const e = calls.get(callId);
      if (!e) return () => undefined;
      e.streams += 1;
      let open = true;
      return () => {
        if (!open) return;
        open = false;
        e.streams -= 1;
        if (e.streams === 0) e.unwatchedSince = d.now();
      };
    },
    sweep,
    start() {
      if (timer) return;
      timer = setInterval(() => void sweep(), d.timings.everyMs);
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
