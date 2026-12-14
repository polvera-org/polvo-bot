import type { AgentAvatarState } from "@polvo/ui";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";

import { ApiError, useAgents, useThreads, useThreadsById, type Agent, type Thread } from "../api";
import { useAgentStatus } from "../api/agentProfile";
import { agentSeed } from "../lib/agents";
import { useIsPhone } from "../lib/viewport";
import { subjectOf } from "./places";
import { rowStatus } from "./Roster";
import { faceOfThread } from "./status";
import { afterClose, useOpenTabs } from "./tabs";

/** The chat on screen in this window, from the URL (`/chat/:id` and anything under it). */
export function useActiveChatId(): string | null {
  return subjectOf(useLocation().pathname).threadId ?? null;
}

/**
 * What the app knows about each open chat: the thread list first (refreshed every 4 s, it carries
 * every main chat and each agent's newest chats), then each chat it does not carry read on its
 * own, with the cache key `useThread` uses. A chat that answers 404 is `gone`.
 */
export function useTabThreads(ids: readonly string[]): {
  threads: Map<string, Thread>;
  gone: Set<string>;
} {
  const all = useThreads();
  const threads = new Map<string, Thread>();
  for (const t of all.data ?? []) threads.set(t.id, t);
  const missing = all.isPending ? [] : ids.filter((id) => !threads.has(id));
  const fetched = useThreadsById(missing);
  const gone = new Set<string>();
  missing.forEach((id, i) => {
    const res = fetched[i];
    if (res?.data) threads.set(id, res.data);
    else if (res?.error instanceof ApiError && res.error.status === 404) gone.add(id);
  });
  return { threads, gone };
}

/** One open chat, as its tab and the "Open chats" menu show it. */
export interface OpenChat {
  id: string;
  /** When its tab was last on screen (ms); 0 when not known. */
  at: number;
  thread: Thread | undefined;
  kind: "agent" | "routine" | "deleted" | "loading";
  /** The agent whose chat it is, for an agent's chat. */
  agentId: string | null;
  seed: string;
  face: AgentAvatarState;
  /** The agent's name, or the routine's or deleted agent's title. */
  label: string;
  /** Dim, after the label: the chat's own title, for a chat that is not the agent's main one. */
  detail: string | null;
  /** The state in words ("needs your OK"), or null when there is nothing to say. */
  status: string | null;
  unread: number;
  /** "Zine Editor · Cover ideas". */
  title: string;
  /** Everything in words, the way a sidebar row says it: "Zine Editor, Cover ideas, needs your OK". */
  spoken: string;
}

/** Label, detail, face and words of a tab (docs/plans/chat-shell.design.md, section 2). */
export function describeTab(
  id: string,
  thread: Thread | undefined,
  agent: Agent | undefined,
  paused = false,
  at = 0,
): OpenChat {
  if (!thread) {
    return {
      id,
      at,
      thread,
      kind: "loading",
      agentId: null,
      seed: "",
      face: "idle",
      label: "…",
      detail: null,
      status: null,
      unread: 0,
      title: "…",
      spoken: "A chat, still loading",
    };
  }
  const kind = thread.agentDeleted ? "deleted" : thread.kind === "routine" ? "routine" : "agent";
  const label = kind === "agent" ? (agent?.name ?? thread.title) : thread.title;
  const detail = kind === "agent" && agent && thread.isDefault === false ? thread.title : null;
  const status = rowStatus(thread, agent, paused).spoken;
  const unread = thread.unreadCount;
  return {
    id,
    at,
    thread,
    kind,
    agentId: kind === "agent" ? thread.agentId : null,
    seed:
      kind === "agent" && agent
        ? agentSeed(agent)
        : agentSeed({ name: thread.title, avatarSeed: null }),
    face: faceOfThread(thread, paused),
    label,
    detail,
    status,
    unread,
    title: detail ? `${label} · ${detail}` : label,
    spoken: [label, detail, status, unread > 0 ? `${unread} new` : null].filter(Boolean).join(", "),
  };
}

/**
 * The open chats of this space in strip order, with what each one says, and the ways to move
 * between them and close them (docs/plans/chat-shell.design.md, rows 5 and 7 to 11). A chat known
 * to be gone is left out at once; an archived one too, unless it is on screen.
 */
