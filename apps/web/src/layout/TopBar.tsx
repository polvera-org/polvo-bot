import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { Icon, IconButton } from "@polvo/ui";

import { useFilesPanel } from "./filesPanel";
import { NewChatMenu } from "./NewChatMenu";
import { OpenChatsMenu } from "./OpenChatsMenu";
import { StageTools } from "./panes/StageTools";
import { TabStrip } from "./TabStrip";
import { useTabKeys } from "./useTabKeys";

import "./topbar.css";

/**
 * Opens the jump sheet ("Open anything") the way its key does: the shell owns the sheet and
 * listens for Ctrl/Cmd+K on the document, so the bar's button presses that key for it.
 */
function openAnything() {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
}

/**
 * The bar at the top of the stage on tablet and desktop: the open chats as window tabs, "+" and
 * "⌄" right after them, then the search ("Open anything"), and at the far end, while a tab is on stage, its pane count and split
 * buttons, then the controls of the active pane (it puts them there itself) and the Files toggle. On any other screen the tabs stay, with none selected.
 */
export function TopBar({ contextRef }: { contextRef?: (el: HTMLElement | null) => void }) {
  useTabKeys();
  const files = useFilesPanel();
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
        <IconButton
          className="on-band"
          icon={<Icon icon={MagnifyingGlassIcon} />}
          aria-label="Open anything"
          title="Open anything (Ctrl+K)"
          onClick={openAnything}
        />
      </div>
      <div className="shell-bar__gap" />
      <StageTools />
      <div className="shell-bar__context" ref={contextRef} />
      {files ? (
        <IconButton
          className="on-band"
          icon={<Icon icon={FolderIcon} />}
          aria-label="Files"
          title="Files"
          aria-pressed={files.isOpen}
          aria-controls={files.id}
          onClick={files.toggle}
        />
      ) : null}
    </header>
  );
}
