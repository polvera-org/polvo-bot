import {
  MAX_CALL_CARD_ID,
  MAX_CALL_CARD_TITLE,
  MAX_CALL_SCREEN_CARDS,
  MAX_CALL_SCREEN_LABEL,
  type CallScreen,
} from "@polvo/shared";
import { useEffect, useRef } from "react";
import { useLocation } from "react-router";

import { ApiError, useAgents } from "../api";
import { reportCallScreen } from "../api/calls";
import { useShownScreenName } from "../lib/title";
import { useLiveCall, type LiveCallInfo } from "./LiveCall";
import { AREA_NAMES, areaOf, subjectOf } from "./places";
import { describeTab, useTabThreads } from "./useTabThreads";

/**
 * What the owner sees, told to the live call's agent (issue #64, round 2; docs/voice.md, "What the
 * agent knows about your screen"): whether the call screen is in front, the area of the app and the
 * name the chrome shows for it, the call screen's cards and the one in front. Never what a page
 * holds. Sent once the call connects, then on each change, never on a timer.
 */

/** A change waits this long for the next one, so a burst of changes is one report. */
export const REPORT_DEBOUNCE_MS = 400;
/**
 * At least this long between two reports, whatever changes: 24 a minute at most, well under the
 * server's `CALL_SCREEN_REPORTS_PER_MINUTE` (30; a test holds the two together). The latest state
 * wins.
 */
export const REPORT_MIN_GAP_MS = 2500;
/** A report the network lost is sent again once, this much later. */
export const REPORT_RETRY_MS = 5000;
/** The wait after a 429 that did not say how long (`retry-after`). */
export const REPORT_RATE_WAIT_MS = 10_000;

/** `s` at most `max` characters, an ellipsis marking the cut (never half a surrogate pair). */
function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  let head = s.slice(0, max - 1);
  if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
  return `${head}…`;
}

/**
 * A report within the schema's limits, so a long title never turns into a 400: the 12 newest
 * cards, titles to 120 characters, the page's name to 80. A card in front that was left out (or an
 * id too long to send) is none.
 */
export function trimCallScreen(screen: CallScreen): CallScreen {
  const cards = screen.cards
    .filter((c) => c.id !== "" && c.id.length <= MAX_CALL_CARD_ID)
    .slice(-MAX_CALL_SCREEN_CARDS)
    .map((c) => ({ id: c.id, kind: c.kind, title: cut(c.title, MAX_CALL_CARD_TITLE) }));
  const front = screen.focusedCardId;
  return {
    onCallScreen: screen.onCallScreen,
    page: { area: screen.page.area, label: cut(screen.page.label, MAX_CALL_SCREEN_LABEL) },
    cards,
    focusedCardId: front !== null && cards.some((c) => c.id === front) ? front : null,
  };
}

export interface ScreenReporter {
  /** The screen now. Sent when it differs from the last one sent, within the timing rules. */
  update(screen: CallScreen): void;
  /** No more reports (the call ended, or the reporter went). */
  stop(): void;
}

/** A failure the network caused, not an answer from the server. */
const isNetwork = (err: unknown) =>
  !(err instanceof ApiError) || err.status === 0 || err.code === "network_error";

/**
 * Sends the latest screen through `send`, one report at a time: the first at once, later ones
 * after `REPORT_DEBOUNCE_MS` of quiet and never within `REPORT_MIN_GAP_MS` of the last. A state
 * equal to the last one sent is not sent again. A 404 (the call is over) stops it; a 429 waits
 * `retry-after`, then sends the latest; a network failure sends the latest once more after
 * `REPORT_RETRY_MS`; any other refusal drops that state until the screen changes. Quiet: no
 * toast, nothing thrown.
 */
