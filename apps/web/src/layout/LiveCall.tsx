import { useToast } from "@polvo/ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useNavigate } from "react-router";

import { spaceKey } from "../api";
import {
  createCallController,
  realCallDeps,
  type CallController,
  type CallView,
} from "../routes/call/controller";
import { problemWords, statusOf, type CallCard, type CallStatus } from "../routes/call/state";
import { startVoice } from "../routes/call/voice";
import { getActiveSpaceId, useActiveSpaceId } from "../state/activeSpace";
import { setLiveCallEnder } from "../state/liveCall";

/**
 * The call this tab is on, above the routes (issue #64, round 2): it goes on while the owner moves
 * around the app. The call screen (`/call/:agentId`) is a view of it, the sidebar's call bar
 * (`CallBar`) another. One call at a time per tab.
 */
export interface LiveSession {
  /** Tells one attempt from the next ("Call again" is a new session). */
  id: number;
  agentId: string;
  /** The chat it was placed from: the way back, and where its card lands. */
  threadId: string | null;
  /** The space it was placed in: switching away ends it. */
  spaceId: string | null;
  call: CallController;
}

interface LiveCallValue {
  session: LiveSession | null;
  /**
   * The session for a call with this agent: the live one when it is with them, else a new call.
   * Null while a call with another agent is going (one call at a time). `again`: replace a call
   * that is over ("Call again").
   */
  start: (agentId: string, threadId: string | null, o?: { again?: boolean }) => LiveSession | null;
  /** Whether the call screen shows the session now. */
  onCallScreen: boolean;
  /** The call screen says it is up (true) or gone (false). */
  setOnCallScreen: (on: boolean) => void;
  /** Card ids the owner has seen on the call screen (the bar's "New on the call screen"). */
  seenCards: ReadonlySet<string>;
  /** The call just hung up while Polvo still writes it up, or null. */
  writeUp: WriteUp | null;
}

/**
 * A call that is over while Polvo still writes it up (the summary, then the card in its chat):
 * `done` settles once the hang-up got its answer. A message sent in that chat meanwhile would
 * reach the agent before the card, so the composer holds it until then (`useCallWriteUp`).
 */
export interface WriteUp {
  agentId: string;
  /** The chat it was placed from; null: the agent's main chat gets the card. */
  threadId: string | null;
  done: Promise<void>;
}

const LiveCallContext = createContext<LiveCallValue | null>(null);

const NO_VIEW = (): CallView | null => null;
const NO_SUBSCRIBE = () => () => undefined;

/** The session's view, kept current; null without a session. */
export function useSessionView(session: LiveSession | null): CallView | null {
  return useSyncExternalStore(
    session ? session.call.subscribe : NO_SUBSCRIBE,
    session ? session.call.view : NO_VIEW,
  );
}

/** The provider's whole surface: for the call screen and the call bar. */
export function useLiveCallControl(): LiveCallValue {
  const v = useContext(LiveCallContext);
  if (!v) throw new Error("useLiveCallControl outside LiveCallProvider");
  return v;
}

/** A card of the live call, as other code may read it. */
export interface LiveCallCard {
  id: string;
  kind: CallCard["kind"];
  title: string;
}

/** The live call, read-only. */
export interface LiveCallInfo {
  /** The call's id once the server started it (null while it starts). */
  callId: string | null;
  agentId: string;
  /** The status word, the call screen's own (Connecting, Listening, Thinking, Speaking, Muted). */
  state: CallStatus;
  /** The owner's microphone is muted. */
  muted: boolean;
  /** The agent's voice is silenced in this page. */
  voiceMuted: boolean;
  cards: LiveCallCard[];
  /**
   * The card in front: the one the call screen shows (it shows one at a time). The newest card
   * comes to the front; the owner's pick of a tab moves it; closing it hands the front to its
   * neighbour. Null when nothing is on screen.
   */
  focusedCardId: string | null;
  /** The owner is looking at the call screen. */
  onCallScreen: boolean;
}

/** The card the call screen shows in front (`OnScreen`'s rule). */
export const frontCardOf = (view: CallView): string | null =>
  view.deck.front ?? view.deck.cards[view.deck.cards.length - 1]?.id ?? null;

