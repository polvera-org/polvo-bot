import { forwardRef, type HTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";

export type PropertyListProps = HTMLAttributes<HTMLDivElement>;

/** Label-left grid of record properties inside a `SidePanel` (Status, Due, Company…). */
export const PropertyList = forwardRef<HTMLDivElement, PropertyListProps>(function PropertyList(
  { className, ...rest },
  ref,
) {
  return <div {...rest} ref={ref} className={cx("polvo-props", className)} />;
});

export interface PropertyProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /** Visible label on the left ("Due"). Give the control the same `aria-label`. */
  label: ReactNode;
  /** The value: usually a ghost `Select` / `DatePicker` / `Input`, or plain text. */
  children?: ReactNode;
}

/** One row of a `PropertyList`. */
export const Property = forwardRef<HTMLDivElement, PropertyProps>(function Property(
  { label, children, className, ...rest },
  ref,
) {
  return (
    <div {...rest} ref={ref} className={cx("polvo-prop", className)}>
      <span className="polvo-prop__label">{label}</span>
      <div className="polvo-prop__value">{children}</div>
    </div>
  );
});
