// One call, from the Call button to the hang-up, outside React: it starts the call on the server,
// follows its events, joins the voice, and keeps what the screen shows. The screen subscribes to
// it (`useSyncExternalStore`) and calls its methods; nothing here draws.
//
// When the agent ends the call (`ending`: the owner said goodbye and the talker called end_call),
// the page lets the goodbye be spoken, then hangs up exactly as the Hang up button does: once the
// agent stops speaking, or when it has not started within CALL_ENDING_START_MS, and at the latest
// CALL_ENDING_WAIT_MS after the event.
import { CALL_ENDING_START_MS, CALL_ENDING_WAIT_MS, type CallTaskState } from "@polvo/shared";

import {
  ApiError,
  CallVoiceError,
  callRefusalOf,
  endCall,
  getDictationStatus,
  startCall,
  subscribeCallEvents,
  type CallAgent,
  type CallEvent,
  type CallStarted,
  type CallVoiceLink,
  type CallVoiceStart,
} from "../../api";
import type { CallLine } from "./Transcript";
import {
  EMPTY_DECK,
  closeCard,
  screenTools,
  type CallNow,
  type CallProblem,
  type Deck,
} from "./state";

export type CallPhase = "starting" | "connecting" | "live" | "over";

/** Work the agent took on during the call, as the call's events tell it. */
export interface CallTask {
  id: string;
  title: string;
  state: CallTaskState;
}

/**
 * An approval that work from the call asked for: the screen shows the app's approval card for it
 * (read by its id). `waiting` false: answered, ran out or cancelled; the card stays as a record.
 */
export interface CallApproval {
  id: string;
  title: string;
  waiting: boolean;
  /** The agent that asks, when it is not the call's own (one the hand-off delegated to). */
  agent?: string;
}

export interface CallView {
  phase: CallPhase;
  /** The agent as the server answered the start (null until then). */
  agent: CallAgent | null;
  now: CallNow;
  lines: CallLine[];
  tasks: CallTask[];
  approvals: CallApproval[];
  deck: Deck;
  /** Why the call is over, when the owner did not hang up. */
  problem: CallProblem | null;
  /** When the voice connected (`Date.now()`), for the time on the call; null before. */
  connectedAt: number | null;
  /** The owner silenced the agent's voice in this page (the call goes on; its words still come). */
  voiceMuted: boolean;
}

export interface CallDeps {
  start: (input: { agentId: string; threadId?: string }) => Promise<CallStarted>;
  end: (callId: string, o?: { keepalive?: boolean }) => Promise<void>;
  follow: typeof subscribeCallEvents;
  voice: (start: CallVoiceStart) => Promise<CallVoiceLink>;
  /** Whether calls are still on in the space (asked when the server ends a call). */
  callsOn: () => Promise<boolean>;
}

export const realCallDeps = (voice: CallDeps["voice"]): CallDeps => ({
  start: startCall,
  end: endCall,
  follow: subscribeCallEvents,
  voice,
  callsOn: async () => (await getDictationStatus()).calls,
});

const QUIET: CallNow = { connected: false, speaking: false, thinking: false, muted: false };

/**
 * A mouth for a silenced voice: the browser may report no loudness once the volume is 0, so while
 * the agent speaks the mouth moves to a voice-like beat instead (the mock's, syllables at about 5
 * a second with a slower swell).
 */
function spokenBeat(): number {
  const t = performance.now() / 1000;
  return Math.max(0, 0.55 * Math.abs(Math.sin(t * 15)) + 0.25 * Math.sin(t * 2.3));
}

/** The words for a start the server turned down. */
function startProblem(err: unknown): CallProblem {
  const reason = callRefusalOf(err);
  if (reason && err instanceof ApiError) return { kind: "refused", reason, message: err.message };
  if (err instanceof ApiError && err.status === 404)
    return { kind: "start_failed", message: "That agent was not found." };
  if (err instanceof ApiError && err.status < 500)
    return { kind: "start_failed", message: err.message };
  if (err instanceof ApiError && err.code === "upstream_error")
    return { kind: "start_failed", message: err.message };
  return {
    kind: "start_failed",
    message: "Polvo could not start the call. Try again in a minute.",
  };
}

