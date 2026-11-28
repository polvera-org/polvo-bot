// What the call screen shows, worked out from what it knows: the character's state and the status
// line, the screen tools' cards, and the plain words of each way a call can stop. Pure, so the
// rules are tested without a voice.
import type { CharacterState } from "@polvo/character";

import type { CallClientTools, CallRefusal } from "../../api";

/**
 * The navigation state of a press on Call (the chat's Call button): only that starts a call when
 * the call screen opens. A plain visit to `/call/:agentId` (an address typed, Back or forward, a
 * reload) shows the Call button instead, so the microphone never opens on its own. The call
 * screen clears it from the history entry once read: it starts one call, once.
 */
export const START_CALL = { startCall: true } as const;

/** Whether a location's state is a press on Call. */
export const asksToStartCall = (state: unknown): boolean =>
  typeof state === "object" && state !== null && (state as { startCall?: unknown }).startCall === true;

/** What the call is doing now, as the screen tracks it. */
export interface CallNow {
  /** The voice is connected. */
  connected: boolean;
  /** The agent is talking (the SDK's `speaking` mode). */
  speaking: boolean;
  /** The talker has the owner's words and is working on a reply (the `thinking` event). */
  thinking: boolean;
  /** The owner's microphone is muted. */
  muted: boolean;
}

/**
 * The character's state. Talking wins; then thinking; listening only while the owner can be heard.
 * Before the call connects, and while muted, the agent is idle.
 */
export function characterStateOf(n: CallNow): CharacterState {
  if (!n.connected) return "idle";
  if (n.speaking) return "talking";
  if (n.thinking) return "thinking";
  return n.muted ? "idle" : "listening";
}

export type CallStatus = "Connecting" | "Listening" | "Thinking" | "Speaking" | "Muted";

/** The status line under the character. */
export function statusOf(n: CallNow): CallStatus {
  if (!n.connected) return "Connecting";
  if (n.speaking) return "Speaking";
  if (n.thinking) return "Thinking";
  return n.muted ? "Muted" : "Listening";
}

/* ---- the screen tools' cards ---- */

export interface Source {
  title: string;
  url: string;
  note?: string;
}

export type CallCard =
  | { id: string; kind: "page"; title: string; markdown: string }
  | { id: string; kind: "sources"; title: string; sources: Source[] };

/** What is on screen: the cards in the order they came, and the one in front. */
export interface Deck {
  cards: CallCard[];
  front: string | null;
}

export const EMPTY_DECK: Deck = { cards: [], front: null };

/** The most links a sources card shows. */
export const MAX_SOURCES = 6;

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** A web address worth a link: http or https, nothing else. */
function webAddress(v: unknown): string | null {
  const s = text(v);
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

export const addCard = (d: Deck, card: CallCard): Deck => ({
  cards: [...d.cards, card],
  front: card.id,
});

export function closeCard(d: Deck, id: string): Deck {
  const i = d.cards.findIndex((c) => c.id === id);
  if (i < 0) return d;
  const cards = d.cards.filter((c) => c.id !== id);
  const front = d.front === id ? (cards[Math.min(i, cards.length - 1)]?.id ?? null) : d.front;
  return { cards, front };
}

/**
 * The screen tools (`show_page`, `show_sources`, `close_card`), as ElevenLabs runs them in the
 * page. The names and arguments are the plugin's `SCREEN_TOOLS`. Each answers the agent in a short
 * sentence; nothing the agent sends becomes markup (pages are drawn by the kit's Markdown).
 */
export function screenTools(o: {
  deck: () => Deck;
  setDeck: (d: Deck) => void;
  newId: () => string;
}): CallClientTools {
  return {
    show_page(args) {
      const markdown = text(args.markdown);
      if (!markdown) return "Nothing shown: the page was empty.";
      const title = text(args.title) || "Page";
      o.setDeck(addCard(o.deck(), { id: o.newId(), kind: "page", title, markdown }));
      return `"${title}" is on the owner's screen.`;
    },
    show_sources(args) {
      const list = Array.isArray(args.sources) ? (args.sources as unknown[]) : [];
      const sources = list
        .flatMap((s): Source[] => {
          if (typeof s !== "object" || s === null) return [];
          const r = s as Record<string, unknown>;
          const url = webAddress(r.url);
          if (!url) return [];
          const note = text(r.note);
          return [{ url, title: text(r.title) || url, ...(note ? { note } : {}) }];
        })
        .slice(0, MAX_SOURCES);
      if (!sources.length) return "Nothing shown: no source had a web address.";
      const title = text(args.title) || "Sources";
      o.setDeck(addCard(o.deck(), { id: o.newId(), kind: "sources", title, sources }));
      return `${sources.length} ${sources.length === 1 ? "link is" : "links are"} on the owner's screen.`;
    },
    close_card(args) {
      const d = o.deck();
      if (!d.cards.length) return "Nothing was on screen.";
      if (args.which === "all") {
        o.setDeck(EMPTY_DECK);
        return "The screen is clear.";
      }
      const card = d.cards.find((c) => c.id === d.front) ?? d.cards[d.cards.length - 1]!;
      o.setDeck(closeCard(d, card.id));
      return `Closed "${card.title}".`;
    },
  };
}

/* ---- when a call stops ---- */

/** Why the screen is not (or no longer) on a call. */
export type CallProblem =
  | { kind: "refused"; reason: CallRefusal; message: string }
  | { kind: "start_failed"; message: string }
  | { kind: "mic_denied" }
  | { kind: "connection_lost" }
  | { kind: "calls_off" }
  | { kind: "agent_ended" }
  | { kind: "ended" };

/** The title and the line under it, in plain words. */
export function problemWords(p: CallProblem, agentName: string): { title: string; text: string } {
  switch (p.kind) {
    case "refused":
      return { title: "The call cannot start now", text: p.message };
    case "start_failed":
      return { title: "The call did not start", text: p.message };
    case "mic_denied":
      return {
        title: "The microphone is blocked",
        text: "The browser did not let this page use the microphone. Allow it in the site settings, then call again.",
      };
    case "connection_lost":
      return {
        title: "The call dropped",
        text: "The connection was lost. Call again, or go back to the chat.",
      };
    case "calls_off":
      return {
        title: "Calls were switched off",
        text: "Calls are off in this space now, so the call ended. They can be switched on in the Voice calls plugin's settings.",
      };
    case "agent_ended":
      return { title: "The call ended", text: `${agentName} ended the call.` };
    case "ended":
      return { title: "The call ended", text: "Polvo ended the call on its side." };
  }
}

/** Whether calling again can work from here (not while calls are off or the agent refuses). */
export const canCallAgain = (p: CallProblem): boolean =>
  p.kind !== "calls_off" && !(p.kind === "refused" && p.reason !== "too_many_calls");
