import { forwardRef, type HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";

export interface TypingDotsProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  /** What is happening, for screen readers. Default "working". Pass "" when text next to it says so. */
  label?: string;
}

/** Three dots that take turns: someone on the other side is busy. Stops under reduced motion. */
export const TypingDots = forwardRef<HTMLSpanElement, TypingDotsProps>(function TypingDots(
  { label = "working", className, ...rest },
  ref,
) {
  return (
    <span
      {...rest}
      ref={ref}
      className={cx("polvo-typing", className)}
      role={label ? "img" : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
    >
      <span className="polvo-typing__dot" />
      <span className="polvo-typing__dot" />
      <span className="polvo-typing__dot" />
    </span>
  );
});