export function useOpenChats() {
  const store = useOpenTabs();
  const { pathname } = useLocation();
  const active = subjectOf(pathname).threadId ?? null;
  const navigate = useNavigate();
  const phone = useIsPhone();
  const { threads, gone } = useTabThreads(store.tabs.map((t) => t.id));
  const agents = useAgents().data;
  const paused = new Set(
    (useAgentStatus().data ?? []).filter((s) => s.paused).map((s) => s.agentId),
  );
  const chats = store.tabs
    .filter((t) => !gone.has(t.id) && !(threads.get(t.id)?.archived === true && t.id !== active))
    .map((t) => {
      const thread = threads.get(t.id);
      const agent = agents?.find((a) => a.id === thread?.agentId);
      const isPaused = thread?.agentId ? paused.has(thread.agentId) : false;
      return describeTab(t.id, thread, agent, isPaused, t.at);
    });
  const activeChat = chats.find((c) => c.id === active);

  const focusNewChat = () =>
    // The bar's "+" (`data-shell-new-chat`), once the menu that asked has handed focus back.
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>("[data-shell-new-chat]")?.focus(),
    );

  /** Row 5: switching pushes, so Back returns to what you were looking at (phone: replace). */
  const select = (id: string) => {
    if (pathname !== `/chat/${id}`) void navigate(`/chat/${id}`, { replace: phone });
  };

  /** Rows 7 to 9. The set is saved first; the URL follows with replace, so Back skips it. */
  const close = (id: string) => {
    if (id !== active) {
      store.close(id);
      return;
    }
    const next = afterClose(chats, id);
    store.close(id);
    if (next) void navigate(`/chat/${next}`, { replace: true });
    else {
      void navigate("/", { replace: true });
      focusNewChat();
    }
  };

  /** Row 10. */
  const closeOthers = () => {
    if (activeChat) store.closeOthers(activeChat.id);
  };

  /** Row 11. */
  const closeAll = () => {
    store.closeAll();
    if (active) void navigate("/", { replace: true });
    focusNewChat();
  };

  /** Drag in the strip: the order is saved in this browser, and other windows follow. */
  const reorder = (ids: readonly string[]) => store.reorder(ids);

  return { chats, active, activeChat, select, close, closeOthers, closeAll, reorder };
}

/**
 * Keeps the invariants of the open set (docs/plans/chat-shell.design.md, section 4). Mounted once,
 * by the shell, on every width: the phone has no strip but still keeps the set.
 *
 * - Arrive: the chat on screen has a tab.
 * - Prune: a chat that answers 404 loses its tab, and an archived one once it is off screen.
 */
export function useKeepTabs(): void {
  const { spaceId, tabs, remoteRev, open, prune } = useOpenTabs();
  const active = useActiveChatId();
  const { threads, gone } = useTabThreads(tabs.map((t) => t.id));
  /** Chats known to be gone, per space: arriving at one again does not bring its tab back. */
  const goneSeen = useRef(new Set<string>());
  /** The arrival last counted, so another window's change only adds a missing tab back. */
  const arrived = useRef<string | null>(null);

  // Keyed on the URL and on other windows' changes, never on the set itself: closing the selected
  // tab changes the set one render before the URL moves, and an effect on the set would put the
  // tab straight back.
  useLayoutEffect(() => {
    if (!spaceId || !active) {
      arrived.current = null;
      return;
    }
    const key = `${spaceId}/${active}`;
    if (goneSeen.current.has(key)) return;
    // A new arrival refreshes the tab's `at`; a change from another window only adds it back (a
    // write here would be echoed by the other window).
    open(active, arrived.current !== key);
    arrived.current = key;
  }, [spaceId, active, remoteRev, open]);

  const goneKey = [...gone].join(" ");
  const dropKey = tabs
    .filter((t) => gone.has(t.id) || (t.id !== active && threads.get(t.id)?.archived === true))
    .map((t) => t.id)
    .join(" ");
  useEffect(() => {
    for (const id of goneKey.split(" ")) if (id) goneSeen.current.add(`${spaceId}/${id}`);
    if (dropKey) prune(dropKey.split(" "));
  }, [spaceId, goneKey, dropKey, prune]);
}
