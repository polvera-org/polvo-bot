import type { SVGAttributes } from "react";

import { cx } from "../../internal/cx.js";
import { POLVO, polvoStillFrame, type PolvoExpression } from "./engine.js";
import { PolvoParts } from "./parts.js";

export interface PolvoIconProps extends Omit<
  SVGAttributes<SVGSVGElement>,
  "children" | "viewBox" | "width" | "height"
> {
  /** Size in pixels. Under 48 it is the 4-nub drawing; at 20 and under it loses the mouth. */
  size?: number;
  /** No ink tile: Polvo alone, for a bar that already has a background. */
  bare?: boolean;
  expression?: PolvoExpression;
  /** Accessible name. Default "Polvo". Pass "" next to the wordmark. */
  label?: string;
}

/**
 * The Polvo icon: the engine's own small-size drawing of Polvo on an ink tile. The icon is the
 * avatar, so the brand and the product are one drawing.
 */
export function PolvoIcon({
  size = 32,
  bare = false,
  expression = "idle",
  label = "Polvo",
  className,
  ...rest
}: PolvoIconProps) {
  const small = size <= 20;
  const frame = polvoStillFrame(POLVO, size < 48 ? "tiny" : "small", expression, {
    mouth: !small,
    glyph: false,
  });
  const k = bare ? 1 : small ? 0.9 : 0.8;
  const off = (100 - 100 * k) / 2;
  return (
    <svg
      {...rest}
      className={cx("polvo-icon", className)}
      viewBox="0 0 100 100"
      width={size}
      height={size}
      {...(label === "" ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
    >
      {bare ? null : (
        <rect width="100" height="100" rx="22.4" style={{ fill: "var(--polvo-char-ink)" }} />
      )}
      <g transform={`translate(${off} ${off + (bare ? 0 : 3 * k)}) scale(${k})`}>
        <PolvoParts frame={frame} />
      </g>
    </svg>
  );
}

/* Wordmark geometry: x-height 40, stroke 11.5, 112 tall. */
const WORDMARK = { w: 249, h: 112, sw: 11.5 };
const circle = (cx_: number, cy: number, r: number): string =>
  `M${cx_ - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0`;
/* p (stem + bowl), o, l, v, o */
const WORDMARK_PATH =
  `M8 32V100${circle(28, 52, 20)}${circle(88.5, 52, 20)}` +
  `M129 8V72M148 32L166 72L184 32${circle(220.5, 52, 20)}`;

export interface PolvoWordmarkProps extends Omit<
  SVGAttributes<SVGSVGElement>,
  "children" | "viewBox" | "width" | "height"
> {
  /** Height in pixels; the width follows. */
  height?: number;
  /** Accessible name. Default "polvo". */
  label?: string;
}

/**
 * The wordmark is drawn, not typeset: five lowercase letters in one round-capped stroke, the same
 * stroke that draws a tentacle. It takes the text colour (`currentColor`).
 */
export function PolvoWordmark({
  height = 24,
  label = "polvo",
  className,
  ...rest
}: PolvoWordmarkProps) {
  return (
    <svg
      {...rest}
      className={cx("polvo-wordmark", className)}
      viewBox={`0 0 ${WORDMARK.w} ${WORDMARK.h}`}
      width={Math.round(((height * WORDMARK.w) / WORDMARK.h) * 100) / 100}
      height={height}
      {...(label === "" ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
    >
      <path
        d={WORDMARK_PATH}
        fill="none"
        stroke="currentColor"
        strokeWidth={WORDMARK.sw}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
