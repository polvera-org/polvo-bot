import { SquareSplitHorizontalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitHorizontal";
import { SquareSplitVerticalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitVertical";
import { TabsIcon } from "@phosphor-icons/react/dist/csr/Tabs";
import { MAX_PANES } from "@polvo/shared";
import { ContextMenu, Icon, MenuItem } from "@polvo/ui";
import { useState, type MouseEvent, type ReactNode } from "react";

import { useIsPhone } from "../../lib/viewport";
import type { OpenMode } from "./ops";
import type { PaneActions } from "./usePanes";
import { useStage, type StageTab } from "./useStage";

/** Where a list row's content can open from its menu (#631): a tab of its own, or beside. */
export type OpenChoice = Exclude<OpenMode, "here">;

/** The open choices of a list row, and the stage's `open` (`PaneActions.open`) to act on them. */
export interface OpenChoices {
  /** The tab a split would go into has 8 panes: the split choices are there but disabled. */
  full: boolean;
  open: PaneActions["open"];
}

/**
 * How a list row (a file in Files, an agent in the sidebar) offers to open its content in a new
 * tab or beside (#631), or null when it does not. A split goes beside the active pane of the tab
 * on stage; on a routed screen (the Workspace home with no file open), beside the focus pane of the tab seen
 * last, which then comes on stage. Not on a phone (a phone does not split, blueprint 2.13), and
 * not without any tab (nothing to split; a plain click already opens a tab).
 */
export function useOpenChoices(): OpenChoices | null {
  const phone = useIsPhone();
  const { activeTab, tabs, open } = useStage();
  const host =
    activeTab ?? tabs.reduce<StageTab | null>((a, t) => (a === null || t.at > a.at ? t : a), null);
  if (phone || !host) return null;
  return { full: host.panes.length >= MAX_PANES, open };
}

/**
 * The open choices as menu items, in the tab menu's words: "Open in new tab", "Split right",
 * "Split below".
 */
export function OpenItems({ full, onOpen }: { full: boolean; onOpen: (mode: OpenChoice) => void }) {
  return (
    <>
      <MenuItem icon={<Icon icon={TabsIcon} />} onSelect={() => onOpen("tab")}>
        Open in new tab
      </MenuItem>
      <MenuItem
        icon={<Icon icon={SquareSplitHorizontalIcon} />}
        disabled={full}
        onSelect={() => onOpen("right")}
      >
        Split right
      </MenuItem>
      <MenuItem
        icon={<Icon icon={SquareSplitVerticalIcon} />}
        disabled={full}
        onSelect={() => onOpen("below")}
      >
        Split below
      </MenuItem>
    </>
  );
}

/**
 * The open choices on a right click (#631), for a row whose own element is a link (an agent in the
 * sidebar): spread `onContextMenu` on the element around it, and draw `menu` anywhere. With no
 * `choices` (a phone, no tab on stage) nothing is bound, so the browser's own menu stays. A menu
 * asked for by the keyboard (Shift+F10, the menu key) has no pointer: it opens at the middle of
 * what has the focus.
 */
export function useOpenOnRightClick(
  choices: OpenChoices | null,
  label: string,
  onOpen: (mode: OpenChoice) => void,
): { onContextMenu?: (e: MouseEvent<HTMLElement>) => void; menu: ReactNode } {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  if (!choices) return { menu: null };
  const onContextMenu = (e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    if (e.clientX !== 0 || e.clientY !== 0) {
      setPoint({ x: e.clientX, y: e.clientY });
      return;
    }
    const r = (e.target as HTMLElement).getBoundingClientRect();
    setPoint({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  };
  const menu = (
    <ContextMenu
      open={point !== null}
      point={point ?? { x: 0, y: 0 }}
      onClose={() => setPoint(null)}
      aria-label={label}
    >
      <OpenItems full={choices.full} onOpen={onOpen} />
    </ContextMenu>
  );
  return { onContextMenu, menu };
}
