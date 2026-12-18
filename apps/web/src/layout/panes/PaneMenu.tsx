import { CopyIcon } from "@phosphor-icons/react/dist/csr/Copy";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { SquaresFourIcon } from "@phosphor-icons/react/dist/csr/SquaresFour";
import { SquareSplitHorizontalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitHorizontal";
import { SquareSplitVerticalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitVertical";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import { MAX_PANES } from "@polvo/shared";
import { ContextMenu, Icon, MenuItem, MenuSeparator, useToast } from "@polvo/ui";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react";

import { useIsDesktop, useIsPhone } from "../../lib/viewport";
import type { PaneInfo } from "./paneContext";
import type { PaneDir } from "./tree";
import { useStage, type StageTab } from "./useStage";

/**
 * The tab menu and the pane menu (multiplexing blueprint 2.11; the words and the order are the
 * mockup's). Both are the same items over a tab: the pane menu adds Copy and acts on its own pane.
 */

// ---- Rename in place: who asks and who draws it -----------------------------------------------

let renaming: string | null = null;
const heard = new Set<() => void>();

/**
 * Asks the strip to rename the group `tabId` in place (null: no one). The menus, the key and the
 * strip's own double click all come here, so one tab at most is being named.
 */
export function requestRename(tabId: string | null): void {
  renaming = tabId;
  for (const hear of heard) hear();
}

/** The tab being renamed in place now, or null. */
export function useRenaming(): string | null {
  return useSyncExternalStore(
    (hear) => {
      heard.add(hear);
      return () => void heard.delete(hear);
    },
    () => renaming,
  );
}

// ---- What keeps the browser's own menu ---------------------------------------------------------

/**
 * Where the browser's menu stays (blueprint 2.11 and 7): the message box and every text field
 * (cut, copy, paste, spelling), a link, a picture, a video, an embedded page. Taking it away would
 * remove what the owner uses there.
 */
const KEEPS_BROWSER_MENU = [
  "input",
  "textarea",
  "select",
  "[contenteditable]:not([contenteditable='false'])",
  "[role='textbox']",
  "a[href]",
  "img",
  "picture",
  "video",
  "audio",
  "iframe",
  "embed",
  "object",
  "canvas",
].join(",");

/** True when a right click on `target` belongs to the browser. */
export function keepsBrowserMenu(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(KEEPS_BROWSER_MENU) !== null;
}

// ---- The items --------------------------------------------------------------------------------

const isMac = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || "");

/** What a menu acts on: the tab, and for the pane menu, the pane and what was selected in it. */
interface Target {
  tab: StageTab;
  /** Set for the pane menu: the pane right-clicked. The tab menu acts on the tab's focus pane. */
  leafId: string | null;
  /** The text selected in the pane when the menu opened ("" for none, and for the tab menu). */
  selection: string;
}

function MenuItems({
  target,
  split,
}: {
  target: Target;
  /** Splits the pane `leafId` of `tab`; the tab menu selects the tab first. */
  split: (tab: StageTab, leafId: string, dir: PaneDir) => void;
}) {
  const stage = useStage();
  const desktop = useIsDesktop();
  const { toast } = useToast();
  const { tab, leafId, selection } = target;
  const pane = leafId !== null;
  const full = tab.panes.length >= MAX_PANES;
  const only = stage.tabs.length < 2;
  const on = leafId ?? tab.focus;
  const copy = () =>
    navigator.clipboard
      .writeText(selection)
      .catch(() => toast({ id: "panes-said", title: "Couldn't copy.", variant: "danger" }));
  return (
    <>
      {pane && selection !== "" ? (
        <>
          <MenuItem
            icon={<Icon icon={CopyIcon} />}
            shortcut={isMac() ? "⌘C" : "Ctrl+C"}
            onSelect={() => void copy()}
          >
            Copy
          </MenuItem>
          <MenuSeparator />
        </>
      ) : null}
      {pane && tab.group ? (
        <MenuItem
          icon={<Icon icon={XIcon} />}
          shortcut="Alt+W"
          onSelect={() => stage.closePane(on)}
        >
          Close pane
        </MenuItem>
      ) : null}
      <MenuItem
        icon={<Icon icon={XIcon} />}
        shortcut={pane && tab.group ? undefined : "Alt+W"}
        onSelect={() => stage.closeTab(tab.id)}
      >
        {tab.group ? "Close group" : "Close tab"}
      </MenuItem>
      <MenuItem disabled={only} onSelect={() => stage.closeOthers(tab.id)}>
        Close other tabs
      </MenuItem>
      {desktop ? (
        <>
          <MenuSeparator />
          <MenuItem
            icon={<Icon icon={SquareSplitHorizontalIcon} />}
            shortcut="Alt+\"
            disabled={full}
            onSelect={() => split(tab, on, "row")}
          >
            Split right
          </MenuItem>
          <MenuItem
            icon={<Icon icon={SquareSplitVerticalIcon} />}
            shortcut="Alt+-"
            disabled={full}
            onSelect={() => split(tab, on, "col")}
          >
            Split below
          </MenuItem>
        </>
      ) : null}
      {tab.group ? (
        <>
          <MenuSeparator />
          <MenuItem
            icon={<Icon icon={PencilSimpleIcon} />}
            shortcut="Alt+R"
            onSelect={() => requestRename(tab.id)}
          >
            Rename group
          </MenuItem>
          <MenuItem icon={<Icon icon={SquaresFourIcon} />} onSelect={() => stage.ungroup(tab.id)}>
            Ungroup into tabs
          </MenuItem>
        </>
      ) : null}
    </>
  );
}

/** Where a menu opens: the pointer, or for the menu key (no pointer) the middle of its target. */
function pointOf(e: MouseEvent<HTMLElement>): { x: number; y: number } {
  if (e.clientX !== 0 || e.clientY !== 0) return { x: e.clientX, y: e.clientY };
  const r = e.currentTarget.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

// ---- The tab menu -----------------------------------------------------------------------------

/**
 * The tab menu: spread `onContextMenu(tabId)` on a tab of the strip, draw `menu` anywhere. A split
 * from a tab that is not on stage selects it first, then splits its focus pane once it is there.
 */
export function useTabMenu(): {
  onContextMenu: (tabId: string) => (e: MouseEvent<HTMLElement>) => void;
  menu: ReactNode;
} {
  const stage = useStage();
  const [at, setAt] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const waiting = useRef<{ tabId: string; dir: PaneDir; at: number } | null>(null);
  // A split of a tab that was off stage goes on once the move there has committed (the actions read
  // the tab on stage). A move that a leave guard kept must not split later: it expires.
  useEffect(() => {
    const w = waiting.current;
    if (!w) return;
    const tab = stage.tabs.find((t) => t.id === w.tabId);
    if (!tab || Date.now() - w.at > 3000) waiting.current = null;
    else if (stage.activeTab?.id === tab.id) {
      waiting.current = null;
      stage.split(w.dir, tab.focus);
    }
  });
  const tab = stage.tabs.find((t) => t.id === at?.tabId);
  const split = (t: StageTab, leafId: string, dir: PaneDir) => {
    if (stage.activeTab?.id === t.id) {
      stage.split(dir, leafId);
      return;
    }
    waiting.current = { tabId: t.id, dir, at: Date.now() };
    stage.selectTab(t.id);
  };
  return {
    onContextMenu: (tabId) => (e) => {
      e.preventDefault();
      setAt({ tabId, ...pointOf(e) });
    },
    menu: (
      <ContextMenu
        open={tab !== undefined && at !== null}
        point={at ?? { x: 0, y: 0 }}
        onClose={() => setAt(null)}
        aria-label={tab ? `Tab ${tab.name}` : "Tab"}
      >
        {tab ? <MenuItems target={{ tab, leafId: null, selection: "" }} split={split} /> : null}
      </ContextMenu>
    ),
  };
}

// ---- The pane menu ----------------------------------------------------------------------------

/**
 * The pane menu: spread `onContextMenu` on a pane's body, draw `menu` anywhere. It makes the pane
 * active first, and leaves the browser's menu where it belongs (`keepsBrowserMenu`). None on a
 * phone.
 */
export function usePaneMenu(info: PaneInfo): {
  onContextMenu: ((e: MouseEvent<HTMLElement>) => void) | undefined;
  menu: ReactNode;
} {
  const stage = useStage();
  const phone = useIsPhone();
  const [at, setAt] = useState<{ x: number; y: number; selection: string } | null>(null);
  const tab = stage.tabs.find((t) => t.id === info.tabId);
  if (phone) return { onContextMenu: undefined, menu: null };
  const onContextMenu = (e: MouseEvent<HTMLElement>) => {
    if (e.defaultPrevented || keepsBrowserMenu(e.target)) return;
    e.preventDefault();
    if (info.grouped && !info.active) stage.focusPane(info.leafId);
    // Only a selection inside this pane's body counts: another pane's text is not what was asked.
    const sel = window.getSelection();
    const inside =
      sel !== null && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode ?? null);
    setAt({ ...pointOf(e), selection: inside ? sel.toString() : "" });
  };
  return {
    onContextMenu,
    menu: (
      <ContextMenu
        open={tab !== undefined && at !== null}
        point={at ?? { x: 0, y: 0 }}
        onClose={() => setAt(null)}
        aria-label="Pane"
      >
        {tab && at ? (
          <MenuItems
            target={{ tab, leafId: info.leafId, selection: at.selection }}
            split={(_t, leafId, dir) => stage.split(dir, leafId)}
          />
        ) : null}
      </ContextMenu>
    ),
  };
}
