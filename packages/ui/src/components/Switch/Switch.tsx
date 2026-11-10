import { forwardRef, useId, useState, type ButtonHTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";

export interface SwitchProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "onChange" | "value" | "defaultValue"
> {
  /** Controlled state. Omit for uncontrolled. */
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  /** Visible label (left). Without it, pass `aria-label`. */
  label?: ReactNode;
  /** Plain-language explanation under the label. */
  description?: ReactNode;
}

/** On/off toggle that applies immediately (e.g. an assistant's abilities). */
export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  {
    checked,
    defaultChecked = false,
    onCheckedChange,
    label,
    description,
    disabled,
    id,
    className,
    onClick,
    ...rest
  },
  ref,
) {
  const autoId = useId();
  const switchId = id ?? autoId;
  const labelId = label != null ? `${switchId}-label` : undefined;
  const descriptionId = description != null ? `${switchId}-description` : undefined;
  const isControlled = checked !== undefined;
  const [inner, setInner] = useState(defaultChecked);
  const on = isControlled ? checked : inner;

  const control = (
    <button
      {...rest}
      ref={ref}
      id={switchId}
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby={labelId}
      aria-describedby={descriptionId}
      disabled={disabled}
      className="polvo-switch__control"
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        if (!isControlled) setInner(!on);
        onCheckedChange?.(!on);
      }}
    >
      <span className="polvo-switch__thumb" aria-hidden="true" />
    </button>
  );

  return (
    <div className={cx("polvo-switch", disabled && "polvo-switch--disabled", className)}>
      {label != null || description != null ? (
        <div className="polvo-switch__text">
          {label != null ? (
            <label id={labelId} htmlFor={switchId} className="polvo-switch__label">
              {label}
            </label>
          ) : null}
          {description != null ? (
            <span id={descriptionId} className="polvo-switch__description">
              {description}
            </span>
          ) : null}
        </div>
      ) : null}
      {control}
    </div>
  );
});
