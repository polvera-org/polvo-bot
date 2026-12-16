import type { SpaceFilesRoot } from "@polvo/shared";
import type { AgentAvatarState } from "@polvo/ui";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";

import {
  ApiError,
  useAgents,
  useThreads,
  useThreadsById,
  useWorkspaces,
  type Agent,
  type Thread,
  type Workspace,
} from "../api";
import { useAgentStatus } from "../api/agentProfile";
import { useSpaceRoots } from "../api/spaceFiles";
import { agentSeed } from "../lib/agents";
import { useIsPhone } from "../lib/viewport";
import {
  fileTabId,
  fileUrl,
  isFileTabId,
  parseFileTabId,
  parseFileUrl,
} from "../routes/folders/urls";
import {
  isSpaceTabId,
  parseSpaceFileUrl,
  parseSpaceTabId,
  spaceFileUrl,
  spaceTabId,
} from "../routes/folders/spaceUrls";
import { isChatFilesPath } from "../routes/folders/chatFileUrls";
import { subjectOf } from "./places";
import { rowStatus } from "./Roster";
import { faceOfThread } from "./status";
import { afterClose, useOpenTabs } from "./tabs";

/** The chat on screen in this window, from the URL (`/chat/:id` and anything under it). */
export function useActiveChatId(): string | null {
  return subjectOf(useLocation().pathname).threadId ?? null;
}

/**
 * The tab on screen in this window: a chat from `/chat/:id` (and anything under it), a file from
 * `/folders/:id/<path>`, or a space file from `/folders/space/<handle>/<path>`. Its tab id, or null.
 */
export function useActiveTabId(): string | null {
  const { pathname } = useLocation();
  const threadId = subjectOf(pathname).threadId;
  if (threadId) return threadId;
  const space = parseSpaceFileUrl(pathname);
  if (space) return spaceTabId(space);
  // `/folders/space` is not a folder: a bare root has no tab
  if (/^\/folders\/space(\/|$)/.test(pathname)) return null;
  // A file sent to a chat is no folder's file and opens no tab of its own (#717).
  if (isChatFilesPath(pathname)) return null;
  const file = parseFileUrl(pathname);
  return file ? fileTabId(file.workspaceId, file.path) : null;
}

/** Where a tab lives: a chat's URL, a file's, or a space file's. */
function urlOfTab(id: string): string {
  const space = parseSpaceTabId(id);
  if (space) return spaceFileUrl(space);
  const file = parseFileTabId(id);
  return file ? fileUrl(file.workspaceId, file.path) : `/chat/${id}`;
}

/**
 * The navigation state that closes a tab once the move off it commits. Closing the tab on screen
 * moves first and drops the tab after: a leave guard ("Leave without saving?") that keeps the
 * screen keeps its tab too, and its Leave replays the move, state and all.
 */
interface ClosesTab {
  closesTab: string;
}

const closesTabOf = (state: unknown): string | null =>
  typeof state === "object" &&
  state !== null &&
  "closesTab" in state &&
  typeof state.closesTab === "string"
    ? state.closesTab
    : null;

/** History entries whose tab close was done: back onto one does not close the tab again. */
const closesDone = new Set<string>();

/**
 * What the app knows about each open chat: the thread list first (refreshed every 4 s, it carries
 * every main chat and each agent's newest chats), then each chat it does not carry read on its
 * own, with the cache key `useThread` uses. A chat that answers 404 is `gone`. A file or space
 * file tab id is never asked for: it is not a thread.
 */
