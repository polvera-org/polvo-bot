import type { ThreadDto } from "@polvo/shared";

/**
 * Where "up" goes from a chat: its parent screen. Every hop ends at a list or a lead's chat, so
 * walking up always reaches a root.
 *
 * - the agent's main chat: the chat list (`/`)
 * - the agent's other chats: that agent's chat list
 * - a helper's chat: the lead's chat that started it; when that is gone, the agent's chat list
 * - a routine's chat: the routine, else the list of routines
 */
export function parentOfThread(
  thread: Pick<
    ThreadDto,
    "kind" | "isDefault" | "agentId" | "parentThreadId" | "automationId" | "origin"
  >,
  parentFound: boolean,
): string {
  if (thread.kind === "routine") {
    return thread.automationId ? `/automations/${thread.automationId}` : "/automations";
  }
  const named = thread.agentId ? `/chats/${thread.agentId}` : "/";
  if (thread.parentThreadId) {
    return parentFound ? `/chat/${thread.parentThreadId}` : named;
  }
  if (thread.origin === "child") return named;
  return thread.isDefault === false ? named : "/";
}
