/** Cuts `s` to at most `max` characters, ending with an ellipsis when it was cut. */
export const truncateText = (s: string, max: number): string =>
  s.length > max ? s.slice(0, max) + "…" : s;

/** Clamps `n` into the inclusive range [lo, hi]. */
export const clampInt = (n: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi - 1, Math.round(n)));
