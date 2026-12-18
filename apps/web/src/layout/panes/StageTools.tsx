import { SquareSplitHorizontalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitHorizontal";
import { SquareSplitVerticalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitVertical";
import { MAX_PANES } from "@polvo/shared";
import { Icon, IconButton } from "@polvo/ui";

import { useViewport } from "../../lib/viewport";
import { useStage } from "./useStage";

/**
 * The top bar's end while a tab is on stage, before the active pane's own controls (multiplexing
 * blueprint 2.11, "Top bar"): "3 of 8 panes" for a group, then Split right and Split below on the
 * active pane (desktop only: a tablet shows pairs and never splits). The phone has no top bar.
 */
export function StageTools() {
  const { activeTab, split } = useStage();
  const desktop = useViewport() === "desktop";
  if (!activeTab) return null;
  const n = activeTab.panes.length;
  return (
    <div className="stage-tools">
      {activeTab.group ? (
        <span className="stage-tools__count">
          {n} of {MAX_PANES} panes
        </span>
      ) : null}
      {desktop ? (
        <>
          <IconButton
            className="on-band"
            icon={<Icon icon={SquareSplitHorizontalIcon} />}
            aria-label="Split right"
            onClick={() => split("row")}
          />
          <IconButton
            className="on-band"
            icon={<Icon icon={SquareSplitVerticalIcon} />}
            aria-label="Split below"
            onClick={() => split("col")}
          />
        </>
      ) : null}
    </div>
  );
}
