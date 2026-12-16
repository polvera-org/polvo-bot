import { forwardRef, type SVGAttributes } from "react";

import { cx } from "../../internal/cx.js";

/** One pane in the unit square: x, y, w and h run from 0 to 1. */
export interface PaneGlyphRect {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PaneGlyphProps extends Omit<
  SVGAttributes<SVGSVGElement>,
  "children" | "width" | "height" | "viewBox"
> {
  /** The layout, one rect per pane, in the unit square. */
  rects: readonly PaneGlyphRect[];
  /** Ids of the panes drawn solid (the focused one, or the pair on stage on a phone). */
  active: readonly string[];
  /** Width in px; the height is 0.8 of it. Default 20. */
  size?: number;
  /** Names the picture for screen readers ("Layout, 3 panes"). Without it the glyph is decorative. */
  label?: string;
}

const W = 20;
const H = 16;
const INSET = 0.6;
const DIM = 0.38;
const fix = (n: number) => String(Number(n.toFixed(1)));

/** A layout drawn small: each pane a rounded rect, the active ones solid and the rest at 38%. */
export const PaneGlyph = forwardRef<SVGSVGElement, PaneGlyphProps>(function PaneGlyph(
  { rects, active, size = W, label, className, ...rest },
  ref,
) {
  return (
    <svg
      {...rest}
      ref={ref}
      className={cx("polvo-pane-glyph", className)}
      width={size}
      height={(size * H) / W}
      viewBox={`0 0 ${W} ${H}`}
      fill="currentColor"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {rects.map((r) => (
        <rect
          key={r.id}
          x={fix(r.x * W + INSET)}
          y={fix(r.y * H + INSET)}
          width={fix(Math.max(1, r.w * W - 2 * INSET))}
          height={fix(Math.max(1, r.h * H - 2 * INSET))}
          rx={1}
          opacity={active.includes(r.id) ? 1 : DIM}
        />
      ))}
    </svg>
  );
});
