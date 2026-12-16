import {
  Children,
  forwardRef,
  isValidElement,
  useId,
  useEffect,
  useRef,
  type FocusEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { cx } from "../../internal/cx.js";
import { SPLIT_MIN_PX, round4, weightsOf, type SplitDir, type SplitMinPx } from "./sizes.js";

export interface SplitViewProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "children" | "dir" | "onResize"
> {
  /** `row`: the children side by side. `col`: one above the other. */
  dir: SplitDir;
  /** One positive weight per child; drawn as each one's share of their sum. */
  sizes: readonly number[];
  /** One child per size. Put another `SplitView` in a child to nest the other way. */
  children: ReactNode;
  /**
   * The border after child `index` was moved: child `index` should now take `share` (0 to 1) of
   * the whole split, and child `index + 1` the rest of what the two had. Called once when a drag
   * is let go, and once per key. `sizesAfterResize(sizes, index, share)` gives the new sizes.
   */
  onResize: (index: number, share: number) => void;
  /** The smallest a pane may be dragged to: `row` a width, `col` a height. Default 200 × 120. */
  minPx?: SplitMinPx;
  /** What the split is, for assistive tech: "Tabs refactor", "Right side". */
  label: string;
}

/** Arrow steps, in CSS pixels. */
const STEP = 16;
const BIG_STEP = 64;

const along = (r: DOMRect, dir: SplitDir) =>
  dir === "row" ? { start: r.left, size: r.width } : { start: r.top, size: r.height };

const partsOf = (split: Element, part: "cell" | "divider") =>
  [...split.children].filter((c) => c.classList.contains(`polvo-split__${part}`)) as HTMLElement[];

/** The split drawn in `cell` itself (not one deeper inside a pane's own content). */
function splitIn(cell: HTMLElement): HTMLElement | null {
  for (const s of cell.querySelectorAll<HTMLElement>(".polvo-split"))
    if (s.parentElement?.closest(".polvo-split__cell") === cell) return s;
  return null;
}

function minsOf(split: HTMLElement): SplitMinPx {
  return { row: Number(split.dataset.minRow), col: Number(split.dataset.minCol) };
}

/**
 * The least room `cell` needs along `axis`: a pane's minimum, or for a nested split the sum of
 * its children (and borders) when it runs the same way, else the largest of them.
 */
function minAlong(cell: HTMLElement, axis: SplitDir, mins: SplitMinPx): number {
  const inner = splitIn(cell);
  if (!inner) return mins[axis];
  const own = minsOf(inner);
  const each = partsOf(inner, "cell").map((c) => minAlong(c, axis, own));
  if (inner.dataset.dir !== axis) return Math.max(0, ...each);
  const borders = partsOf(inner, "divider").reduce(
    (n, d) => n + along(d.getBoundingClientRect(), axis).size,
    0,
  );
  return each.reduce((a, b) => a + b, 0) + borders;
}

/** Where the border after cell `index` can go: the pixel size of cell `index`, within limits. */
interface Room {
  a: HTMLElement;
  b: HTMLElement;
  /** Where cell `index` starts along the axis. */
  start: number;
  /** Cell `index`'s size now. */
  now: number;
  /** The two cells together, borders left out. */
  pair: number;
  lo: number;
  hi: number;
}

/** A pointer dragging the border after cell `index`: where it is, and how far off the line it held. */
interface Drag {
  index: number;
  room: Room;
  grab: number;
  px: number;
  moved: boolean;
  border: HTMLElement;
  pointerId: number;
  /** Removes the Escape listener on `window`. */
  unlisten: () => void;
}

/** Measure the two cells around the border after cell `index`; null when they have no size. */
function measureRoom(
  split: HTMLElement,
  index: number,
  dir: SplitDir,
  mins: SplitMinPx,
): Room | null {
  const cells = partsOf(split, "cell");
  const a = cells[index];
  const b = cells[index + 1];
  if (!a || !b) return null;
  const ra = along(a.getBoundingClientRect(), dir);
  const rb = along(b.getBoundingClientRect(), dir);
  const pair = ra.size + rb.size;
  if (!(pair > 0)) return null;
  const minA = minAlong(a, dir, mins);
  const minB = minAlong(b, dir, mins);
  // Too little room for both: the border goes where each falls short of its least by the same
  // share, and stays there.
  const short = minA + minB > pair;
  const fair = (pair * minA) / (minA + minB);
  return {
    a,
    b,
    start: ra.start,
    now: ra.size,
    pair,
    lo: short ? fair : minA,
    hi: short ? fair : pair - minB,
  };
}

const clamp = (room: Room, px: number) => Math.min(room.hi, Math.max(room.lo, px));

/** Where the border after cell `index` sits, in whole percent; `wantA` is cell `index`'s weight if it moved. */
function percentAt(weights: readonly number[], index: number, total: number, wantA?: number) {
  let before = 0;
  for (let i = 0; i <= index; i++) before += weights[i]!;
  if (wantA !== undefined) before += wantA - weights[index]!;
  return Math.round((100 * before) / total);
}

/** Cell `index`'s weight once it is `px` wide (or high): the pair keeps its weight between them. */
const weightAtPx = (weights: readonly number[], index: number, room: Room, px: number) =>
  ((weights[index]! + weights[index + 1]!) * px) / room.pair;

/** Draw two cells with these weights without a render, and the border's value (percent). */
function drawAt(border: HTMLElement, room: Room, wa: number, wb: number, valueNow: number) {
  room.a.style.flexGrow = String(wa);
  room.b.style.flexGrow = String(wb);
  border.setAttribute("aria-valuenow", String(valueNow));
}

/** Set where the border after cell `index` can really go, in percent of the split. */
function showRangeOf(
  border: HTMLElement,
  weights: readonly number[],
  total: number,
  index: number,
  room: Room,
) {
  const at = (px: number) =>
    String(percentAt(weights, index, total, weightAtPx(weights, index, room, px)));
  border.setAttribute("aria-valuemin", at(room.lo));
  border.setAttribute("aria-valuemax", at(room.hi));
}

/**
 * Call `cancel` on Escape, wherever the focus is, until the returned function is called. Capture
 * phase on `window`: a pointer press keeps the focus where it was (often the page itself).
 */
function onEscape(cancel: () => void): () => void {
  const listener = (k: globalThis.KeyboardEvent) => {
    if (k.key !== "Escape") return;
    k.preventDefault();
    k.stopPropagation();
    cancel();
  };
  window.addEventListener("keydown", listener, true);
  return () => window.removeEventListener("keydown", listener, true);
}

/**
 * Resizable panes in a row or a column, with a draggable border between each two. One level: a
 * tree of panes is a `SplitView` inside a child of another. Controlled: the sizes come in, a
 * moved border goes out through `onResize`, and nothing moves for good until `sizes` change.
 */
export const SplitView = forwardRef<HTMLDivElement, SplitViewProps>(function SplitView(
  { dir, sizes, children, onResize, minPx = SPLIT_MIN_PX, label, className, ...rest },
  ref,
) {
  const kids = Children.toArray(children);
  const weights = weightsOf(sizes, kids.length);
  const total = weights.reduce((a, b) => a + b, 0);
  const id = useId();
  const cellId = (i: number) => `${id}-cell-${i}`;
  const root = useRef<HTMLDivElement | null>(null);
  const setRoot = (node: HTMLDivElement | null) => {
    root.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  };

  const drag = useRef<Drag | null>(null);
  // a drag cut short by unmounting leaves nothing listening
  useEffect(() => () => drag.current?.unlisten(), []);

  const percentAfter = (index: number, wantA?: number) => percentAt(weights, index, total, wantA);
  const roomAt = (index: number) =>
    root.current ? measureRoom(root.current, index, dir, minPx) : null;
  /** Cell `index`'s weight once it is `px` wide (or high). */
  const weightAt = (index: number, room: Room, px: number) => weightAtPx(weights, index, room, px);
  const shareAt = (index: number, room: Room, px: number) =>
    round4(weightAt(index, room, px) / total);

  /** End the drag and put the border back where the props say. */
  const stop = (d: Drag | null) => {
    if (!d) return;
    drag.current = null;
    d.unlisten();
    root.current?.classList.remove("polvo-split--resizing");
    d.border.classList.remove("polvo-split__divider--dragging");
    if (d.border.hasPointerCapture?.(d.pointerId)) d.border.releasePointerCapture(d.pointerId);
    // put back what the props say, so the next render starts from them
    drawAt(d.border, d.room, weights[d.index]!, weights[d.index + 1]!, percentAfter(d.index));
  };
  /** The drag of this pointer, if one is on. */
  const dragOf = (e: PointerEvent<HTMLDivElement>) =>
    drag.current?.pointerId === e.pointerId ? drag.current : null;

  /** Tell assistive tech where this border can really go, in percent of the split. */
  const showRange = (index: number, border: HTMLElement, room: Room) =>
    showRangeOf(border, weights, total, index, room);
  const onFocus = (index: number) => (e: FocusEvent<HTMLDivElement>) => {
    const room = roomAt(index);
    if (room) showRange(index, e.currentTarget, room);
  };

  const onPointerDown = (index: number) => (e: PointerEvent<HTMLDivElement>) => {
    // one drag at a time: a second finger or pen does not take it over
    if (e.button !== 0 || drag.current) return;
    const room = roomAt(index);
    if (!room) return;
    e.preventDefault();
    const border = e.currentTarget;
    const pos = dir === "row" ? e.clientX : e.clientY;
    // the press keeps the focus where it was, so Escape is heard on the window
    const d: Drag = {
      index,
      room,
      grab: pos - (room.start + room.now),
      px: room.now,
      moved: false,
      border,
      pointerId: e.pointerId,
      unlisten: onEscape(() => drag.current === d && stop(d)),
    };
    drag.current = d;
    border.setPointerCapture?.(e.pointerId);
    root.current?.classList.add("polvo-split--resizing");
    border.classList.add("polvo-split__divider--dragging");
    showRange(index, border, room);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragOf(e);
    if (!d) return;
    const pos = dir === "row" ? e.clientX : e.clientY;
    const px = clamp(d.room, pos - d.grab - d.room.start);
    if (px === d.px) return;
    d.px = px;
    d.moved = px !== d.room.now;
    const wa = weightAt(d.index, d.room, px);
    const pair = weights[d.index]! + weights[d.index + 1]!;
    drawAt(d.border, d.room, wa, pair - wa, percentAfter(d.index, wa));
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragOf(e);
    if (!d) return;
    stop(d);
    if (d.moved) onResize(d.index, shareAt(d.index, d.room, d.px));
  };
  const onPointerCancel = (e: PointerEvent<HTMLDivElement>) => stop(dragOf(e));

  const onKeyDown = (index: number) => (e: KeyboardEvent<HTMLDivElement>) => {
    // while a pointer drags, the keys wait (Escape is taken on the window)
    if (drag.current) return;
    const [back, fwd] = dir === "row" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    if (![back, fwd, "Home", "End"].includes(e.key)) return;
    const room = roomAt(index);
    if (!room) return;
    e.preventDefault();
    const step = e.shiftKey ? BIG_STEP : STEP;
    const px =
      e.key === "Home"
        ? room.lo
        : e.key === "End"
          ? room.hi
          : clamp(room, room.now + (e.key === fwd ? step : -step));
    showRange(index, e.currentTarget, room);
    if (Math.abs(px - room.now) < 0.5) return;
    onResize(index, shareAt(index, room, px));
  };

  const many = kids.length > 2;
  return (
    <div
      {...rest}
      ref={setRoot}
      role="group"
      aria-label={label}
      className={cx("polvo-split", `polvo-split--${dir}`, className)}
      data-dir={dir}
      data-min-row={minPx.row}
      data-min-col={minPx.col}
    >
      {kids.map((child, i) => {
        // `Children.toArray` keys every child: its own key, or its place
        const key = isValidElement(child) ? child.key : i;
        return [
          <div
            key={`c${key}`}
            id={cellId(i)}
            className="polvo-split__cell"
            style={{ flexGrow: weights[i], flexShrink: 1, flexBasis: 0 }}
          >
            {child}
          </div>,
          i < kids.length - 1 ? (
            <div
              key={`d${key}`}
              role="separator"
              tabIndex={0}
              aria-orientation={dir === "row" ? "vertical" : "horizontal"}
              aria-label={
                many ? `Resize ${label}, border ${i + 1} of ${kids.length - 1}` : `Resize ${label}`
              }
              aria-controls={cellId(i)}
              aria-valuenow={percentAfter(i)}
              className="polvo-split__divider"
              onPointerDown={onPointerDown(i)}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerCancel}
              onLostPointerCapture={onPointerCancel}
              onKeyDown={onKeyDown(i)}
              onFocus={onFocus(i)}
            />
          ) : null,
        ];
      })}
    </div>
  );
});
