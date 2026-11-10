import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";

export interface SuggestionChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Decorative leading icon. */
  icon?: ReactNode;
}

/** Pill with an example prompt ("Who still owes me money?"). Clicking should fill, not send. */
export const SuggestionChip = forwardRef<HTMLButtonElement, SuggestionChipProps>(
  function SuggestionChip({ icon, className, type = "button", children, ...rest }, ref) {
    return (
      <button {...rest} ref={ref} type={type} className={cx("polvo-suggestion-chip", className)}>
        {icon != null ? (
          <span className="polvo-suggestion-chip__icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <span className="polvo-suggestion-chip__label">{children}</span>
      </button>
    );
  },
);
