import type { SpaceFilesRoot } from "@polvo/shared";
import type { AgentAvatarState } from "@polvo/ui";
import { useLocation } from "react-router";

import {
  ApiError,
  useThreads,
  useThreadsById,
  type Agent,
  type Thread,
  type Workspace,
} from "../api";
import { agentSeed } from "../lib/agents";
import { isSpaceTabId, parseSpaceTabId } from "../routes/folders/spaceUrls";
import { isChangeContentId, parseChangeContentId } from "../routes/folders/changeUrls";
import { isFileTabId, parseFileTabId } from "../routes/folders/urls";
import { subjectOf } from "./places";
import { rowStatus } from "./Roster";
import { faceOfThread } from "./status";

/** The chat on screen in this window, from the URL (`/chat/:id` and anything under it). */
export function useActiveChatId(): string | null {
  return subjectOf(useLocation().pathname).threadId ?? null;
}

/**
 * What the app knows about each open chat: the thread list first (refreshed every 4 s, it carries
 * every main chat and each agent's newest chats), then each chat it does not carry read on its
 * own, with the cache key `useThread` uses. A chat that answers 404 is `gone`. A file, space file
 * or change tab id is never asked for: it is not a thread.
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
    : ids.filter(
        (id) => !isFileTabId(id) && !isSpaceTabId(id) && !isChangeContentId(id) && !threads.has(id),
      );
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
 * A chat's change to a file, as a tab: the file's name, and after it "Changes" (the chat's own name
 * is not asked for: the tab says what it is, the pane's header says which file).
 */
export function describeChangeTab(id: string, at = 0): OpenChat {
  const path = parseChangeContentId(id)?.path ?? id;
  const label = path.split("/").pop() || path;
  return {
    id,
    at,
    thread: undefined,
    kind: "file",
    file: null,
    spaceRoot: null,
    agentId: null,
    seed: "",
    face: "idle",
    label,
    detail: "Changes",
    status: null,
    unread: 0,
    title: `${label} · Changes`,
    spoken: `${label}, changes`,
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
