import { forwardRef, type HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";

export type CountBadgeTone = "accent" | "warning" | "danger" | "neutral";

export interface CountBadgeProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  /** The number to show. 0 (or less) renders nothing, unless `dot` is set. */
  count?: number;
  /** Above this the badge reads "99+". Default 99. */
  max?: number;
  /** `accent` = unread, `warning` = needs you, `danger` = failed, `neutral` = quiet (muted chats). */
  tone?: CountBadgeTone;
  /** A plain dot with no number: "something is here". */
  dot?: boolean;
  /** What the number means, for screen readers: "3 unread". Without it the badge is decorative. */
  label?: string;
}

/** Small pill with a count, or a dot: unread messages, things waiting for you. */
export const CountBadge = forwardRef<HTMLSpanElement, CountBadgeProps>(function CountBadge(
  { count = 0, max = 99, tone = "accent", dot = false, label, className, ...rest },
  ref,
) {
  if (!dot && count <= 0) return null;
  return (
    <span
      {...rest}
      ref={ref}
      className={cx(
        "polvo-count-badge",
        `polvo-count-badge--${tone}`,
        dot && "polvo-count-badge--dot",
        className,
      )}
      aria-hidden={label ? undefined : true}
    >
      {dot ? null : (
        <span aria-hidden={label ? true : undefined}>{count > max ? `${max}+` : count}</span>
      )}
      {label ? <span className="polvo-sr-only">{label}</span> : null}
    </span>
  );
});
