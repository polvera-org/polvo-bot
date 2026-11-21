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

import {
  ApiError,
  errorMessage,
  useAgentThreads,
  useCreateThread,
  useThreads,
  useThreadsById,
  type Thread,
} from "../../api";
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
  current,
}: {
  agentId: string;
  agentName: string;
  seed: string;
  /** The chat on screen, as its screen read it. */
  current: Thread;
}) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const create = useCreateThread();
  const all = useThreads();
  const pages = useAgentThreads(agentId, false);
  const threadId = current.id;
  const isMain = current.isDefault !== false;
  // The chat on screen always has its tab, unless it is the main chat or archived.
  const onScreen = isMain || current.archived ? undefined : threadId;
  const { ids, close } = useChatTabs(agentId, onScreen);
  const strip = useRef<HTMLDivElement>(null);

  // Everything known about this agent's chats: the paged list, the sidebar's list (which always
  // carries the main chat and the busy ones), and the chat on screen.
  const known = new Map<string, Thread>();
  const mine = (t: Thread) => {
    if (t.agentId === agentId) known.set(t.id, t);
  };
  for (const t of pages.data?.pages.flatMap((p) => p.items) ?? []) mine(t);
  for (const t of all.data ?? []) mine(t);
  mine(current);
  // A tab neither list carries (an older chat, opened from a link or All chats) is read on its own.
  const listed = !pages.isPending && !all.isPending;
  const missing = listed ? ids.filter((id) => !known.has(id)) : [];
  const fetched = useThreadsById(missing);
  const gone = new Set<string>();
  missing.forEach((id, i) => {
    const res = fetched[i];
    if (res?.data) {
      if (res.data.agentId === agentId) known.set(id, res.data);
      else gone.add(id);
    } else if (res?.error instanceof ApiError && res.error.status === 404) gone.add(id);
  });
  const main = [...known.values()].find((t) => t.isDefault !== false && !t.archived);
  // A tab stays, as "…", until its chat is read; it drops out once the chat is known to be
  // archived, deleted or someone else's.
  const tabs = (onScreen && !ids.includes(onScreen) ? [...ids, onScreen] : ids)
    .map((id) =>
      gone.has(id)
        ? undefined
        : (known.get(id) ?? ({ id, title: "…", isDefault: false } as Thread)),
    )
    .filter((t): t is Thread => t != null && !t.archived && t.isDefault === false);
  const others = [...known.values()].filter((t) => t.isDefault === false && !t.archived);

  const open = (id: string) => void navigate(`/chat/${id}`);
  // Saved before going anywhere: the next chat's strip reads the list as it mounts.
  const closeTab = (id: string) => {
    const at = tabs.findIndex((t) => t.id === id);
    close(id);
    if (id === threadId) {
      const next = tabs[at + 1] ?? tabs[at - 1];
      const to = next?.id ?? main?.id;
      if (to) open(to);
    }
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
