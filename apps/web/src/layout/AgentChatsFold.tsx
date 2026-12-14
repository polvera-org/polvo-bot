import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { ChatCircleIcon } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { ListBulletsIcon } from "@phosphor-icons/react/dist/csr/ListBullets";
import { Button, ChatRow, Icon, IconButton } from "@polvo/ui";
import { useHref, useLinkClickHandler, useNavigate } from "react-router";

import type { Thread } from "../api";
import { chatTime } from "../lib/dates";
import { markdownToPlain } from "../lib/plainText";

/** One chat in the fold: a small mark instead of a face, the chat's name, its last line. */
function FoldRow({
  thread,
  name,
  selected,
}: {
  thread: Thread;
  name: string;
  selected: boolean;
}) {
  const to = `/chat/${thread.id}`;
  const href = useHref(to);
  const onClick = useLinkClickHandler<HTMLElement>(to);
  const busy = thread.state === "working" || thread.state === "compacting";
  const asking = thread.state === "waiting_approval";
  const unread = thread.unreadCount;
  const preview = asking
    ? "Needs your OK"
    : busy
      ? "Working…"
      : thread.lastMessage
        ? markdownToPlain(thread.lastMessage.text)
        : "Nothing said yet";
  return (
    <ChatRow
      className="roster-chat"
      data-testid="fold-chat"
      name={name}
      avatar={<Icon icon={ChatCircleIcon} size={18} className="roster-chat__mark" />}
      preview={preview}
      {...(thread.lastMessage?.from === "owner" && !asking && !busy ? { previewPrefix: "You: " } : {})}
      tone={asking ? "warning" : busy ? "accent" : "default"}
      typing={busy}
      attention={asking}
      unread={unread}
      time={thread.lastMessage ? chatTime(thread.lastMessage.at) : undefined}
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
        <FoldRow thread={main} name="Main chat" selected={main.id === selectedId} />
        {others.map((t) => (
          <FoldRow key={t.id} thread={t} name={t.title} selected={t.id === selectedId} />
        ))}
      </ul>
      {any ? (
        <Button
          variant="ghost"
          size="sm"
          className="roster-agent__all"
          leadingIcon={<Icon icon={ListBulletsIcon} size={16} />}
          onClick={() => void navigate(`/chats/${agentId}`)}
        >
          See all chats
        </Button>
      ) : null}
    </div>
  );
}