export function createScreenReporter(send: (screen: CallScreen) => Promise<void>): ScreenReporter {
  let latest: { key: string; screen: CallScreen } | null = null;
  /** The last state the server took. */
  let sentKey: string | null = null;
  /** A state the server refused, or the network lost twice: not sent again until it changes. */
  let droppedKey: string | null = null;
  /** A state already sent again once after a network failure. */
  let retriedKey: string | null = null;
  let lastAt: number | null = null;
  /** No report before this (a 429's `retry-after`, a network retry's wait). */
  let notBefore = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let busy = false;
  let stopped = false;

  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const due = () => latest !== null && latest.key !== sentKey && latest.key !== droppedKey;

  function plan(quiet: number) {
    if (stopped || busy) return;
    if (!due()) {
      clear();
      return;
    }
    const now = Date.now();
    const gap = lastAt === null ? 0 : lastAt + REPORT_MIN_GAP_MS - now;
    clear();
    timer = setTimeout(() => void flush(), Math.max(quiet, gap, notBefore - now, 0));
  }

  async function flush() {
    timer = null;
    if (stopped || busy || !latest || !due()) return;
    const now = Date.now();
    const gate = Math.max(lastAt === null ? 0 : lastAt + REPORT_MIN_GAP_MS, notBefore);
    if (now < gate) {
      timer = setTimeout(() => void flush(), gate - now);
      return;
    }
    const { key, screen } = latest;
    busy = true;
    lastAt = now;
    try {
      await send(screen);
      sentKey = key;
      retriedKey = null;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        stopped = true;
        clear();
        return;
      }
      if (err instanceof ApiError && err.status === 429) {
        notBefore =
          Date.now() +
          (err.retryAfterS !== undefined ? err.retryAfterS * 1000 : REPORT_RATE_WAIT_MS);
      } else if (isNetwork(err) && retriedKey !== key) {
        retriedKey = key;
        notBefore = Date.now() + REPORT_RETRY_MS;
      } else {
        droppedKey = key;
      }
    } finally {
      busy = false;
    }
    plan(0);
  }

  return {
    update(screen) {
      if (stopped) return;
      const trimmed = trimCallScreen(screen);
      const key = JSON.stringify(trimmed);
      if (latest?.key === key) return;
      latest = { key, screen: trimmed };
      plan(lastAt === null ? 0 : REPORT_DEBOUNCE_MS);
    },
    stop() {
      stopped = true;
      clear();
    },
  };
}

/** `/chat/<id>` itself (not a run under it): the chat's name comes from its tab. */
const CHAT_SCREEN = /^\/chat\/[^/]+\/?$/;

/**
 * Where the owner is: the area of the path, and the name the chrome shows for it. A chat is
 * "Chat with <agent>" (with the chat's own title after a dot when it is not the agent's main one),
 * the way its tab names it; any other screen is the name it shows at its top (an agent's name, a
 * published page's title, "Settings"); a screen that gave none is its area's plain name. Read from
 * what the app already has: no request of its own.
 */
export function useScreenPage(): CallScreen["page"] {
  const { pathname } = useLocation();
  const area = areaOf(pathname);
  const shown = useShownScreenName(pathname);
  const threadId = CHAT_SCREEN.test(pathname) ? (subjectOf(pathname).threadId ?? null) : null;
  const { threads } = useTabThreads(threadId ? [threadId] : []);
  const agents = useAgents().data;
  if (threadId) {
    const thread = threads.get(threadId);
    const tab = describeTab(
      threadId,
      thread,
      agents?.find((a) => a.id === thread?.agentId),
    );
    if (tab.kind === "agent")
      return { area, label: `Chat with ${tab.label}${tab.detail ? ` · ${tab.detail}` : ""}` };
    if (tab.kind !== "loading") return { area, label: tab.label };
  }
  return { area, label: shown ?? AREA_NAMES[area] };
}

/** Reports one connected call's screen until it ends (a new call is a new reporter). */
function Reporter({ callId, live }: { callId: string; live: LiveCallInfo }) {
  const page = useScreenPage();
  const reporter = useRef<ScreenReporter | null>(null);
  useEffect(() => {
    const r = createScreenReporter((screen) => reportCallScreen(callId, screen));
    reporter.current = r;
    return () => {
      r.stop();
      reporter.current = null;
    };
  }, [callId]);
  const screen: CallScreen = {
    onCallScreen: live.onCallScreen,
    page,
    cards: live.cards,
    focusedCardId: live.focusedCardId,
  };
  // Keyed on the content: a redraw that changed nothing the report carries does nothing.
  const key = JSON.stringify(screen);
  useEffect(() => {
    reporter.current?.update(JSON.parse(key) as CallScreen);
  }, [key]);
  return null;
}

/**
 * Tells the live call's agent what the owner sees, wherever they are. Mounted by the shell beside
 * the live call (`Shell`): nothing while no call is going, or before it connects.
 */
export function ScreenReport() {
  const live = useLiveCall();
  if (!live?.callId || live.state === "Connecting") return null;
  return <Reporter key={live.callId} callId={live.callId} live={live} />;
}
