import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";

/** `positive` = money in / good, `negative` = overdue / bad, `warning` = waiting. */
export type StatTone = "neutral" | "positive" | "negative" | "warning";

export interface StatProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "value"> {
  /** "Received", "To receive", "Overdue". */
  label: ReactNode;
  /** The number. Use `Money` for amounts; multiple currencies = one line each. */
  value: ReactNode;
  /** Muted line under the value ("3 payments"). */
  hint?: ReactNode;
  /** Colors the value. Keep `neutral` unless the color means something right now. */
  tone?: StatTone;
  /** With `onClick` the tile is a toggle button (it applies a filter); marks it pressed. */
  selected?: boolean;
}

/** Summary tile: label, big tabular value, optional hint. Clickable when given `onClick`. */
export const Stat = forwardRef<HTMLButtonElement, StatProps>(function Stat(
  { label, value, hint, tone = "neutral", selected, onClick, className, type = "button", ...rest },
  ref,
) {
  const classes = cx(
    "polvo-stat",
    `polvo-stat--${tone}`,
    onClick && "polvo-stat--interactive",
    className,
  );
  const content = (
    <>
      <span className="polvo-stat__label">{label}</span>
      <span className="polvo-stat__value polvo-num">{value}</span>
      {hint != null ? <span className="polvo-stat__hint">{hint}</span> : null}
    </>
  );
  if (!onClick) {
    return <div className={classes}>{content}</div>;
  }
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      aria-pressed={selected ?? undefined}
      className={classes}
      onClick={onClick}
    >
      {content}
    </button>
  );
});
