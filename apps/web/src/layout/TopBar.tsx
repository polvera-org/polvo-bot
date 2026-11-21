import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { Icon, IconButton } from "@polvo/ui";

import { NewChatMenu } from "./NewChatMenu";
import { OpenChatsMenu } from "./OpenChatsMenu";
import { TabStrip } from "./TabStrip";
import { useTabKeys } from "./useTabKeys";

import "./topbar.css";

/**
 * The bar at the top of the stage on tablet and desktop: the open chats as window tabs, "+" and
 * "⌄" right after them, and at the far end the controls of the chat on screen (it puts them there
 * itself). On any other screen the tabs stay, with none selected.
 */
export function TopBar({ contextRef }: { contextRef?: (el: HTMLElement | null) => void }) {
  useTabKeys();
  return (
    <header className="shell__bar">
      <TabStrip />
      <div className="shell-bar__tools">
        <NewChatMenu />
        <OpenChatsMenu
          trigger={(p) => (
            <IconButton
              {...p}
              className="on-band"
              icon={<Icon icon={CaretDownIcon} />}
              aria-label="Open chats"
            />
          )}
        />
      </div>
      <div className="shell-bar__gap" />
      <div className="shell-bar__context" ref={contextRef} />
    </header>
  );
}
