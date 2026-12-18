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

/** A sidebar item (agent chat or file) dragged onto a pane or onto the empty stage ("/"). */
export interface ContentDrag {
  kind: "content";
  /** Content id to open on drop, or null for a newcomer agent whose chat is created on drop. */
  content: string | null;
  label: string;
  /** Never set on a content drag; keeps `drag?.source.leafId` sound where a pane compares it. */
  leafId?: never;
  /** Never set either: a content drag comes from no tab. */
  tabId?: never;
}

/** Anything dragged onto the stage: an existing tab or pane (`DragSource`) or a sidebar item. */
export type DragItem = DragSource | ContentDrag;

export const isContentDrag = (item: DragItem): item is ContentDrag =>
  "kind" in item && item.kind === "content";

/** A pane the drag is over, and the zone of it. */
export interface PaneHover {
  leafId: string;
  zone: DropZone;
  /** The centre's label ("Swap" | "Open here" | "Replace"); none means the preview's default. */
  word?: string;
}

/** The empty stage (nothing open, so no pane): a sidebar item opens as a tab of its own. */
export interface StageHover {
  leafId: null;
  zone: "center";
  word: "Open in new tab";
}

export type Hover = PaneHover | StageHover;

export interface DragNow {
  source: DragItem;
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

interface LeafUnder {
  node: HTMLElement;
  leafId: string;
  zone: DropZone;
}

function leafUnder(x: number, y: number, root: ParentNode): LeafUnder | null {
  for (const node of root.querySelectorAll<HTMLElement>("[data-leaf]")) {
    const r = node.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    return { node, leafId: node.dataset.leaf!, zone: zoneAt(r, x, y) };
  }
  return null;
}

/** The pane of the stage under a point, with its zone; null over no pane. */
export function paneUnder(
  x: number,
  y: number,
  root: ParentNode = document,
): { leafId: string; zone: DropZone } | null {
  const over = leafUnder(x, y, root);
  return over && { leafId: over.leafId, zone: over.zone };
}

/** Whether a point is inside the stage's box while it holds no pane (the empty `/` stage). */
function overEmptyStage(x: number, y: number, root: ParentNode): boolean {
  if (root.querySelector("[data-leaf]") !== null) return false;
  const r = root.querySelector<HTMLElement>("#shell-stage")?.getBoundingClientRect();
  return (
    !!r && r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  );
}

/** What a sidebar item over a point would do (a pane marks itself `data-empty`, `data-grouped` and, outside any tab, `data-untabbed`). */
function contentHover(x: number, y: number, root: ParentNode): Hover | null {
  const over = leafUnder(x, y, root);
  if (!over) {
    return overEmptyStage(x, y, root)
      ? { leafId: null, zone: "center", word: "Open in new tab" }
      : null;
  }
  const { leafId, zone, node } = over;
  // a screen drawn before its tab exists is no pane of the layout (its `data-leaf` is its content):
  // a drop could not find it, so it offers nothing
  if (node.dataset.untabbed === "true") return null;
  if (node.dataset.empty === "true") return { leafId, zone: "center", word: "Open here" };
  if (zone !== "center") return { leafId, zone };
  // the middle of a filled pane: replace it in a group; a plain tab's only pane has nothing to swap
  return node.dataset.grouped === "true" ? { leafId, zone, word: "Replace" } : null;
}

/**
 * Where a drop of `source` at a point would land, or null when it would do nothing. A plain tab or
 * a pane: over no pane, over the pane it comes from, or (a plain tab) over a pane's centre, which
 * swaps only for a pane. A sidebar item (checked first, it has no tab or pane of its own): an empty
 * pane anywhere, a filled pane's edge or (in a group) centre, or the empty stage.
 */
export function hoverFor(
  source: DragSource,
  x: number,
  y: number,
  root?: ParentNode,
): PaneHover | null;
export function hoverFor(
  source: ContentDrag,
  x: number,
  y: number,
  root?: ParentNode,
): Hover | null;
export function hoverFor(source: DragItem, x: number, y: number, root?: ParentNode): Hover | null;
export function hoverFor(
  source: DragItem,
  x: number,
  y: number,
  root: ParentNode = document,
): Hover | null {
  if (isContentDrag(source)) return contentHover(x, y, root);
  const over = paneUnder(x, y, root);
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
  a === b ||
  (a !== null && b !== null && a.leafId === b.leafId && a.zone === b.zone && a.word === b.word);

const sameSource = (a: DragItem | undefined, b: DragItem) => {
  if (!a) return false;
  if (isContentDrag(a) || isContentDrag(b)) {
    return isContentDrag(a) && isContentDrag(b) && a.content === b.content && a.label === b.label;
  }
  return a.tabId === b.tabId && a.leafId === b.leafId;
};

/** The pointer moved with `source` outside its own strip or header; `null`: back inside. The drop is
 * still read from the pointer, so a refused one still says why. */
export function dragOver(
  source: DragItem,
  point: { x: number; y: number } | null,
  /** False for a source whose drop on a pane is always refused: it shows no preview. */
  previews = true,
) {
  if (point === null) return dragEnd();
  const hover = previews ? hoverFor(source, point.x, point.y) : null;
  if (now && sameSource(now.source, source) && sameHover(now.hover, hover)) return;
  now = { source, hover };
  emit();
}

/** Synchronous read for non-React listeners (a key handler), where a hook cannot be called. */
export const isDragging = (): boolean => now !== null;

/** The drag is over (dropped, cancelled or back inside): the preview goes. */
export function dragEnd() {
  if (now === null) return;
  now = null;
  emit();
}

/** What a drop at `point` would do: the target and zone, or null for nothing. Ends the drag. */
export function dragDrop(source: DragSource, point: { x: number; y: number }): PaneHover | null;
export function dragDrop(source: ContentDrag, point: { x: number; y: number }): Hover | null;
export function dragDrop(source: DragItem, point: { x: number; y: number }): Hover | null;
export function dragDrop(source: DragItem, point: { x: number; y: number }): Hover | null {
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
