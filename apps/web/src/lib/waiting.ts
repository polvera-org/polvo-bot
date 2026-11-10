import { useLocation } from "react-router";

import { useThreads, type Thread } from "../api";
import { subjectOf } from "../layout/places";

/** A chat wants the owner: something new to read, or a question waiting for an OK. */
export const wantsYou = (thread: Pick<Thread, "unreadCount" | "state">): boolean =>
  thread.unreadCount > 0 || thread.state === "waiting_approval";

export interface Waiting {
  /** Chats that want the owner, not counting the one that is open. */
  count: number;
  /** At least one of them is a question ("Needs your OK"), not only something new to read. */
  asking: boolean;
}

/**
 * How many chats want the owner, other than the one on screen. It counts conversations, not
 * messages ("3 agents want you"), and is the same number wherever it shows: the dock, and the
 * back arrow of a screen that hides the chat list.
 */
export function useWaitingElsewhere(): Waiting {
  const threads = useThreads().data ?? [];
  const { pathname } = useLocation();
  const open = subjectOf(pathname).threadId;
  const waiting = threads.filter((t) => t.id !== open && wantsYou(t));
  return {
    count: waiting.length,
    asking: waiting.some((t) => t.state === "waiting_approval"),
  };
}
