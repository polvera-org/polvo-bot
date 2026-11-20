import type { SessionDto } from "@polvo/shared";
import { createContext, useContext } from "react";

import type { AgentLook } from "../../lib/agents";

/**
 * What every piece of a conversation needs to know about where it is: who is talking, which
 * conversation is current, and what the owner may do from here. The thread screen provides it;
 * handed-off work provides a read-only one.
 */
export interface ChatEnv {
  threadId: string;
  /** The agent whose turns these are. */
  agent: AgentLook;
  /** Handed-off work: the agent that asked for it. Null in a thread. */
  asker: AgentLook | null;
  /** Look of another agent (a helper), by id. */
  lookOf: (agentId: string | null | undefined) => AgentLook;
  /** The current conversation's session: changes act on it. Null before the first message. */
  session: SessionDto | null;
  /** The folder the conversation works in, as the owner named it. */
  workspaceName: string | null;
  /** Nothing here can be answered or changed (handed-off work). */
  readOnly: boolean;
  /** The owner paused this agent: what is sent waits until it is resumed. */
  paused?: boolean;
  /** "Claude Sonnet" for a program and model id. */
  thinksWith: (harness: string, model: string) => string;
  /** Open "Thinks with…". */
  openModel: (() => void) | null;
  /** Open the changes of the current conversation. */
  openChanges: (() => void) | null;
  /** Send a message from a card ("Try again", "Continue"). */
  say: ((text: string) => void) | null;
  /** Ask to open a pull request for the current conversation's changes. */
  requestPr: (() => void) | null;
  /**
   * A child chat its lead merged: the lead's chat, whose pull request takes its work. Its own copy
   * and branch are gone, so it offers no pull request of its own. Absent or null otherwise.
   */
  mergedInto?: { threadId: string; title: string } | null;
  /**
   * What a question waiting in this thread is about, by approval id. The stream only says that
   * something waits; the thread knows whether it is a tool, a publish or a pull request.
   */
  approvalKind?: (approvalId: string) => "tool" | "pull_request" | "page_publish" | undefined;
}

export const ChatEnvContext = createContext<ChatEnv | null>(null);

export function useChatEnv(): ChatEnv {
  const env = useContext(ChatEnvContext);
  if (!env) throw new Error("ChatEnvContext is missing");
  return env;
}
