import { CornersInIcon } from "@phosphor-icons/react/dist/csr/CornersIn";
import { CornersOutIcon } from "@phosphor-icons/react/dist/csr/CornersOut";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import { SquareSplitHorizontalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitHorizontal";
import { SquareSplitVerticalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitVertical";
import { Icon, IconButton } from "@polvo/ui";
import type { ReactNode, SyntheticEvent } from "react";

import { TabMark, TabMedia } from "../TabStrip";
import type { PaneInfo } from "./paneContext";
import { usePaneMenu } from "./PaneMenu";
import { useStage, type StagePane, type StageTab } from "./useStage";
import { emptyPaneWords } from "./words";
import { useZoom } from "./zoom";

import "./panes.css";

/**
 * A pane's header in a group (the mockup's `.pane__head`, 34 px): its face, its name, the detail
 * after it, a mark while it works or needs you, then the pane's own buttons (shown on the active
 * pane, under the pointer, or with the focus in the header).
 */
function PaneHeader({
  pane,
  leafId,
  zoomed,
  pairs,
}: {
  pane: StagePane | null;
  leafId: string;
  zoomed: boolean;
  pairs: PaneInfo["pairs"];
}) {
  const { split, toggleZoom, closePane } = useStage();
  const chat = pane?.chat ?? null;
  const marked = chat?.face === "working" || chat?.face === "needs-you";
  return (
    // A double click on the header zooms the pane, or shows all again (the mockup's rule).
    <header
      className="pane__head"
      onDoubleClick={(e) => {
        if (!(e.target as Element).closest("button")) toggleZoom(leafId);
      }}
    >
      {chat ? (
        <span className="pane__media">
          <TabMedia chat={chat} size={20} />
        </span>
      ) : null}
      <span className="pane__title" tabIndex={-1}>
        {chat?.label ?? emptyPaneWords.label}
      </span>
      {chat?.detail ? <span className="pane__detail">{chat.detail}</span> : null}
      {marked && chat ? <TabMark chat={chat} selected /> : null}
      <span className="pane__gap" />
      <span className="pane__tools">
        {pairs ? null : (
          <>
            <IconButton
              size="sm"
              icon={<Icon icon={SquareSplitHorizontalIcon} size={14} />}
              aria-label="Split right"
              onClick={() => split("row", leafId)}
            />
            <IconButton
              size="sm"
              icon={<Icon icon={SquareSplitVerticalIcon} size={14} />}
              aria-label="Split below"
              onClick={() => split("col", leafId)}
            />
          </>
        )}
        {pairs?.alone ? null : (
          <IconButton
            size="sm"
            icon={<Icon icon={zoomed ? CornersInIcon : CornersOutIcon} size={14} />}
            aria-label={
              pairs ? (zoomed ? "Show both" : "Full height") : zoomed ? "Show all panes" : "Zoom pane"
            }
            aria-pressed={zoomed}
            onClick={() => toggleZoom(leafId)}
          />
        )}
        <IconButton
          size="sm"
          icon={<Icon icon={XIcon} size={14} />}
          aria-label="Close pane"
          onClick={() => closePane(leafId)}
        />
      </span>
    </header>
  );
}

/**
 * One pane on the stage: its screen in a box that fills the pane's place. A plain tab's pane is
 * only that box, so it looks as a tab always did. In a group it has a header, and the active one
 * (the pane the address names) is paper with an ink rule on top; a press or a focus anywhere in
 * another pane makes that one active.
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
  const { focusPane } = useStage();
  const menu = usePaneMenu(info);
  // In a group, a pane alone on the stage while the others are hidden is the zoomed one.
  const zoom = useZoom(info.tabId);
  const zoomed = info.grouped && info.shown && zoom === info.leafId;
  // The pane's own buttons act on it without making it active first (Close pane must not move
  // the address to the pane it closes).
  const take =
    info.grouped && !info.active
      ? (e: SyntheticEvent) => {
          if (!(e.target as Element).closest(".pane__tools")) focusPane(info.leafId);
        }
      : undefined;
  const cls = ["pane", info.grouped && "pane--group", info.grouped && info.active && "pane--active"]
    .filter(Boolean)
    .join(" ");
  return (
    <section
      className={cls}
      data-leaf={info.leafId}
      aria-label={info.grouped ? (pane?.chat?.title ?? emptyPaneWords.label) : undefined}
      aria-current={info.grouped && info.active ? "true" : undefined}
      onPointerDownCapture={take}
      onFocusCapture={take}
    >
      {info.grouped ? (
        <PaneHeader pane={pane} leafId={info.leafId} zoomed={zoomed} pairs={info.pairs} />
      ) : null}
      <div className="pane__body" onContextMenu={menu.onContextMenu}>
        {children}
      </div>
      {menu.menu}
    </section>
  );
}
