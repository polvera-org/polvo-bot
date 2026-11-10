import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";

/** `ghost` is borderless until hover/focus: for panel properties and inline edits. */
export type FieldVariant = "default" | "ghost";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  label?: ReactNode;
  hint?: ReactNode;
  /** Error message. Presence marks the field invalid. */
  error?: ReactNode;
  variant?: FieldVariant;
  /** Decorative icon inside the field, before the text (e.g. a search glass). */
  leadingIcon?: ReactNode;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, hint, error, variant = "default", leadingIcon, id, className, ...rest },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const describedBy = [rest["aria-describedby"], hintId, errorId].filter(Boolean).join(" ");

  const input = (
    <input
      {...rest}
      ref={ref}
      id={inputId}
      className={cx(
        "polvo-input",
        variant === "ghost" && "polvo-input--ghost",
        leadingIcon != null && "polvo-input--with-icon",
        error != null && error !== false && "polvo-input--invalid",
        className,
      )}
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy || undefined}
    />
  );

  return (
    <div className="polvo-field">
      {label && (
        <label className="polvo-field__label" htmlFor={inputId}>
          {label}
        </label>
      )}
      {leadingIcon != null ? (
        <span className="polvo-input-wrap">
          <span className="polvo-input__icon" aria-hidden="true">
            {leadingIcon}
          </span>
          {input}
        </span>
      ) : (
        input
      )}
      {hint && (
        <span id={hintId} className="polvo-field__hint">
          {hint}
        </span>
      )}
      {error && (
        <span id={errorId} className="polvo-field__error">
          {error}
        </span>
      )}
    </div>
  );
});
