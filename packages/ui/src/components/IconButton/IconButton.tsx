import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import type { ButtonVariant } from "../Button/index.js";

export type IconButtonSize = "sm" | "md";

export interface IconButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "children" | "aria-label"
> {
  /** The icon (decorative; a Phosphor icon through `Icon`). */
  icon: ReactNode;
  /** Required: icon-only buttons have no visible text. Also used as the tooltip. */
  "aria-label": string;
  variant?: ButtonVariant;
  /** `sm` = 32px, `md` = 40px (44px on touch widths). */
  size?: IconButtonSize;
}

/** Round, icon-only button. The accessible name doubles as the native tooltip. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, variant = "ghost", size = "md", className, type = "button", title, ...rest },
  ref,
) {
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      title={title ?? rest["aria-label"]}
      className={cx(
        "polvo-button",
        `polvo-button--${variant}`,
        "polvo-icon-button",
        `polvo-icon-button--${size}`,
        className,
      )}
    >
      <span className="polvo-button__icon" aria-hidden="true">
        {icon}
      </span>
    </button>
  );
});
