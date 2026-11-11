import type { AgentAvatarState } from "@polvo/ui";

import type { Thread } from "../api";

/**
 * Status through expressions: the face an agent wears wherever its chat is listed, read from
 * what the app already knows about the thread. One mapping, so the chat list, Home and the jump
 * sheet never disagree.
 *
 * - working: a run is going.
 * - needs-you: it stopped at a question only the owner can answer (lime).
 * - failed: the last task could not finish (flame).
 * - done: it is idle and left something the owner has not read yet.
 * - sleeping: the owner paused it.
 */
export function faceOfThread(
  thread: Pick<Thread, "state" | "unreadCount" | "agentDeleted">,
  paused = false,
): AgentAvatarState {
  if (thread.agentDeleted) return "idle";
  switch (thread.state) {
    case "working":
    case "compacting":
      return "working";
    case "waiting_approval":
      return "needs-you";
    case "error":
      return "failed";
    case "idle":
      if (paused) return "sleeping";
      return thread.unreadCount > 0 ? "done" : "idle";
  }
}

/** The chats that stopped at a question for the owner, other than the one on screen. */
export function askingElsewhere<T extends Pick<Thread, "id" | "state">>(
  threads: readonly T[],
  openThreadId: string | undefined,
): T[] {
  return threads.filter((t) => t.state === "waiting_approval" && t.id !== openThreadId);
}
