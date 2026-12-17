import type { LayoutTab, PaneDir, PaneLeaf, PaneNode } from "./tree";
import { leavesOf } from "./tree";

/**
 * Where each pane sits (docs/plans/multiplexing-blueprint.md, section 2.3): rectangles in the unit
 * square, the neighbour in a direction, the readable-size guard and the phone's pairs. Pure.
 */

/** One pane in the unit square: x, y, w and h run from 0 to 1 (`PaneGlyph`'s `rects`). */
export interface PaneRect {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A direction to move in, by key. */
export type Dir = "left" | "right" | "up" | "down";

/** The stage in CSS pixels. */
export interface StageSize {
  w: number;
  h: number;
}

/** A half under this is too small to read: 240 px wide for a split right, 150 px high below. */
export const SPLIT_MIN_W = 240;
export const SPLIT_MIN_H = 150;

/**
 * Each leaf's rectangle, in reading order, from the tree and its sizes (see `weights`).
 */
export function layoutRects(root: PaneNode): PaneRect[] {
  const out: PaneRect[] = [];
  lay(root, { x: 0, y: 0, w: 1, h: 1 }, out);
  return out;
}

/**
 * Each kid's share of a split, as `SplitView` draws it (`weightsOf` in `@polvo/ui`): its size over
 * the sum, a bad size (missing, not finite, not above 0) weighing 1 / n. So the glyph, the
 * neighbour search and the guard measure what is on screen even before a document is repaired.
 */
function weights(sizes: readonly number[], n: number): number[] {
  const w = Array.from({ length: n }, (_, i) => {
    const s = sizes[i];
    return s !== undefined && Number.isFinite(s) && s > 0 ? s : 1 / n;
  });
  const sum = w.reduce((a, b) => a + b, 0);
  return Number.isFinite(sum) ? w.map((x) => x / sum) : w.map(() => 1 / n);
}

function lay(n: PaneNode, box: Omit<PaneRect, "id">, out: PaneRect[]): void {
  const { x, y, w, h } = box;
  if (n.t === "leaf") {
    out.push({ id: n.id, x, y, w, h });
    return;
  }
  const shares = weights(n.sizes, n.kids.length);
  let at = 0;
  n.kids.forEach((kid, i) => {
    const share = shares[i]!;
    // The last kid ends exactly at the edge, whatever the floating point sum.
    const span = i === n.kids.length - 1 ? 1 - at : share;
    if (n.dir === "row") lay(kid, { x: x + at * w, y, w: span * w, h }, out);
    else lay(kid, { x, y: y + at * h, w, h: span * h }, out);
    at += share;
  });
}

const EPS = 1e-9;

/**
 * The pane to move to from `fromLeafId` in direction `dir`: the nearest one whose centre is on
 * that side, one that overlaps on the other axis first (the pane straight across). Without one,
 * the mockup's rule: a pane mostly in that direction, nearest by distance along the direction plus
 * twice the distance across it. Null when there is none (an edge, or a plain tab).
 */
export function neighbour(rects: readonly PaneRect[], fromLeafId: string, dir: Dir): string | null {
  const from = rects.find((r) => r.id === fromLeafId);
  if (!from) return null;
  let best: Candidate | null = null;
  for (const r of rects) {
    const c = r.id === fromLeafId ? null : candidate(from, r, dir);
    if (c && (!best || beats(c, best))) best = c;
  }
  return best?.id ?? null;
}

interface Candidate {
  id: string;
  /** Overlaps `from` on the axis across the direction: straight across. */
  overlaps: boolean;
  /** Distance along the direction plus twice the distance across it, centre to centre. */
  d: number;
}

/** `r` as a pane to move to from `from` in `dir`, or null when it is not that way. */
function candidate(from: PaneRect, r: PaneRect, dir: Dir): Candidate | null {
  const horizontal = dir === "left" || dir === "right";
  const sign = dir === "left" || dir === "up" ? -1 : 1;
  const ox = r.x + r.w / 2 - (from.x + from.w / 2);
  const oy = r.y + r.h / 2 - (from.y + from.h / 2);
  const along = horizontal ? ox : oy;
  const across = horizontal ? oy : ox;
  if (along * sign <= EPS) return null;
  const overlaps = horizontal
    ? r.y < from.y + from.h - EPS && r.y + r.h > from.y + EPS
    : r.x < from.x + from.w - EPS && r.x + r.w > from.x + EPS;
  // A pane off to the side and more across than along is not "that way".
  if (!overlaps && Math.abs(across) > Math.abs(along)) return null;
  return { id: r.id, overlaps, d: Math.abs(along) + Math.abs(across) * 2 };
}

/** Straight across first, then the nearer; a tie keeps the first in reading order. */
const beats = (c: Candidate, best: Candidate) =>
  c.overlaps !== best.overlaps ? c.overlaps : c.d < best.d - EPS;

/**
 * Whether a pane has room to split in two and keep both halves readable on this stage: false when
 * a half would be under 240 px wide (`row`, a split right) or 150 px high (`col`, a split below).
 */
export function roomToSplit(rect: PaneRect, stage: StageSize, dir: PaneDir): boolean {
  const half = dir === "row" ? (rect.w * stage.w) / 2 : (rect.h * stage.h) / 2;
  const least = dir === "row" ? SPLIT_MIN_W : SPLIT_MIN_H;
  return Number.isFinite(half) && half >= least - EPS;
}

/** The guard as the ops take it (`OpOptions.roomFor`), for one stage size. */
export function roomOn(
  stage: StageSize,
): (tab: LayoutTab, leafId: string, dir: PaneDir) => boolean {
  return (tab, leafId, dir) => {
    const rect = layoutRects(tab.root).find((r) => r.id === leafId);
    return rect ? roomToSplit(rect, stage, dir) : false;
  };
}

/** Leaves two by two in reading order: the phone's pairs (an odd one out is alone, last). */
export function pairsOf(root: PaneNode): PaneLeaf[][] {
  const leaves = leavesOf(root);
  const out: PaneLeaf[][] = [];
  for (let i = 0; i < leaves.length; i += 2) out.push(leaves.slice(i, i + 2));
  return out;
}
