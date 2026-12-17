import { SquareSplitHorizontalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitHorizontal";
import { SquareSplitVerticalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitVertical";
import { TabsIcon } from "@phosphor-icons/react/dist/csr/Tabs";
import { MAX_PANES } from "@polvo/shared";
import { Icon, MenuItem } from "@polvo/ui";

import { useIsPhone } from "../../lib/viewport";
import type { OpenMode } from "./ops";
import type { PaneActions } from "./usePanes";
import { useStage } from "./useStage";

/** Where a list row's content can open from its menu (#631): a tab of its own, or beside. */
export type OpenChoice = Exclude<OpenMode, "here">;

/**
 * How a list row (a file in Folders, an agent in the sidebar) offers to open its content beside the
 * tab on stage (#631), or null when it does not. Not on a phone (a phone does not split, blueprint
 * 2.13), and not without a tab on stage (nothing to split; a plain click already opens a tab).
 * `full`: the tab on stage has 8 panes, so the split choices are there but disabled. `open`: the
 * stage's own (`PaneActions.open`).
 */
export function useOpenChoices(): { full: boolean; open: PaneActions["open"] } | null {
  const phone = useIsPhone();
  const { activeTab, open } = useStage();
  if (phone || !activeTab) return null;
  return { full: activeTab.panes.length >= MAX_PANES, open };
}

/**
 * The open choices as menu items, in the tab menu's words: "Open in new tab", "Split right",
 * "Split below". A split goes beside the active pane of the tab on stage.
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
