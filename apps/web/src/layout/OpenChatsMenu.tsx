import { ListBulletsIcon } from "@phosphor-icons/react/dist/csr/ListBullets";
import { TabsIcon } from "@phosphor-icons/react/dist/csr/Tabs";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import {
  Button,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  type PopoverTriggerProps,
} from "@polvo/ui";
import type { ReactElement } from "react";
import { useNavigate } from "react-router";

import { TabMedia } from "./TabStrip";
import { useOpenChats } from "./useTabThreads";

/**
 * "Open chats": every open chat in strip order with its state in words, the ways to close tabs,
 * and the agent's whole list. The bar's "⌄" on wide screens, the chat header's button on a phone.
 * Closing a tab only takes it off the strip: it never archives, stops or deletes anything.
 */
export function OpenChatsMenu({
  trigger,
}: {
  trigger: (props: PopoverTriggerProps) => ReactElement;
}) {
  const navigate = useNavigate();
  const { chats, active, activeChat, select, close, closeOthers, closeAll } = useOpenChats();
  const agentId = activeChat?.kind === "agent" ? activeChat.agentId : null;
  return (
    <Menu aria-label="Open chats" placement="bottom-end" trigger={trigger}>
      {chats.length === 0 ? <MenuItem disabled>No open chats</MenuItem> : null}
      {chats.map((chat) => (
        <MenuItem
          key={chat.id}
          icon={<TabMedia chat={chat} />}
          aria-current={chat.id === active || undefined}
          onSelect={() => select(chat.id)}
        >
          {chat.status ? `${chat.title}, ${chat.status}` : chat.title}
        </MenuItem>
      ))}
      {chats.length > 0 ? <MenuSeparator /> : null}
      {activeChat ? (
        <MenuItem icon={<Icon icon={XIcon} />} onSelect={() => close(activeChat.id)}>
          Close this tab
        </MenuItem>
      ) : null}
      {activeChat && chats.length > 1 ? (
        <MenuItem icon={<span />} onSelect={closeOthers}>
          Close the other tabs
        </MenuItem>
      ) : null}
      {chats.length > 0 ? (
        <MenuItem icon={<span />} onSelect={closeAll}>
          Close all tabs
        </MenuItem>
      ) : null}
      {agentId && activeChat ? (
        <>
          <MenuSeparator />
          <MenuItem
            icon={<Icon icon={ListBulletsIcon} />}
            onSelect={() => void navigate(`/chats/${agentId}`)}
          >
            All chats with {activeChat.label}, archived too
          </MenuItem>
        </>
      ) : null}
    </Menu>
  );
}

/**
 * The phone's way to the open chats, in a chat's header: a tabs icon, with how many are open
 * beside it when there are two or more. It opens the same menu as the top bar's "⌄".
 */
export function OpenChatsButton() {
  const { chats } = useOpenChats();
  const count = chats.length;
  return (
    <OpenChatsMenu
      trigger={(p) =>
        count >= 2 ? (
          <Button
            {...p}
            variant="ghost"
            className="open-chats"
            leadingIcon={<Icon icon={TabsIcon} />}
            aria-label={`Open chats, ${count}`}
            title="Open chats"
          >
            {count}
          </Button>
        ) : (
          <IconButton {...p} icon={<Icon icon={TabsIcon} />} aria-label="Open chats" />
        )
      }
    />
  );
}
