/** Clip `s` to at most `max` characters, adding an ellipsis when clipped. */
export function truncateText(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max) + "…";
}

/** Clamp `n` into the inclusive range [lo, hi]. */
export function clampInt(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(Math.trunc(n), lo), hi - 1);
}
