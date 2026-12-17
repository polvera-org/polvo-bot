import type { StageSize } from "./geometry";

/**
 * The stage's size in CSS pixels, as the pane host last measured it: what the readable-size guard
 * (240 × 150 px a half, `geometry.ts`) measures a split against. Null while nothing is measured
 * (no tab on stage, a box with no size): then the guard does not apply, and only the 8-pane cap
 * does.
 */
let size: StageSize | null = null;

export const stageSize = (): StageSize | null => size;

/** Set by the pane host on each resize of the stage; a box with no area reads as not measured. */
export function setStageSize(next: StageSize | null): void {
  size = next && next.w > 0 && next.h > 0 ? { w: next.w, h: next.h } : null;
}
