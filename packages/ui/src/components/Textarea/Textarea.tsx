import {
  forwardRef,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";

import { cx } from "../../internal/cx.js";
import type { FieldVariant } from "../Input/index.js";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: ReactNode;
  hint?: ReactNode;
  /** Error message. Presence marks the field invalid. */
  error?: ReactNode;
  /** Grow the height to fit content instead of scrolling. Recommended for notes. */
  autosize?: boolean;
  /** `ghost` is borderless until hover/focus: for notes inside panels. */
  variant?: FieldVariant;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  {
    label,
    hint,
    error,
    autosize = false,
    variant = "default",
    id,
    className,
    rows = 3,
    value,
    onInput,
    ...rest
  },
  ref,
) {
  const autoId = useId();
  const textareaId = id ?? autoId;
  const hintId = hint ? `${textareaId}-hint` : undefined;
  const errorId = error ? `${textareaId}-error` : undefined;
  const describedBy = [rest["aria-describedby"], hintId, errorId].filter(Boolean).join(" ");

  const innerRef = useRef<HTMLTextAreaElement>(null);
  const setRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      innerRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  const grow = useCallback(() => {
    const el = innerRef.current;
    if (!el || !autosize) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [autosize]);

  useLayoutEffect(() => {
    grow();
  }, [grow, value]);

  return (
    <div className="polvo-field">
      {label && (
        <label className="polvo-field__label" htmlFor={textareaId}>
          {label}
        </label>
      )}
      <textarea
        {...rest}
        ref={setRef}
        id={textareaId}
        rows={rows}
        value={value}
        onInput={(event) => {
          grow();
          onInput?.(event);
        }}
        className={cx(
          "polvo-textarea",
          variant === "ghost" && "polvo-textarea--ghost",
          autosize && "polvo-textarea--autosize",
          error != null && error !== false && "polvo-textarea--invalid",
          className,
        )}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
      />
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
