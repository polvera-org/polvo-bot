import { forwardRef, useId, type HTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";

export interface PanelSectionProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  /** Overline heading ("Notes", "Activity", "People"). Names the section. */
  title: ReactNode;
  /** Right side of the heading: a count, a quiet button. */
  aside?: ReactNode;
}

/** A titled block inside a `SidePanel` body (notes, related records, activity). */
export const PanelSection = forwardRef<HTMLElement, PanelSectionProps>(function PanelSection(
  { title, aside, className, children, ...rest },
  ref,
) {
  const id = useId();
  return (
    <section
      {...rest}
      ref={ref}
      aria-labelledby={rest["aria-label"] ? undefined : id}
      className={cx("polvo-panel-section", className)}
    >
      <div className="polvo-panel-section__header">
        <h3 id={id} className="polvo-panel-section__title">
          {title}
        </h3>
        {aside != null ? <span className="polvo-panel-section__aside">{aside}</span> : null}
      </div>
      {children}
    </section>
  );
});
