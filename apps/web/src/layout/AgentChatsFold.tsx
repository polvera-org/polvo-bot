import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { ChatCircleIcon } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { HouseIcon } from "@phosphor-icons/react/dist/csr/House";
import { ListBulletsIcon } from "@phosphor-icons/react/dist/csr/ListBullets";
import { Button, ChatRow, Icon, IconButton, useRowDrag } from "@polvo/ui";
import { useHref, useLinkClickHandler, useNavigate } from "react-router";

import type { Thread } from "../api";
import { chatAgo } from "../lib/dates";
import { useContentDrag } from "./panes/useContentDrag";

/** One chat in the fold: an icon (home for the main chat) that carries its state in its colour, the chat's name, the short age of the owner's last message. */
function FoldRow({
  thread,
  name,
  selected,
  main = false,
}: {
  thread: Thread;
  name: string;
  selected: boolean;
  /** The agent's main chat: a home icon instead of the chat one. */
  main?: boolean;
}) {
  const to = `/chat/${thread.id}`;
  const href = useHref(to);
  const onClick = useLinkClickHandler<HTMLElement>(to);
  const asking = thread.state === "waiting_approval";
  const busy = thread.state === "working" || thread.state === "compacting";
  const unread = thread.unreadCount;
  // Desktop: the row can be carried onto the stage, to open that chat there (#824).
  const carry = useContentDrag();
  const source = { kind: "content", content: thread.id, label: name } as const;
  const { draggingId, startDrag } = useRowDrag(
    (_id, point) => carry.move(source, point),
    (_id, point) => carry.drop(source, point, { keep: true }),
  );
  return (
    <ChatRow
      className={draggingId === thread.id ? "roster-chat roster-chat--dragging" : "roster-chat"}
      // the row is its own handle: the agent above it must not lift with it
      onMouseDown={
        carry.desktop
          ? (e) => {
              e.stopPropagation();
              // the row is a link: only a field in it keeps its own press
              startDrag(e, thread.id, "input");
            }
          : undefined
      }
      data-testid="fold-chat"
      name={name}
      avatar={
        <Icon
          icon={main ? HouseIcon : ChatCircleIcon}
          size={16}
          className={`roster-chat__mark roster-chat__mark--${asking ? "asking" : busy ? "busy" : unread > 0 ? "new" : "rest"}`}
        />
      }
      compact
      time={chatAgo(thread.lastOwnerAt ?? thread.createdAt)}
      selected={selected}
      href={href}
      onClick={onClick}
      actionLabel={[name, unread > 0 ? `${unread} new` : null].filter(Boolean).join(", ")}
    />
  );
}

/** The caret that opens and closes an agent's chats. Its name says the agent and the state. */
export function FoldCaret({
  agentName,
  open,
  controls,
  onToggle,
}: {
  agentName: string;
  open: boolean;
  controls: string;
  onToggle: () => void;
}) {
  return (
    <IconButton
      size="sm"
      className={`roster-agent__toggle${open ? " is-open" : ""}`}
      icon={<Icon icon={CaretDownIcon} size={16} />}
      aria-label={`${agentName}: ${open ? "hide" : "show"} chats`}
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
    />
  );
}

/**
 * What opens under an agent's row: its main chat first, always, then its other chats in the order
 * the list gives them (the owner's last message, newest first), then a link to all of them when
 * there are any. The list is the API's; this only draws it.
 */
export function AgentChatsFold({
  id,
  agentId,
  main,
  others,
  selectedId,
}: {
  id: string;
  agentId: string;
  main: Thread;
  others: readonly Thread[];
  selectedId: string | undefined;
}) {
  const navigate = useNavigate();
  const any = Math.max(main.otherChats ?? 0, others.length) > 0;
  return (
    <div className="roster-agent__more" id={id}>
      <ul className="roster-agent__chats" role="list" aria-label="Chats">
        <FoldRow thread={main} name="Main chat" selected={main.id === selectedId} main />
        {others.map((t) => (
          <FoldRow key={t.id} thread={t} name={t.title} selected={t.id === selectedId} />
        ))}
        {any ? (
          <li>
            <Button
              variant="ghost"
              size="sm"
              className="roster-agent__all"
              leadingIcon={<Icon icon={ListBulletsIcon} size={16} />}
              onClick={() => void navigate(`/chats/${agentId}`)}
            >
              See all chats
            </Button>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
