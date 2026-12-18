import { useLayoutEffect, useRef } from "react";

import { useIsDesktop } from "../../lib/viewport";
import { dragDrop, dragEnd, dragOver, type ContentDrag } from "./dragState";
import { useStage } from "./useStage";

/** A sidebar item carried out onto the stage (#824): an agent's chat, or a file. */
export interface ContentDragOptions {
  /** A content open in another tab stays there too (an agent's chat, #799); a file moves. */
  keep: boolean;
  /**
   * Makes the content once it is dropped, for an item that has none yet (an agent with no chat:
   * nothing is created while the drag only hovers or is cancelled). A null answer (it failed, and
   * said so) drops nothing.
   */
  make?: () => Promise<string | null>;
}

/**
 * The two ends of dragging a sidebar item onto the stage's panes: `move` shows what a drop under
 * the pointer would do (the drop preview), `drop` does it. `desktop` is false where the stage has
 * no drag (tablet and phone): the lists then draw no drag at all.
 */
export function useContentDrag() {
  const { dropContent } = useStage();
  const desktop = useIsDesktop();
  // read when a late drop lands (a chat made on the drop), not at the render of the drag
  const latest = useRef(dropContent);
  useLayoutEffect(() => {
    latest.current = dropContent;
  });
  return {
    desktop,
    /** The pointer is at `point` with `source`; `null`: the drag is over without a drop. */
    move: (source: ContentDrag, point: { x: number; y: number } | null) => {
      if (point === null) dragEnd();
      else dragOver(source, point);
    },
    /** `source` was let go at `point`: it opens where the preview said, or nowhere. */
    drop: (source: ContentDrag, point: { x: number; y: number }, opts: ContentDragOptions) => {
      const hover = dragDrop(source, point);
      if (!hover) return;
      const land = (content: string) =>
        latest.current(content, hover.leafId, hover.zone, { keep: opts.keep });
      if (source.content !== null) {
        land(source.content);
        return;
      }
      void opts.make?.().then((content) => {
        if (content !== null) land(content);
      });
    },
  };
}
