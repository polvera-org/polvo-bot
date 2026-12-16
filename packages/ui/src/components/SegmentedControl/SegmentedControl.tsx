import {
  forwardRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { cx } from "../../internal/cx.js";

export interface SegmentedOption {
  value: string;
  /** Visible text; with `iconOnly` it becomes the accessible name and tooltip. */
  label: string;
  icon?: ReactNode;
  /** Muted count after the label, e.g. `Open 3`. */
  count?: number;
  disabled?: boolean;
}

export type SegmentedControlSize = "sm" | "md";

export interface SegmentedControlProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "onChange" | "defaultValue" | "aria-label"
> {
  options: readonly SegmentedOption[];
  /** Controlled value. Omit for uncontrolled. */
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Show icons only (each option needs an `icon`); labels move to aria-label + tooltip. */
  iconOnly?: boolean;
  /** Options wrap onto more lines instead of one track, for many options in a narrow place. */
  wrap?: boolean;
  size?: SegmentedControlSize;
  /** Required: names the radio group ("Status", "View"). */
  "aria-label": string;
}

/** Pill-shaped single choice (scope or view switch). Keyboard and semantics of a radio group. */
export const SegmentedControl = forwardRef<HTMLDivElement, SegmentedControlProps>(
  function SegmentedControl(
    {
      options,
      value,
      defaultValue,
      onValueChange,
      iconOnly = false,
      wrap = false,
      size = "md",
      className,
      onKeyDown,
      ...rest
    },
    ref,
  ) {
    const isControlled = value !== undefined;
    const [inner, setInner] = useState(defaultValue ?? options[0]?.value ?? "");
    const current = isControlled ? value : inner;
    const enabled = options.filter((o) => !o.disabled);
    const tabStop = options.some((o) => o.value === current && !o.disabled)
      ? current
      : enabled[0]?.value;

    const select = (next: string) => {
      if (next === current) return;
      if (!isControlled) setInner(next);
      onValueChange?.(next);
    };

    const onGroupKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
      onKeyDown?.(event);
      const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
      const backward = event.key === "ArrowLeft" || event.key === "ArrowUp";
      if (!forward && !backward && event.key !== "Home" && event.key !== "End") return;
      event.preventDefault();
      if (enabled.length === 0) return;
      const at = enabled.findIndex((o) => o.value === current);
      let index: number;
      if (event.key === "Home") index = 0;
      else if (event.key === "End") index = enabled.length - 1;
      else index = (Math.max(at, 0) + (forward ? 1 : -1) + enabled.length) % enabled.length;
      const next = enabled[index];
      if (!next) return;
      select(next.value);
      const radios = event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]');
      Array.from(radios)
        .find((el) => el.dataset.value === next.value)
        ?.focus();
    };

    return (
      <div
        {...rest}
        ref={ref}
        role="radiogroup"
        className={cx(
          "polvo-segmented",
          `polvo-segmented--${size}`,
          iconOnly && "polvo-segmented--icon-only",
          wrap && "polvo-segmented--wrap",
          className,
        )}
        onKeyDown={onGroupKeyDown}
      >
        {options.map((option) => {
          const checked = option.value === current;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={iconOnly ? option.label : undefined}
              title={iconOnly ? option.label : undefined}
              data-value={option.value}
              disabled={option.disabled}
              tabIndex={option.value === tabStop ? 0 : -1}
              className="polvo-segmented__option"
              onClick={() => select(option.value)}
            >
              {option.icon ? (
                <span className="polvo-segmented__icon" aria-hidden="true">
                  {option.icon}
                </span>
              ) : null}
              {iconOnly ? null : <span className="polvo-segmented__label">{option.label}</span>}
              {!iconOnly && option.count !== undefined ? (
                <span className="polvo-segmented__count polvo-num">{option.count}</span>
              ) : null}
            </button>
          );
        })}
      </div>
    );
  },
);
