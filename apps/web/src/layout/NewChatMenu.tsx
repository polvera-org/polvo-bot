import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { AgentAvatar, Icon, IconButton, Menu, MenuItem, MenuSeparator, useToast } from "@polvo/ui";
import { useNavigate } from "react-router";

import { errorMessage, useAgents, useCreateThread, useThreads, type Agent, type Thread } from "../api";
import { agentSeed } from "../lib/agents";
import { useFilesPanel } from "./filesPanel";
import { useStage } from "./panes/useStage";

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

/** What "+" shows: "New chat with" the agents, then "Or browse your files" (the Files panel). */
function NewChatBody({
  agents,
  start,
  openFiles,
}: {
  agents: Agent[];
  start: (agentId: string) => void;
  openFiles: () => void;
}) {
  return (
    <div role="none">
      {agents.length === 0 ? (
        <MenuItem disabled>No agents to talk to yet</MenuItem>
      ) : (
        agents.map((a) => (
          <MenuItem
            key={a.id}
            icon={<AgentAvatar seed={agentSeed(a)} size={20} />}
            onSelect={() => start(a.id)}
          >
            {a.name}
          </MenuItem>
        ))
      )}
      <MenuSeparator />
      <MenuItem icon={<Icon icon={FolderIcon} />} onSelect={openFiles}>
        Or browse your files
      </MenuItem>
    </div>
  );
}

/**
 * "+" in the top bar: "New chat with" the agents (a pick starts a chat and opens it as a new tab
 * at the end), then "Or browse your files", which opens the Files panel (the Workspace's right
 * sidebar or drawer). Always a menu, on any screen: one control, one behaviour.
 */
export function NewChatMenu() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const create = useCreateThread();
  const agents = useAgents().data ?? [];
  const threads = useThreads().data ?? [];
  const files = useFilesPanel();
  const activeChat = useStage().activeTab?.chat;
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
      className="new-menu"
      trigger={(p) => (
        <IconButton
          {...p}
          data-shell-new-chat=""
          className="on-band"
          icon={<Icon icon={PlusIcon} />}
          aria-label="New chat"
          title="New chat with…"
          disabled={create.isPending}
        />
      )}
    >
      <NewChatBody agents={list} start={start} openFiles={() => files?.openAndShow()} />
    </Menu>
  );
}
