import { forwardRef, useId, type HTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";

export interface RowGroupProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  /** Small heading above the group ("Your team"). Omit for a group that needs no name. */
  title?: ReactNode;
  /** Right side of the heading: a count, a quiet link. */
  aside?: ReactNode;
  /** One muted line under the group: what these settings do, in plain words. */
  note?: ReactNode;
  /** Heading level of the title. Default 2 (right under the screen's `h1`). */
  headingLevel?: 2 | 3 | 4;
  /** `NavRow`s, `FormField`s, or any rows. Each direct child is one row. */
  children?: ReactNode;
}

/**
 * A few related rows on one soft rounded surface, with hairlines between them: the settings
 * list, the sections of a form, the facts on a profile. Rows that belong together sit together.
 */
export const RowGroup = forwardRef<HTMLElement, RowGroupProps>(function RowGroup(
  { title, aside, note, headingLevel = 2, className, children, ...rest },
  ref,
) {
  const id = useId();
  const Heading = `h${headingLevel}` as const;
  const named = title != null;
  return (
    <section
      {...rest}
      ref={ref}
      aria-labelledby={named && !rest["aria-label"] ? id : undefined}
      className={cx("polvo-row-group", className)}
    >
      {named ? (
        <div className="polvo-row-group__header">
          <Heading id={id} className="polvo-row-group__title">
            {title}
          </Heading>
          {aside != null ? <span className="polvo-row-group__aside">{aside}</span> : null}
        </div>
      ) : null}
      <div className="polvo-row-group__surface">{children}</div>
      {note != null ? <p className="polvo-row-group__note">{note}</p> : null}
    </section>
  );
});
