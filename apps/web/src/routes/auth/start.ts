import { session } from "./steps";

/**
 * The first run after the account exists (`/start`): connect a program, then say hi to the main
 * agent. Pure: `Start.tsx` draws it. Nothing here is stored about progress; whether a program is
 * ready is asked of the server each time.
 */

/** What `/start` shows, worked out from the server each time it opens. */
export type StartStep = "connect" | "hi" | "done";

/** Kept for this tab only, written when `POST /api/setup` answers. Holds no secret. */
export interface StartHandoff {
  /** The agent the first message goes to; null when setup made none. */
  agentId: string | null;
  agentName: string;
  avatarSeed: string;
  firstMessage: string;
}

const KEY = "polvo.start.v1";

/**
 * `connect` while no program is ready, unless the owner chose "Do this later". `hi` while there is
 * a handoff to an agent setup made (its first message is not sent: sending removes it). Otherwise
 * `done`: `/`. Without a handoff (a reload in another tab, another device, an install set up long
 * ago) or without an agent (setup made the account but not the agent) there is no `hi`.
 */
export function startStep(o: {
  anyReady: boolean;
  handoff: StartHandoff | null;
  later: boolean;
}): StartStep {
  if (!o.anyReady && !o.later) return "connect";
  return o.handoff?.agentId ? "hi" : "done";
}

/** Anything stored may be stale or hand-edited: take only what has the right shape. */
export function readHandoff(storage: Storage | null = session()): StartHandoff | null {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return null;
    const o = JSON.parse(raw) as Record<string, unknown>;
    if (typeof o.agentName !== "string" || typeof o.firstMessage !== "string") return null;
    return {
      agentId: typeof o.agentId === "string" ? o.agentId : null,
      agentName: o.agentName,
      avatarSeed: typeof o.avatarSeed === "string" ? o.avatarSeed : "",
      firstMessage: o.firstMessage,
    };
  } catch {
    return null;
  }
}

export function writeHandoff(h: StartHandoff, storage: Storage | null = session()) {
  try {
    storage?.setItem(KEY, JSON.stringify(h));
  } catch {
    /* storage blocked: /start still connects, and the chat is there without the hello */
  }
}

export function clearHandoff(storage: Storage | null = session()) {
  try {
    storage?.removeItem(KEY);
  } catch {
    /* nothing to do */
  }
}
