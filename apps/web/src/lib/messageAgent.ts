import { useToast } from "@polvo/ui";
import { useCallback, type MouseEvent } from "react";
import { useNavigate } from "react-router";

import { errorMessage, lastChatOf, useOpenAgentChat, useThreads } from "../api";

/** What to do once the main chat is known, instead of going there. */
interface MessageOptions {
  /** Replace the current history entry. */
  replace?: boolean;
  /** Runs with the chat's id before going there (a draft to leave in the composer). */
  before?: (threadId: string) => void;
}

/**
 * "Message <agent>": opens the agent's main chat. An agent need not have one yet (chats are made
 * on first use), so this asks the server for it, which makes it when missing, and then goes
 * there. Every way into an agent's main chat goes through here, so none is greyed out for want of
 * a chat. A refusal (paused, only other agents ask it) is said in a toast.
 */
export function useMessageAgent(): {
  message: (agentId: string, o?: MessageOptions) => void;
  /**
   * The agent's last conversation with the owner, from the chat list already loaded: a plain
   * click on its row in the sidebar opens it. With no chat of it in the list, the main chat.
   */
  open: (agentId: string) => void;
  /**
   * For a link to the agent's page that stands for its chat (a chat list row, a face on Home):
   * a plain click opens the chat; a click with a modifier opens the link as the browser would.
   */
  onLinkClick: (agentId: string) => (event: MouseEvent<HTMLElement>) => void;
  pending: boolean;
} {
  const navigate = useNavigate();
  const { toast } = useToast();
  const open = useOpenAgentChat();
  const { mutate } = open;
  const threads = useThreads().data;
  const message = useCallback(
    (agentId: string, o: MessageOptions = {}) =>
      mutate(agentId, {
        onSuccess: (t) => {
          o.before?.(t.id);
          void navigate(`/chat/${t.id}`, o.replace ? { replace: true } : undefined);
        },
        onError: (err) =>
          toast({
            title: errorMessage(err, "Couldn't open the chat. Try again."),
            variant: "danger",
          }),
      }),
    [mutate, navigate, toast],
  );
  const openLast = useCallback(
    (agentId: string) => {
      // The list still loading (or no chat of the agent in it): nothing to compare, so the main
      // chat, which the server makes when missing, as every other entry into an agent does.
      const last = lastChatOf(threads, agentId);
      if (last) void navigate(`/chat/${last.id}`);
      else message(agentId);
    },
    [threads, message, navigate],
  );
  const onLinkClick = useCallback(
    (agentId: string) => (event: MouseEvent<HTMLElement>) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      event.preventDefault();
      openLast(agentId);
    },
    [openLast],
  );
  return { message, open: openLast, onLinkClick, pending: open.isPending };
}
