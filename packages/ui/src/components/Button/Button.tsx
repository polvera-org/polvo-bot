import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";

/**
 * `sky` is conversation (send, start, open Polvo). `primary` is consent: solid ink, the button
 * that lets something happen. `secondary` (the default) is an edged ghost for everything else,
 * `ghost` the same without the edge. `danger` is for what cannot be undone.
 */
export type ButtonVariant = "primary" | "sky" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";
/** `solid` fills the danger variant; reserve it for the confirm button inside a dialog. */
export type ButtonTone = "subtle" | "solid";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Only affects `variant="danger"`: `subtle` (default) at rest, `solid` inside confirms. */
  tone?: ButtonTone;
  /** Icon before the label (decorative; a Phosphor icon through `Icon`). */
  leadingIcon?: ReactNode;
  /** Icon after the label (decorative). */
  trailingIcon?: ReactNode;
  /** Shows a spinner and blocks clicks. Keeps focus (aria-disabled, not disabled). */
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    size = "md",
    tone = "subtle",
    leadingIcon,
    trailingIcon,
    loading = false,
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
      className={cx(
        "polvo-button",
        `polvo-button--${variant}`,
        `polvo-button--${size}`,
        variant === "danger" && tone === "solid" && "polvo-button--solid",
        loading && "polvo-button--loading",
        className,
      )}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={loading ? undefined : onClick}
    >
      {loading ? (
        <span className="polvo-button__spinner" aria-hidden="true" />
      ) : leadingIcon ? (
        <span className="polvo-button__icon" aria-hidden="true">
          {leadingIcon}
        </span>
      ) : null}
      {children}
      {trailingIcon ? (
        <span className="polvo-button__icon" aria-hidden="true">
          {trailingIcon}
        </span>
      ) : null}
    </button>
  );
});
