import {
  POLVO_SEED,
  silhouettePartsMarkup,
  silhouetteSpecForSeed,
  silhouetteStill,
  type Emotion,
  type PolvoExpression,
} from "@polvo/character";
import type { SVGAttributes } from "react";

import { cx } from "../../internal/cx.js";

export interface PolvoIconProps extends Omit<
  SVGAttributes<SVGSVGElement>,
  "children" | "viewBox" | "width" | "height"
> {
  /** Size in pixels. */
  size?: number;
  /** No ink tile: Polvo alone, for a bar that already has a background. */
  bare?: boolean;
  /** A face: `happy`, `hello` and `done` smile, `sleeping` sleeps; the rest is the resting face. */
  expression?: PolvoExpression;
  /** Accessible name. Default "Polvo". Pass "" next to the wordmark. */
  label?: string;
}

const ICON_FACE: Partial<Record<PolvoExpression, Emotion>> = {
  happy: "happy",
  hello: "hello",
  done: "done",
  sleeping: "sleeping",
};

const POLVO_LOOK = silhouetteSpecForSeed(POLVO_SEED);

/**
 * The Polvo icon: Polvo itself, the lagoon octopus the seed `polvo` draws (`silhouette` style),
 * on an ink tile or bare. The icon is the avatar, so the brand and the product are one drawing;
 * the app icons in `public/` are this drawing too (`scripts/app-icons.mjs`).
 */
export function PolvoIcon({
  size = 32,
  bare = false,
  expression = "idle",
  label = "Polvo",
  className,
  ...rest
}: PolvoIconProps) {
  const emotion = ICON_FACE[expression] ?? null;
  const k = bare ? 1 : 0.8;
  const off = (100 - 100 * k) / 2;
  const inner = silhouettePartsMarkup(
    POLVO_LOOK,
    size * k,
    silhouetteStill(POLVO_LOOK, size * k, { emotion }),
  );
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
      {/* built from numbers and token names only */}
      <g transform={`translate(${off} ${off}) scale(${k})`} dangerouslySetInnerHTML={{ __html: inner }} />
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
