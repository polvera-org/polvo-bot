import { SquareSplitHorizontalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitHorizontal";
import { SquareSplitVerticalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitVertical";
import { Icon, IconButton } from "@polvo/ui";
import type { ReactNode } from "react";

import { TabMark, TabMedia } from "../TabStrip";
import type { PaneInfo } from "./paneContext";
import { useStage, type StagePane, type StageTab } from "./useStage";
import { emptyPaneWords } from "./words";

import "./panes.css";

/**
 * A pane's header in a group (the mockup's `.pane__head`, 34 px): its face, its name, the detail
 * after it, a mark while it works or needs you, then the pane's own buttons (shown on the active
 * pane, under the pointer, or with the focus in the header).
 */
function PaneHeader({ pane, leafId }: { pane: StagePane | null; leafId: string }) {
  const { split } = useStage();
  const chat = pane?.chat ?? null;
  const marked = chat?.face === "working" || chat?.face === "needs-you";
  return (
    <header className="pane__head">
      {chat ? (
        <span className="pane__media">
          <TabMedia chat={chat} size={20} />
        </span>
      ) : null}
      <span className="pane__title">{chat?.label ?? emptyPaneWords.label}</span>
      {chat?.detail ? <span className="pane__detail">{chat.detail}</span> : null}
      {marked && chat ? <TabMark chat={chat} selected /> : null}
      <span className="pane__gap" />
      <span className="pane__tools">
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
  const take = info.grouped && !info.active ? () => focusPane(info.leafId) : undefined;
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
      {info.grouped ? <PaneHeader pane={pane} leafId={info.leafId} /> : null}
      <div className="pane__body">{children}</div>
    </section>
  );
}
