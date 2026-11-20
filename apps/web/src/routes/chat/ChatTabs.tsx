import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { ListBulletsIcon } from "@phosphor-icons/react/dist/csr/ListBullets";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import {
  AgentAvatar,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  useToast,
} from "@polvo/ui";
import { useRef, type KeyboardEvent } from "react";
import { useNavigate } from "react-router";

import { errorMessage, useAgentThreads, useCreateThread, useThreads, type Thread } from "../../api";
import { faceOfThread } from "../../layout/status";
import { useChatTabs } from "./tabs";

import "./tabs.css";

/**
 * The tab strip above a chat: the agent first (its main chat), then the other chats open on
 * this device, then "+" for a new chat and "⌄" for every chat. Closing a tab only hides the
 * chat; archiving stays in the chat's ⋯ menu.
 */
export function ChatTabs({
  agentId,
  agentName,
  seed,
  threadId,
  isMain,
}: {
  agentId: string;
  agentName: string;
  seed: string;
  threadId: string;
  isMain: boolean;
}) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const create = useCreateThread();
  const all = useThreads();
  const pages = useAgentThreads(agentId, false);
  const { ids, close } = useChatTabs(agentId, isMain ? undefined : threadId);
  const strip = useRef<HTMLDivElement>(null);

  // Everything known about this agent's open chats: the paged list, and the sidebar's list,
  // which always carries the main chat and the busy ones.
  const known = new Map<string, Thread>();
  for (const t of pages.data?.pages.flatMap((p) => p.items) ?? []) known.set(t.id, t);
  for (const t of all.data ?? []) if (t.agentId === agentId) known.set(t.id, t);
  const main = [...known.values()].find((t) => t.isDefault !== false && !t.archived);
  const loaded = pages.isSuccess;
  // An archived or deleted chat drops out of the strip once the list has loaded.
  const tabs = ids
    .map((id) => known.get(id) ?? (loaded ? undefined : ({ id, title: "…", isDefault: false } as Thread)))
    .filter((t): t is Thread => t != null && !t.archived && t.isDefault === false);
  const others = [...known.values()].filter((t) => t.isDefault === false && !t.archived);

  const open = (id: string) => void navigate(`/chat/${id}`);
  const closeTab = (id: string) => {
    if (id === threadId) {
      const at = tabs.findIndex((t) => t.id === id);
      const next = tabs[at + 1] ?? tabs[at - 1];
      const to = next?.id ?? main?.id;
      if (to) open(to);
    }
    close(id);
  };
  const newChat = () =>
    create.mutate(
      { agentId },
      {
        onSuccess: (t) => open(t.id),
        onError: (err) =>
          toast({ title: errorMessage(err, "Couldn't start a chat. Try again."), variant: "danger" }),
      },
    );

  // Arrow keys move between tabs, as in any tab list.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const items = [...(strip.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    const step = e.key === "ArrowRight" ? 1 : -1;
    items[(at + step + items.length) % items.length]?.focus();
  };

  return (
    <div className="chat-tabs" data-testid="chat-tabs">
      <div
        ref={strip}
        className="chat-tabs__strip"
        role="tablist"
        aria-label={`Chats with ${agentName}`}
        onKeyDown={onKeyDown}
      >
        <button
          type="button"
          role="tab"
          className="chat-tabs__tab chat-tabs__tab--main"
          aria-selected={isMain}
          tabIndex={isMain || !tabs.some((t) => t.id === threadId) ? 0 : -1}
          disabled={!main}
          onClick={() => main && open(main.id)}
        >
          <AgentAvatar seed={seed} size={20} state={main ? faceOfThread(main) : "idle"} />
          <span className="chat-tabs__title">{agentName}</span>
        </button>
        {tabs.map((t) => {
          const selected = t.id === threadId;
          return (
            <div
              key={t.id}
              role="presentation"
              className="chat-tabs__item"
              data-selected={selected || undefined}
            >
              <button
                type="button"
                role="tab"
                className="chat-tabs__tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => open(t.id)}
              >
                {t.state ? <span className="chat-tabs__dot" data-face={faceOfThread(t)} /> : null}
                <span className="chat-tabs__title">{t.title}</span>
              </button>
              <button
                type="button"
                className="chat-tabs__close"
                aria-label={`Close the tab "${t.title}"`}
                title="Close tab"
                onClick={() => closeTab(t.id)}
              >
                <Icon icon={XIcon} size={12} />
              </button>
            </div>
          );
        })}
      </div>
      <div className="chat-tabs__actions">
        <IconButton
          icon={<Icon icon={PlusIcon} />}
          aria-label={`New chat with ${agentName}`}
          title="New chat"
          disabled={create.isPending}
          onClick={newChat}
        />
        <Menu
          aria-label={`Every chat with ${agentName}`}
          placement="bottom-end"
          trigger={(p) => (
            <IconButton {...p} icon={<Icon icon={CaretDownIcon} />} aria-label="Every chat" />
          )}
        >
          {main ? <MenuItem onSelect={() => open(main.id)}>{agentName} (main chat)</MenuItem> : null}
          {others.slice(0, 10).map((t) => (
            <MenuItem key={t.id} onSelect={() => open(t.id)}>
              {t.title}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem
            icon={<Icon icon={ListBulletsIcon} />}
            onSelect={() => void navigate(`/chats/${agentId}`)}
          >
            All chats, archived too
          </MenuItem>
        </Menu>
      </div>
    </div>
  );
}
