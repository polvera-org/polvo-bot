import { useCallback, useEffect, useState } from "react";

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
 * The open tabs for an agent. `current` (the chat on screen, when it is not the main one) is
 * opened as a tab on its own, however you got to it: sidebar, link or notification.
 */
export function useChatTabs(agentId: string, current: string | undefined) {
  const opened = (ids: readonly string[]) => (current ? withTab(ids, current) : [...ids]);
  const [tabs, setTabs] = useState(() => ({ agentId, current, ids: opened(readTabs(agentId)) }));

  // Adjusted while rendering, not in an effect: another agent reads its own tabs, and a chat that
  // comes on screen joins them. Only a new `current` adds it, so closing the open tab sticks.
  if (tabs.agentId !== agentId || tabs.current !== current) {
    setTabs({
      agentId,
      current,
      ids: opened(tabs.agentId === agentId ? tabs.ids : readTabs(agentId)),
    });
  }

  useEffect(() => writeTabs(tabs.agentId, tabs.ids), [tabs]);

  const close = useCallback(
    (id: string) => setTabs((now) => ({ ...now, ids: withoutTab(now.ids, id) })),
    [],
  );
  return { ids: tabs.ids, close };
}
