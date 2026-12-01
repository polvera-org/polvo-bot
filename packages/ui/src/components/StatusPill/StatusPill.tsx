import { forwardRef, type HTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import { CheckIcon, HandPalmIcon, XIcon } from "../../internal/icons.js";
import { Icon } from "../Icon/index.js";
import { TypingDots } from "../TypingDots/index.js";

/**
 * How a state reads in words, each colour doing its one job (DESIGN-A.md):
 *
 * - `needs`: a lime pill with its rim. Your turn. No lime on screen means nothing waits on you.
 * - `failed`: flame words with a cross. It broke.
 * - `working`: sky words with moving dots. Work in motion.
 * - `done`: ink words with a check.
 * - `quiet`: muted words. Nothing to report.
 */
export type StatusTone = "needs" | "failed" | "working" | "done" | "quiet";

/** The mark in front of a status: moving dots for work in motion, else a small glyph (`size` px). */
export function statusMark(tone: StatusTone, size = 14): ReactNode {
  switch (tone) {
    case "working":
      return <TypingDots label="" />;
    case "done":
      return <Icon icon={CheckIcon} size={size} />;
    case "needs":
      return <Icon icon={HandPalmIcon} size={size} />;
    case "failed":
      return <Icon icon={XIcon} size={size} />;
    case "quiet":
      return null;
  }
}

/** `md` (default) next to a title; `xs` at 12px with a 12px mark, inside a dense row. */
export type StatusPillSize = "md" | "xs";

export interface StatusPillProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  tone: StatusTone;
  size?: StatusPillSize;
  /** Default: the tone's own mark. `null` for words alone (an avatar beside it already wears it). */
  icon?: ReactNode;
  /** The words. Always say it: colour is never the only signal. */
  children: ReactNode;
}

/**
 * A state in words: "Needs you", "Working", "Didn't work". One look everywhere a state is shown,
 * so lime always means your turn and flame always means it broke.
 */
export const StatusPill = forwardRef<HTMLSpanElement, StatusPillProps>(function StatusPill(
  { tone, size = "md", icon, className, children, ...rest },
  ref,
) {
  const mark = icon === undefined ? statusMark(tone, size === "xs" ? 12 : 14) : icon;
  return (
    <span
      {...rest}
      ref={ref}
      className={cx(
        "polvo-status",
        `polvo-status--${tone}`,
        size === "xs" && "polvo-status--xs",
        className,
      )}
      data-tone={tone}
    >
      {mark}
      <span className="polvo-status__words">{children}</span>
    </span>
  );
});
