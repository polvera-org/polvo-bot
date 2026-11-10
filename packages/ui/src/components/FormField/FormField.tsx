import {
  forwardRef,
  useId,
  type FormHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from "react";

import { cx } from "../../internal/cx.js";

export type FormFieldLayout = "stack" | "row";

export interface FormFieldProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /** What is being asked, in the owner's words: "What should it be good at?" */
  label: ReactNode;
  /** One muted line of help. Explain a term here the first time it appears. */
  description?: ReactNode;
  /** What is wrong and how to fix it. Shown in place of nothing; the description stays. */
  error?: ReactNode;
  /** `stack` = label above the control (default). `row` = label left, a small control right (a Switch). */
  layout?: FormFieldLayout;
  /** Adds "optional" after the label. Fields are required unless they say so. */
  optional?: boolean;
  /**
   * The control. A function receives the ids to wire it up: `labelId` for `aria-labelledby`,
   * `describedBy` for `aria-describedby`, `invalid` for `aria-invalid`.
   */
  children:
    | ReactNode
    | ((ids: { labelId: string; describedBy: string | undefined; invalid: boolean }) => ReactNode);
}

/**
 * Label, help and error around any control that does not bring its own: a Switch, a segmented
 * choice, a picker, an editor. (`Input`, `Textarea` and `Select` already take `label`, `hint`
 * and `error` themselves.) The field is a labelled group, so the control inherits its name.
 */
export const FormField = forwardRef<HTMLDivElement, FormFieldProps>(function FormField(
  { label, description, error, layout = "stack", optional = false, className, children, ...rest },
  ref,
) {
  const id = useId();
  const labelId = `${id}-label`;
  const descriptionId = description != null ? `${id}-description` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [descriptionId, errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div
      {...rest}
      ref={ref}
      role="group"
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      className={cx(
        "polvo-form-field",
        `polvo-form-field--${layout}`,
        error ? "polvo-form-field--invalid" : undefined,
        className,
      )}
    >
      <div className="polvo-form-field__text">
        <span id={labelId} className="polvo-form-field__label">
          {label}
          {optional ? <span className="polvo-form-field__optional"> optional</span> : null}
        </span>
        {description != null ? (
          <span id={descriptionId} className="polvo-form-field__description">
            {description}
          </span>
        ) : null}
      </div>
      <div className="polvo-form-field__control">
        {typeof children === "function"
          ? children({ labelId, describedBy, invalid: Boolean(error) })
          : children}
      </div>
      {error ? (
        <span id={errorId} className="polvo-form-field__error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
});

export interface FormStackProps extends FormHTMLAttributes<HTMLFormElement> {
  children?: ReactNode;
}

/** A `<form>` that spaces its fields and groups evenly. One column, always. */
export const FormStack = forwardRef<HTMLFormElement, FormStackProps>(function FormStack(
  { className, children, ...rest },
  ref,
) {
  return (
    <form {...rest} ref={ref} noValidate className={cx("polvo-form-stack", className)}>
      {children}
    </form>
  );
});
