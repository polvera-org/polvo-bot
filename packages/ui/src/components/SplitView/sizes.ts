/** Which way a split runs. `row`: side by side. `col`: one above the other. */
export type SplitDir = "row" | "col";

/** The smallest a pane may be: `row` is a width, `col` a height, in CSS pixels. */
export interface SplitMinPx {
  row: number;
  col: number;
}

export const SPLIT_MIN_PX: SplitMinPx = { row: 200, col: 120 };

/** Sizes and shares are kept at 4 decimals: a hundredth of a percent, under a pixel. */
export const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/**
 * The weight each child is drawn with: its size, or an even share (1 / count) when the size is
 * missing, not finite or not above 0. Never NaN.
 */
export function weightsOf(sizes: readonly number[], count: number): number[] {
  return Array.from({ length: count }, (_, i) => {
    const s = sizes[i];
    return s !== undefined && Number.isFinite(s) && s > 0 ? s : 1 / count;
  });
}

/**
 * The sizes after the border between child `index` and `index + 1` moved so that child `index`
 * takes `share` of the whole split. The two neighbours share what they had between them; every
 * other child keeps its share. The result sums to 1, at 4 decimals.
 *
 * Returns the same array when nothing changes: no border after `index`, a share that is not
 * strictly inside what the two neighbours hold, or the share child `index` already has.
 */
export function sizesAfterResize(sizes: readonly number[], index: number, share: number): number[] {
  const out = sizes as number[];
  if (!Number.isInteger(index) || index < 0 || index >= sizes.length - 1) return out;
  const weights = weightsOf(sizes, sizes.length);
  const total = weights.reduce((a, b) => a + b, 0);
  const shares = weights.map((w) => w / total);
  const pair = shares[index]! + shares[index + 1]!;
  if (!Number.isFinite(share) || share <= 0 || share >= pair) return out;
  if (round4(share) === round4(shares[index]!)) return out;
  const next = shares.map(round4);
  next[index] = round4(share);
  next[index + 1] = round4(pair - share);
  return next;
}
