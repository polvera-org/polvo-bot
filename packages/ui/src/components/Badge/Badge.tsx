import { forwardRef, type HTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";

export type BadgeVariant = "neutral" | "accent" | "success" | "warning" | "danger";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  /** Quiet list style: a 6px colored dot + muted text, no fill. */
  dot?: boolean;
  children?: ReactNode;
}

export const Badge = forwardRef<HTMLSpanElement, BadgeProps>(function Badge(
  { variant = "neutral", dot = false, className, children, ...rest },
  ref,
) {
  return (
    <span
      {...rest}
      ref={ref}
      className={cx("polvo-badge", `polvo-badge--${variant}`, dot && "polvo-badge--dot", className)}
    >
      {dot ? <span className="polvo-badge__dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
});
