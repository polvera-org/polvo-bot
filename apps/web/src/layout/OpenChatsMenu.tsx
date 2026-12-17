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

import { GroupMedia, groupSpoken, TabMedia } from "./TabStrip";
import { useStage } from "./panes/useStage";
import type { OpenChat } from "./useTabThreads";

/** A chat's or file's tab in the menu: its title, and its state when there is one to say. */
const tabWords = (chat: OpenChat) => (chat.status ? `${chat.title}, ${chat.status}` : chat.title);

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
  const { tabs, activeTab, selectTab, closeTab, closeOthers, closeAll } = useStage();
  const activeChat = activeTab?.chat ?? null;
  const agentId = activeChat?.kind === "agent" ? activeChat.agentId : null;
  return (
    <Menu aria-label="Open chats" placement="bottom-end" trigger={trigger}>
      {tabs.length === 0 ? <MenuItem disabled>No open chats</MenuItem> : null}
      {tabs.map((tab) => (
        <MenuItem
          key={tab.id}
          icon={tab.group ? <GroupMedia tab={tab} /> : <TabMedia chat={tab.chat} />}
          aria-current={tab.id === activeTab?.id || undefined}
          onSelect={() => selectTab(tab.id)}
        >
          {tab.group ? groupSpoken(tab) : tabWords(tab.chat)}
        </MenuItem>
      ))}
      {tabs.length > 0 ? <MenuSeparator /> : null}
      {activeTab ? (
        <MenuItem icon={<Icon icon={XIcon} />} onSelect={() => closeTab(activeTab.id)}>
          Close this tab
        </MenuItem>
      ) : null}
      {activeTab && tabs.length > 1 ? (
        <MenuItem icon={<span />} onSelect={() => closeOthers(activeTab.id)}>
          Close the other tabs
        </MenuItem>
      ) : null}
      {tabs.length > 0 ? (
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
  const count = useStage().tabs.length;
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
