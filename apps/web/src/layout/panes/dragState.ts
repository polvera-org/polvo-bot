import { useSyncExternalStore } from "react";

import type { DragSource, DropZone } from "./ops";

/**
 * What a drag of a plain tab or a pane header is over, for the drop preview and the drop itself
 * (multiplexing blueprint 2.12). The pointer is read from `Reorderable`'s hooks (dnd-kit's
 * sensors: mouse, and touch after a short press); the panes are found by their boxes, so a pane
 * that moves under a divider mid-drag is still the one the pointer is over.
 */

/** The share of a pane's width and height, from each edge, that is that edge's zone. */
export const EDGE_SHARE = 0.3;

export interface Hover {
  leafId: string;
  zone: DropZone;
}

export interface DragNow {
  source: DragSource;
  hover: Hover | null;
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The zone of a point in a pane's box: inside the middle (70% x 70%) the centre, else the edge it
 * is nearest to, measured in shares of the box so a wide pane's top is as easy as its sides.
 */
export function zoneAt(box: Box, x: number, y: number): DropZone {
  const fx = (x - box.left) / box.width;
  const fy = (y - box.top) / box.height;
  if (fx > EDGE_SHARE && fx < 1 - EDGE_SHARE && fy > EDGE_SHARE && fy < 1 - EDGE_SHARE) {
    return "center";
  }
  const near = { left: fx, right: 1 - fx, top: fy, bottom: 1 - fy };
  let best: "left" | "right" | "top" | "bottom" = "left";
  for (const z of ["right", "top", "bottom"] as const) if (near[z] < near[best]) best = z;
  return best;
}

/** The pane of the stage under a point, with its zone; null over no pane. */
export function paneUnder(
  x: number,
  y: number,
  root: ParentNode = document,
): { leafId: string; zone: DropZone } | null {
  for (const node of root.querySelectorAll<HTMLElement>("[data-leaf]")) {
    const r = node.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    return { leafId: node.dataset.leaf!, zone: zoneAt(r, x, y) };
  }
  return null;
}

/**
 * Where a drop of `source` at a point would land, or null when it would do nothing: over no pane,
 * over the pane it comes from, or (a plain tab) over a pane's centre, which swaps only for a pane.
 */
export function hoverFor(source: DragSource, x: number, y: number): Hover | null {
  const over = paneUnder(x, y);
  if (!over) return null;
  if (source.leafId !== undefined && over.leafId === source.leafId) return null;
  if (source.leafId === undefined && over.zone === "center") return null;
  return over;
}

/* ---- the one drag in progress (a pointer carries one thing at a time) ---- */

let now: DragNow | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

const sameHover = (a: Hover | null, b: Hover | null) =>
  a === b || (a !== null && b !== null && a.leafId === b.leafId && a.zone === b.zone);

/** The pointer moved with `source` outside its own strip or header; `null`: back inside. The drop is
 * still read from the pointer, so a refused one still says why. */
export function dragOver(
  source: DragSource,
  point: { x: number; y: number } | null,
  /** False for a source whose drop on a pane is always refused: it shows no preview. */
  previews = true,
) {
  if (point === null) return dragEnd();
  const hover = previews ? hoverFor(source, point.x, point.y) : null;
  const was = now?.source;
  if (
    now &&
    was?.tabId === source.tabId &&
    was.leafId === source.leafId &&
    sameHover(now.hover, hover)
  ) {
    return;
  }
  now = { source, hover };
  emit();
}

/** The drag is over (dropped, cancelled or back inside): the preview goes. */
export function dragEnd() {
  if (now === null) return;
  now = null;
  emit();
}

/** What a drop at `point` would do: the target and zone, or null for nothing. Ends the drag. */
export function dragDrop(source: DragSource, point: { x: number; y: number }): Hover | null {
  const hover = hoverFor(source, point.x, point.y);
  dragEnd();
  return hover;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The drag in progress, or null. */
export const useDrag = (): DragNow | null => useSyncExternalStore(subscribe, () => now);