export function useTabThreads(ids: readonly string[]): {
  threads: Map<string, Thread>;
  gone: Set<string>;
} {
  const all = useThreads();
  const threads = new Map<string, Thread>();
  for (const t of all.data ?? []) threads.set(t.id, t);
  const missing = all.isPending
    ? []
    : ids.filter((id) => !isFileTabId(id) && !isSpaceTabId(id) && !threads.has(id));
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
  kind: "agent" | "routine" | "deleted" | "loading" | "file" | "space";
  /** The file, for a file tab. */
  file: { workspaceId: string; path: string } | null;
  /** The root a space file tab belongs to (an agent's memory or shared knowledge); null until known. */
  spaceRoot: SpaceFilesRoot | null;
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

/** A file's tab: its name, the folder it is in, and the words for both. */
export function describeFileTab(
  id: string,
  workspaces: readonly Workspace[] | undefined,
  at = 0,
): OpenChat {
  const ref = parseFileTabId(id);
  const path = ref?.path ?? id;
  const label = path.split("/").pop() || path;
  const detail = workspaces?.find((w) => w.id === ref?.workspaceId)?.name ?? null;
  return {
    id,
    at,
    thread: undefined,
    kind: "file",
    file: ref,
    spaceRoot: null,
    agentId: null,
    seed: "",
    face: "idle",
    label,
    detail,
    status: null,
    unread: 0,
    title: detail ? `${label} · ${detail}` : label,
    spoken: detail ? `${label}, in ${detail}` : label,
  };
}

/**
 * A space file's tab: its name and, after it, whose file it is: the agent's name or "Shared
 * knowledge". The root's handle is never shown; until the roots are read there is only the name.
 */
export function describeSpaceTab(
  id: string,
  roots: readonly SpaceFilesRoot[] | undefined,
  at = 0,
): OpenChat {
  const path = parseSpaceTabId(id) ?? id;
  const root = roots?.find((r) => r.handle === path.split("/")[0]) ?? null;
  const label = path.split("/").pop() || path;
  const detail = root?.label ?? null;
  return {
    id,
    at,
    thread: undefined,
    kind: "space",
    file: null,
    spaceRoot: root,
    agentId: null,
    seed: root?.avatarSeed ?? "",
    face: "idle",
    label,
    detail,
    status: null,
    unread: 0,
    title: detail ? `${label} · ${detail}` : label,
    spoken: detail ? `${label}, in ${detail}` : label,
  };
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
      file: null,
      spaceRoot: null,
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
    file: null,
    spaceRoot: null,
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
  const active = useActiveTabId();
  const navigate = useNavigate();
  const phone = useIsPhone();
  const { threads, gone } = useTabThreads(store.tabs.map((t) => t.id));
  const agents = useAgents().data;
  const workspaces = useWorkspaces().data;
  const spaceRoots = useSpaceRoots().data?.roots;
  const paused = new Set(
    (useAgentStatus().data ?? []).filter((s) => s.paused).map((s) => s.agentId),
  );
  const chats = store.tabs
    .filter((t) => !gone.has(t.id) && !(threads.get(t.id)?.archived === true && t.id !== active))
    .map((t) => {
      if (isFileTabId(t.id)) return describeFileTab(t.id, workspaces, t.at);
      if (isSpaceTabId(t.id)) return describeSpaceTab(t.id, spaceRoots, t.at);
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
    const url = urlOfTab(id);
    if (pathname !== url) void navigate(url, { replace: phone });
  };

  /**
   * Rows 7 to 9. A tab off screen goes at once. The tab on screen moves first, with replace so
   * Back skips it, and goes once the move commits (`useKeepTabs`): a screen whose leave guard
   * keeps it keeps its tab.
   */
  const close = (id: string) => {
    if (id !== active) {
      store.close(id);
      return;
    }
    const next = afterClose(chats, id);
    const state: ClosesTab = { closesTab: id };
    if (next) void navigate(urlOfTab(next), { replace: true, state });
    else {
      const home = parseFileTabId(id) || isSpaceTabId(id) ? "/folders" : "/";
      void navigate(home, { replace: true, state });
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
 * - Arrive: the chat or file on screen has a tab (a file only in a folder that is listed, a space
 *   file only under a root that exists).
 * - Prune: a chat that answers 404 loses its tab, and an archived one once it is off screen; a file
 *   tab goes when its folder is no longer listed, a space file tab when its root is gone.
 * - Close: the tab a close moved off (`useOpenChats().close`) goes once that move commits.
 */
export function useKeepTabs(): void {
  const { spaceId, tabs, remoteRev, open, close, prune } = useOpenTabs();
  const location = useLocation();
  const closing = closesTabOf(location.state);
  const active = useActiveTabId();
  const { threads, gone } = useTabThreads(tabs.map((t) => t.id));
  const workspaces = useWorkspaces().data;
  const listed = workspaces ? new Set(workspaces.map((w) => w.id)) : null;
  const roots = useSpaceRoots().data?.roots;
  const rootHandles = roots ? new Set(roots.map((r) => r.handle)) : null;
  const rootOf = (id: string) => parseSpaceTabId(id)?.split("/")[0] ?? null;
  const activeFile = active ? parseFileTabId(active) : null;
  const activeRoot = active ? rootOf(active) : null;
  // A file opens a tab once its folder is known to exist, a space file once its root is; until
  // the list is read it waits.
  const canOpen =
    (!activeFile || (listed?.has(activeFile.workspaceId) ?? false)) &&
    (activeRoot === null || (rootHandles?.has(activeRoot) ?? false));
  /** Chats known to be gone, per space: arriving at one again does not bring its tab back. */
  const goneSeen = useRef(new Set<string>());
  /** The arrival last counted, so another window's change only adds a missing tab back. */
  const arrived = useRef<string | null>(null);

  // A close's move committed: its tab goes now, once per history entry.
  useLayoutEffect(() => {
    if (!closing || closesDone.has(location.key)) return;
    closesDone.add(location.key);
    close(closing);
  }, [closing, location.key, close]);

  // Keyed on the URL and on other windows' changes, never on the set itself: closing the selected
  // tab changes the set one render before the URL moves, and an effect on the set would put the
  // tab straight back.
  useLayoutEffect(() => {
    if (!spaceId || !active || !canOpen) {
      arrived.current = null;
      return;
    }
    const key = `${spaceId}/${active}`;
    if (goneSeen.current.has(key)) return;
    // A new arrival refreshes the tab's `at`; a change from another window only adds it back (a
    // write here would be echoed by the other window).
    open(active, arrived.current !== key);
    arrived.current = key;
  }, [spaceId, active, canOpen, remoteRev, open]);

  const goneKey = [...gone].join(" ");
  const dropKey = tabs
    .filter((t) => {
      const file = parseFileTabId(t.id);
      if (file) return listed !== null && !listed.has(file.workspaceId);
      const root = rootOf(t.id);
      if (root !== null) return rootHandles !== null && !rootHandles.has(root);
      return gone.has(t.id) || (t.id !== active && threads.get(t.id)?.archived === true);
    })
    .map((t) => t.id)
    .join(" ");
  useEffect(() => {
    for (const id of goneKey.split(" ")) if (id) goneSeen.current.add(`${spaceId}/${id}`);
    if (dropKey) prune(dropKey.split(" "));
  }, [spaceId, goneKey, dropKey, prune]);
}
