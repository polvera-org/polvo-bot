import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useRef,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";

/** `circle` is the round task-completion style. */
export type CheckboxShape = "square" | "circle";

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  shape?: CheckboxShape;
  label?: ReactNode;
  hint?: ReactNode;
  /** Error message. Presence marks the field invalid. */
  error?: ReactNode;
  /** Visual third state, applied through the DOM `indeterminate` property. */
  indeterminate?: boolean;
}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, hint, error, indeterminate = false, shape = "square", disabled, id, className, ...rest },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const describedBy = [rest["aria-describedby"], hintId, errorId].filter(Boolean).join(" ");

  const innerRef = useRef<HTMLInputElement>(null);
  const setRef = useCallback(
    (node: HTMLInputElement | null) => {
      innerRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  // `indeterminate` is a DOM property, not an attribute: set it imperatively.
  useEffect(() => {
    if (innerRef.current) innerRef.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return (
    <div
      className={[
        "polvo-checkbox",
        shape === "circle" && "polvo-checkbox--circle",
        error && "polvo-checkbox--invalid",
        disabled && "polvo-checkbox--disabled",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="polvo-checkbox__row">
        <span className="polvo-checkbox__control">
          <input
            {...rest}
            ref={setRef}
            id={inputId}
            type="checkbox"
            disabled={disabled}
            className="polvo-checkbox__input"
            aria-checked={indeterminate ? "mixed" : undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy || undefined}
          />
          <span className="polvo-checkbox__box" aria-hidden="true" />
        </span>
        {label && (
          <label className="polvo-checkbox__label" htmlFor={inputId}>
            {label}
          </label>
        )}
      </div>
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
