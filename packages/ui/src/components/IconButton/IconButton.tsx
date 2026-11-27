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
  /** Shows a spinner in place of the icon and blocks clicks. Keeps focus (aria-disabled, not disabled). */
  loading?: boolean;
}

/** Round, icon-only button. The accessible name doubles as the native tooltip. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    icon,
    variant = "ghost",
    size = "md",
    loading = false,
    className,
    type = "button",
    title,
    onClick,
    ...rest
  },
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
        loading && "polvo-button--loading",
        className,
      )}
      aria-busy={loading ? true : rest["aria-busy"]}
      aria-disabled={loading ? true : rest["aria-disabled"]}
      onClick={loading ? undefined : onClick}
    >
      {loading ? (
        <span className="polvo-button__spinner" aria-hidden="true" />
      ) : (
        <span className="polvo-button__icon" aria-hidden="true">
          {icon}
        </span>
      )}
    </button>
  );
});
