import { useDrag } from "./dragState";

/**
 * Over a pane while a plain tab, a pane header or a sidebar item is carried over it: the half it
 * would fill, lit on the edge (a split or a move), or the whole pane for a swap, a fill or a
 * replace, with the word the hover carries (the mockup's drop preview). `leafId` null is the empty
 * stage, where a sidebar item opens as a tab. Never takes the pointer: the drop is read from the
 * pointer's place, not from this box.
 */
export function DropPreview({ leafId }: { leafId: string | null }) {
  const drag = useDrag();
  const hover = drag?.hover;
  if (!hover || hover.leafId !== leafId) return null;
  const centre = hover.zone === "center";
  return (
    <div className="drop-preview" aria-hidden="true">
      <div className={`drop-preview__fill drop-preview__fill--${hover.zone}`}>
        {centre ? <span className="drop-preview__word">{hover.word ?? "Swap"}</span> : null}
      </div>
    </div>
  );
}
