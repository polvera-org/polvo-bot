import { useEffect, useState } from "react";

/** How many chats besides the main one stay open as tabs; opening one more drops the oldest. */
export const MAX_TABS = 8;

const keyOf = (agentId: string) => `polvo.chatTabs.${agentId}`;

/** The chats open as tabs for one agent on this device, in tab order. Never the main chat. */
export function readTabs(agentId: string): string[] {
  try {
    const raw = localStorage.getItem(keyOf(agentId));
    const ids: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeTabs(agentId: string, ids: string[]) {
  try {
    localStorage.setItem(keyOf(agentId), JSON.stringify(ids));
  } catch {
    // Private window or storage off: the tabs last for this visit only.
  }
}

/** Adds a chat at the end, unless it is already open. Over the cap, the first tab goes. */
export function withTab(ids: readonly string[], id: string): string[] {
  if (ids.includes(id)) return [...ids];
  const next = [...ids, id];
  return next.length > MAX_TABS ? next.slice(next.length - MAX_TABS) : next;
}

export function withoutTab(ids: readonly string[], id: string): string[] {
  return ids.filter((x) => x !== id);
}

/**
 * Closes a chat's tab without the strip on screen: archiving a chat (from its "…" menu or the All
 * chats page) frees its slot.
 */
export function forgetTab(agentId: string, id: string): void {
  const ids = readTabs(agentId);
  if (ids.includes(id)) writeTabs(agentId, withoutTab(ids, id));
}

/**
 * The open tabs for an agent. `current` (the chat on screen, when it is not the main one) is
 * opened as a tab on its own, however you got to it: sidebar, link or notification.
 *
 * The strip is mounted once per chat (the chat screen is keyed by its id), so the agent and the
 * chat on screen do not change while it lives. Every change is written to the device at once,
 * not in an effect: closing the tab on screen goes to another chat, whose strip reads the list
 * before this one would have run an effect.
 */
export function useChatTabs(agentId: string, current: string | undefined) {
  const [ids, setIds] = useState(() => {
    const saved = readTabs(agentId);
    return current ? withTab(saved, current) : saved;
  });

  // The chat on screen joins the saved list. Writing the same list again is harmless.
  useEffect(() => {
    if (current) writeTabs(agentId, withTab(readTabs(agentId), current));
  }, [agentId, current]);

  const close = (id: string) => {
    const next = withoutTab(ids, id);
    writeTabs(agentId, next);
    setIds(next);
  };
  return { ids, close };
}
