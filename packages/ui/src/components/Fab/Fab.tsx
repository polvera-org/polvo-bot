import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";

export interface FabProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  /** The icon (decorative; a Phosphor icon through `Icon`). */
  icon: ReactNode;
  /** What it does: "New agent". The accessible name, the tooltip, and the text when `extended`. */
  label: string;
  /** Show the label next to the icon (a pill instead of a circle). */
  extended?: boolean;
}

/**
 * Floating action button: the one thing you can add on this screen. At most one per screen, and
 * only on a list. `Screen` places it (its `fab` slot); on its own it is just a round button.
 */
export const Fab = forwardRef<HTMLButtonElement, FabProps>(function Fab(
  { icon, label, extended = false, className, type = "button", title, ...rest },
  ref,
) {
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      title={title ?? (extended ? undefined : label)}
      aria-label={extended ? undefined : label}
      className={cx("polvo-fab", extended && "polvo-fab--extended", className)}
    >
      <span className="polvo-fab__icon" aria-hidden="true">
        {icon}
      </span>
      {extended ? <span className="polvo-fab__label">{label}</span> : null}
    </button>
  );
});