/**
 * The live call for any code that wants to know about it (the composer's microphone, the screen
 * context a later step reports): null when no call is going. Read-only.
 */
export function useLiveCall(): LiveCallInfo | null {
  const ctx = useContext(LiveCallContext);
  const session = ctx?.session ?? null;
  const view = useSessionView(session);
  const onCallScreen = ctx?.onCallScreen ?? false;
  return useMemo(() => {
    if (!session || !view || view.phase === "over") return null;
    return {
      callId: session.call.callId(),
      agentId: session.agentId,
      state: view.phase === "starting" ? "Connecting" : statusOf(view.now),
      muted: view.now.muted,
      voiceMuted: view.voiceMuted,
      cards: view.deck.cards.map((c) => ({ id: c.id, kind: c.kind, title: c.title })),
      focusedCardId: frontCardOf(view),
      onCallScreen,
    };
  }, [session, view, onCallScreen]);
}

/** Whether a call is going, without following its every change (for a screen that only cares). */
export function useIsOnCall(): boolean {
  const session = useContext(LiveCallContext)?.session ?? null;
  return useSyncExternalStore(session ? session.call.subscribe : NO_SUBSCRIBE, () =>
    session ? session.call.view().phase !== "over" : false,
  );
}

/**
 * The write-up a send in this chat waits for: the call's own chat, or any chat of its agent when
 * it was placed from none (the agent's main chat gets the card then). Null when nothing waits.
 */
export function useCallWriteUp(threadId: string, agentId: string | null): Promise<void> | null {
  const w = useContext(LiveCallContext)?.writeUp ?? null;
  if (!w) return null;
  return w.threadId === threadId || (w.threadId === null && w.agentId === agentId) ? w.done : null;
}

/** The chat a call goes back to. */
export const chatOfCall = (s: Pick<LiveSession, "agentId" | "threadId">): string =>
  s.threadId ? `/chat/${s.threadId}` : `/chats/${s.agentId}`;

/** Where the live call's screen is. */
export const screenOfCall = (s: Pick<LiveSession, "agentId" | "threadId">): string =>
  `/call/${s.agentId}${s.threadId ? `?thread=${encodeURIComponent(s.threadId)}` : ""}`;

/**
 * Ends the session when the tab closes (`pagehide`, with `keepalive`) and when the provider goes
 * (signed out, the app torn down). The hang-up on unmount waits a tick, so React's development
 * double mount does not end the call it just made.
 */
function useEndOnLeave(sessionRef: { current: LiveSession | null }) {
  useEffect(() => {
    const onPageHide = () => void sessionRef.current?.call.hangUp({ keepalive: true });
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [sessionRef]);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (pending.current) clearTimeout(pending.current);
    pending.current = null;
    const off = setLiveCallEnder(() => sessionRef.current?.call.hangUp() ?? Promise.resolve());
    return () => {
      off();
      pending.current = setTimeout(
        () => void sessionRef.current?.call.hangUp({ keepalive: true }),
        0,
      );
    };
  }, [sessionRef]);
}

/**
 * What is new on the call screen to the owner: card ids they saw there. Kept while they look
 * (adjusted as it draws, React's way of keeping state in step with what it is given).
 */
function useSeenCards(view: CallView | null, onCallScreen: boolean, sessionId: number | null) {
  const [seen, setSeen] = useState<{ of: number | null; ids: ReadonlySet<string> }>(() => ({
    of: sessionId,
    ids: new Set(),
  }));
  if (seen.of !== sessionId) setSeen({ of: sessionId, ids: new Set() });
  const showing = onCallScreen && view ? view.deck.cards.map((c) => c.id) : [];
  if (seen.of === sessionId && showing.some((id) => !seen.ids.has(id)))
    setSeen({ of: sessionId, ids: new Set([...seen.ids, ...showing]) });
  return seen.of === sessionId ? seen.ids : EMPTY_SEEN;
}
const EMPTY_SEEN: ReadonlySet<string> = new Set();