/** Arrow-typed members: the screen hands them around unbound (`onClick={call.closeAll}`). */
export interface CallController {
  view: () => CallView;
  subscribe: (fn: () => void) => () => void;
  start: () => void;
  setMuted: (muted: boolean) => void;
  /** Silences the agent's voice in this page, or lets it be heard again. Nothing else changes. */
  setVoiceMuted: (muted: boolean) => void;
  /**
   * The owner hangs up (`keepalive`: the tab is closing). A second time does nothing. Settles
   * once the hang-up reached Polvo (or could not), so a sign-out can wait for it.
   */
  hangUp: (o?: { keepalive?: boolean }) => Promise<void>;
  /** Settles once the call is over and Polvo was told (right away when Polvo ended it). */
  whenEnded: () => Promise<void>;
  bringToFront: (cardId: string) => void;
  closeCard: (cardId: string) => void;
  closeAll: () => void;
  /** How loud the agent is now, 0 to 1. */
  level: () => number;
  /** The call's id once started (null before). */
  callId: () => string | null;
}

export function createCallController(o: {
  agentId: string;
  threadId?: string | null;
  deps: CallDeps;
}): CallController {
  const { deps } = o;
  let view: CallView = {
    phase: "starting",
    agent: null,
    now: QUIET,
    lines: [],
    tasks: [],
    approvals: [],
    deck: EMPTY_DECK,
    problem: null,
    connectedAt: null,
    voiceMuted: false,
  };
  const listeners = new Set<() => void>();
  let started: CallStarted | null = null;
  let link: CallVoiceLink | null = null;
  let unfollow: (() => void) | null = null;
  let begun = false;
  let lineId = 0;
  let cardId = 0;
  let warnedId = false;
  let ended: Promise<void> | null = null;
  let endedNow: (() => void) | null = null;
  /** The agent asked to end the call (`ending`): waiting for its goodbye to be spoken. */
  let ending: { spoke: boolean; timers: ReturnType<typeof setTimeout>[] } | null = null;
  const whenOver = new Promise<void>((resolve) => {
    endedNow = resolve;
  });

  const set = (patch: Partial<CallView>) => {
    view = { ...view, ...patch };
    for (const l of listeners) l();
  };
  const setNow = (patch: Partial<CallNow>) => set({ now: { ...view.now, ...patch } });
  const over = () => view.phase === "over";

  /** Lets go of the voice and the stream. `tell`: hang up on the server too. */
  function stop(tell: boolean, keepalive = false): Promise<void> {
    for (const t of ending?.timers ?? []) clearTimeout(t);
    link?.end();
    unfollow?.();
    unfollow = null;
    ended =
      tell && started
        ? deps.end(started.callId, keepalive ? { keepalive: true } : {}).catch((err: unknown) => {
            console.warn("[call] the hang-up did not reach Polvo:", err);
          })
        : Promise.resolve();
    void ended.then(() => endedNow?.());
    return ended;
  }

  function finish(problem: CallProblem | null, tell = true) {
    if (over()) return;
    set({
      phase: "over",
      problem,
      now: { ...view.now, connected: false, speaking: false, thinking: false },
    });
    void stop(tell);
  }

  /** The owner hangs up, or the agent's goodbye was spoken: the same path either way. */
  function hangUp(h: { keepalive?: boolean } = {}): Promise<void> {
    if (over()) return ended ?? Promise.resolve();
    set({ phase: "over", problem: null });
    return stop(true, h.keepalive === true);
  }

  /** The agent asked to end the call: hang up once its goodbye has been spoken (bounded). */
  function beginEnding() {
    if (ending || over()) return;
    const now = () => void hangUp();
    ending = { spoke: view.now.speaking, timers: [setTimeout(now, CALL_ENDING_WAIT_MS)] };
    // The goodbye may not have started yet: give it a moment, then go without it.
    if (!ending.spoke)
      ending.timers.push(
        setTimeout(() => {
          if (ending && !ending.spoke) now();
        }, CALL_ENDING_START_MS),
      );
  }

  /** The voice's mode changed while the call is ending: its goodbye started, or was spoken. */
  function onEndingMode(mode: "speaking" | "listening") {
    if (!ending) return;
    if (mode === "speaking") ending.spoke = true;
    else if (ending.spoke) void hangUp();
  }

  function onEvent(e: CallEvent) {
    if (over()) return;
    switch (e.type) {
      case "thinking":
        if (!view.now.speaking) setNow({ thinking: true });
        return;
      case "task": {
        const tasks = view.tasks.some((t) => t.id === e.id)
          ? view.tasks.map((t) => (t.id === e.id ? { ...t, state: e.state, title: e.title } : t))
          : [...view.tasks, { id: e.id, title: e.title, state: e.state }];
        set({ tasks });
        // Back while the agent is quiet: let it say so now rather than at the owner's next turn.
        // Done or failed is news the agent tells; stopped is not (it was asked for, and said).
        if ((e.state === "done" || e.state === "failed") && !view.now.speaking) link?.nudge();
        return;
      }
      case "approval": {
        const next: CallApproval = { id: e.id, title: e.title, waiting: e.waiting, ...(e.agent ? { agent: e.agent } : {}) };
        const approvals = view.approvals.some((a) => a.id === e.id)
          ? view.approvals.map((a) => (a.id === e.id ? next : a))
          : [...view.approvals, next];
        set({ approvals });
        // Something waits on the owner: a quiet agent says so now (it cannot answer it).
        if (e.waiting && !view.now.speaking) link?.nudge();
        return;
      }
      case "ending":
        beginEnding();
        return;
      case "ended":
        // Ended on Polvo's side: switched off, or the server hung it up.
        void deps.callsOn().then(
          (on) => finish(on ? { kind: "ended" } : { kind: "calls_off" }, false),
          () => finish({ kind: "ended" }, false),
        );
        return;
      default:
        return;
    }
  }

  async function begin() {
    let call: CallStarted;
    try {
      call = await deps.start({
        agentId: o.agentId,
        ...(o.threadId ? { threadId: o.threadId } : {}),
      });
    } catch (err) {
      finish(startProblem(err), false);
      return;
    }
    started = call;
    if (over()) {
      // Left while it was starting.
      void stop(true, true);
      return;
    }
    set({ phase: "connecting", agent: call.agent });
    unfollow = deps.follow(call.callId, {
      onEvent,
      onEnd: (why) => {
        if (why === "lost") finish({ kind: "connection_lost" });
      },
    });
    const clientTools = screenTools({
      deck: () => view.deck,
      setDeck: (deck) => {
        if (!over()) set({ deck });
      },
      newId: () => `card-${++cardId}`,
    });
    try {
      link = await deps.voice({
        callId: call.callId,
        conversationId: call.conversationId,
        token: call.token,
        clientTools,
        events: {
          onConnect(id) {
            if (id && id !== call.conversationId && !warnedId) {
              warnedId = true;
              console.warn(
                `[call] the voice service says this is conversation ${id}; Polvo started ${call.conversationId}, and Polvo's is the one that counts.`,
              );
            }
            if (!over())
              set({
                phase: "live",
                now: { ...view.now, connected: true },
                connectedAt: view.connectedAt ?? Date.now(),
              });
          },
          onMode(mode) {
            if (over()) return;
            setNow(mode === "speaking" ? { speaking: true, thinking: false } : { speaking: false });
            onEndingMode(mode);
          },
          onLine(role, text) {
            if (over()) return;
            set({ lines: [...view.lines, { id: ++lineId, role, text }] });
          },
          onDisconnect(why) {
            finish(why === "agent" ? { kind: "agent_ended" } : { kind: "connection_lost" });
          },
        },
      });
    } catch (err) {
      const mic = err instanceof CallVoiceError && err.code === "mic_denied";
      finish(
        mic
          ? { kind: "mic_denied" }
          : { kind: "start_failed", message: "The call could not connect. Try again." },
      );
      return;
    }
    if (over()) {
      link.end();
      return;
    }
    if (view.now.muted) link.setMuted(true);
    if (view.voiceMuted) link.setVolume(0);
  }

  return {
    view: () => view,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    start() {
      if (begun) return;
      begun = true;
      void begin();
    },
    setMuted(muted) {
      if (over()) return;
      link?.setMuted(muted);
      setNow({ muted });
    },
    setVoiceMuted(muted) {
      if (over()) return;
      link?.setVolume(muted ? 0 : 1);
      set({ voiceMuted: muted });
    },
    hangUp,
    whenEnded: () => whenOver,
    bringToFront(id) {
      set({ deck: { ...view.deck, front: id } });
    },
    closeCard(id) {
      set({ deck: closeCard(view.deck, id) });
    },
    closeAll() {
      set({ deck: EMPTY_DECK });
    },
    level: () => {
      if (!link || !view.now.speaking) return 0;
      const heard = link.level();
      return view.voiceMuted && heard < 0.01 ? spokenBeat() : heard;
    },
    callId: () => started?.callId ?? null,
  };
}
