import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { AgentAvatar, Icon, IconButton, Menu, MenuItem, useToast } from "@polvo/ui";
import { useNavigate } from "react-router";

import {
  errorMessage,
  useAgents,
  useCreateThread,
  useThreads,
  type Agent,
  type Thread,
} from "../api";
import { agentSeed } from "../lib/agents";
import { useOpenChats } from "./useTabThreads";

/**
 * Who "+" offers: every agent the owner can talk to, the one on the selected tab first, then the
 * rest in the chat list's order (newest activity first), then any the list does not carry yet.
 */
export function newChatAgents(
  agents: readonly Agent[],
  threads: readonly Thread[],
  firstId: string | null,
): Agent[] {
  const talkable = agents.filter((a) => a.directChat !== false);
  const rank = new Map<string, number>();
  threads.forEach((t, i) => {
    if (t.kind === "agent" && t.isDefault !== false && t.agentId && !rank.has(t.agentId))
      rank.set(t.agentId, i);
  });
  const order = (a: Agent) =>
    a.id === firstId ? -1 : (rank.get(a.id) ?? threads.length + talkable.indexOf(a));
  return [...talkable].sort((a, b) => order(a) - order(b));
}

/**
 * "+" in the top bar: a menu of the agents, "New chat with …". Picking one starts a chat with it
 * and opens it as a new tab at the end. Always a menu, on any screen: one control, one behaviour.
 */
export function NewChatMenu({
  open,
  onOpenChange,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const create = useCreateThread();
  const agents = useAgents().data ?? [];
  const threads = useThreads().data ?? [];
  const { activeChat } = useOpenChats();
  const list = newChatAgents(agents, threads, activeChat?.agentId ?? null);

  const start = (agentId: string) =>
    create.mutate(
      { agentId },
      {
        onSuccess: (t) => void navigate(`/chat/${t.id}`),
        onError: (err) =>
          toast({
            title: errorMessage(err, "Couldn't start a chat. Try again."),
            variant: "danger",
          }),
      },
    );

  return (
    <Menu
      aria-label="New chat with…"
      placement="bottom-start"
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange ? { onOpenChange } : {})}
      trigger={(p) => (
        <IconButton
          {...p}
          data-shell-new-chat=""
          className="on-band"
          icon={<Icon icon={PlusIcon} />}
          aria-label="New chat"
          title="New chat (Alt+N)"
          disabled={create.isPending}
        />
      )}
    >
      {list.length === 0 ? (
        <MenuItem disabled>No agents to talk to yet</MenuItem>
      ) : (
        list.map((a) => (
          <MenuItem
            key={a.id}
            icon={<AgentAvatar seed={agentSeed(a)} size={20} />}
            onSelect={() => start(a.id)}
          >
            {a.name}
          </MenuItem>
        ))
      )}
    </Menu>
  );
}