/** Holds the live call for the whole shell. Mounted once, in `Shell`. */
export function LiveCallProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<LiveSession | null>(null);
  const sessionRef = useRef<LiveSession | null>(null);
  const nextId = useRef(0);
  const [screens, setScreens] = useState(0);
  const screensRef = useRef(0);
  const onCallScreen = screens > 0;
  // Sessions whose end the owner saw on the call screen: no toast for those.
  const endSeen = useRef(new Set<number>());
  const navigate = useNavigate();
  const { toast } = useToast();
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  const view = useSessionView(session);
  const seenCards = useSeenCards(view, onCallScreen, session?.id ?? null);
  const [writeUp, setWriteUp] = useState<WriteUp | null>(null);
  const writeUpOf = useRef<number | null>(null);

  useEndOnLeave(sessionRef);

  const put = useCallback((next: LiveSession | null) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  /**
   * A call that is over, off the call screen, is forgotten. One that stopped on its own (dropped,
   * switched off, the agent hung up) while the owner was elsewhere says so in a toast, with the
   * way to its chat. Either way the chat is read again once Polvo has the hang-up, so its call
   * card shows.
   */
  const forget = useCallback(
    (s: LiveSession) => {
      if (sessionRef.current !== s) return;
      const v = s.call.view();
      if (v.problem && !endSeen.current.has(s.id)) {
        const words = problemWords(v.problem, v.agent?.name ?? "the agent");
        const chat = chatOfCall(s);
        toast({
          id: `call-${s.id}`,
          title: words.title,
          description: words.text,
          variant: "info",
          action: { label: "Open the chat", onClick: () => void navigate(chat) },
        });
      }
      void s.call
        .whenEnded()
        .then(() => qc.invalidateQueries({ queryKey: spaceKey(s.spaceId, "threads") }));
      put(null);
    },
    [toast, navigate, qc, put],
  );

  /** The call is over: its chat's sends wait until Polvo has written it up. */
  const noteWriteUp = useCallback((s: LiveSession) => {
    if (writeUpOf.current === s.id) return;
    writeUpOf.current = s.id;
    const w: WriteUp = { agentId: s.agentId, threadId: s.threadId, done: s.call.whenEnded() };
    setWriteUp(w);
    void w.done.then(() => setWriteUp((now) => (now === w ? null : now)));
  }, []);

  // The call ends: on its screen the screen shows how (and forgets it when the owner leaves);
  // anywhere else it is forgotten now.
  useEffect(() => {
    if (!session) return;
    return session.call.subscribe(() => {
      if (session.call.view().phase !== "over") return;
      noteWriteUp(session);
      if (screensRef.current > 0) endSeen.current.add(session.id);
      else forget(session);
    });
  }, [session, forget, noteWriteUp]);

  const start = useCallback<LiveCallValue["start"]>(
    (agentId, threadId, o = {}) => {
      const now = sessionRef.current;
      if (now) {
        const over = now.call.view().phase === "over";
        if (!over) return now.agentId === agentId ? now : null;
        if (now.agentId === agentId && !o.again) return now;
      }
      const call = createCallController({ agentId, threadId, deps: realCallDeps(startVoice) });
      const next: LiveSession = {
        id: ++nextId.current,
        agentId,
        threadId,
        spaceId: getActiveSpaceId(),
        call,
      };
      put(next);
      call.start();
      return next;
    },
    [put],
  );

  const setOnCallScreen = useCallback(
    (on: boolean) => {
      screensRef.current = Math.max(0, screensRef.current + (on ? 1 : -1));
      setScreens(screensRef.current);
      const s = sessionRef.current;
      if (screensRef.current === 0 && s && s.call.view().phase === "over") forget(s);
    },
    [forget],
  );

  // Another space: the call belongs to the one it was placed in. (Switching through the space
  // menu ends it first; this catches the other ways the space changes.)
  useEffect(() => {
    const s = sessionRef.current;
    if (s && s.spaceId !== spaceId) void s.call.hangUp();
  }, [spaceId]);

  const value = useMemo<LiveCallValue>(
    () => ({ session, start, onCallScreen, setOnCallScreen, seenCards, writeUp }),
    [session, start, onCallScreen, setOnCallScreen, seenCards, writeUp],
  );
  return <LiveCallContext.Provider value={value}>{children}</LiveCallContext.Provider>;
}
