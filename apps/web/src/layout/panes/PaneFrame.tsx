import type { ReactNode } from "react";

import type { PaneInfo } from "./paneContext";
import type { StagePane, StageTab } from "./useStage";

import "./panes.css";

/**
 * One pane on the stage: its screen in a box that fills the pane's place. A plain tab's pane is
 * only that box, so it looks as a tab always did.
 */
export function PaneFrame({
  pane,
  info,
  children,
}: {
  tab: StageTab | null;
  pane: StagePane | null;
  info: PaneInfo;
  children: ReactNode;
}) {
  return (
    <section
      className={info.grouped ? "pane pane--group" : "pane"}
      data-leaf={info.leafId}
      aria-label={info.grouped ? (pane?.chat?.title ?? undefined) : undefined}
    >
      <div className="pane__body">{children}</div>
    </section>
  );
}
