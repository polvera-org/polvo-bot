import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import { XIcon } from "../../internal/icons.js";
import { Icon } from "../Icon/index.js";

export interface FilterChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Filter on. Shows accent-subtle fill and a ×. */
  selected?: boolean;
  /** Called with the next state on click. */
  onSelectedChange?: (selected: boolean) => void;
  /** Decorative leading icon. */
  icon?: ReactNode;
  /** Muted count after the label. */
  count?: number;
}

/** Toggleable list filter ("Overdue", "High priority"). A toggle button (`aria-pressed`). */
export const FilterChip = forwardRef<HTMLButtonElement, FilterChipProps>(function FilterChip(
  {
    selected = false,
    onSelectedChange,
    icon,
    count,
    className,
    type = "button",
    onClick,
    children,
    ...rest
  },
  ref,
) {
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      aria-pressed={selected}
      className={cx("polvo-filter-chip", className)}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) onSelectedChange?.(!selected);
      }}
    >
      {icon != null ? (
        <span className="polvo-filter-chip__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className="polvo-filter-chip__label">{children}</span>
      {count !== undefined ? <span className="polvo-filter-chip__count polvo-num">{count}</span> : null}
      {selected ? (
        <span className="polvo-filter-chip__icon" aria-hidden="true">
          <Icon icon={XIcon} />
        </span>
      ) : null}
    </button>
  );
});
