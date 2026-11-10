import { forwardRef, useEffect, useId, useRef, type HTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import { ListSettledContext } from "./enter.js";

export interface ListGroupProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  /** Overline group header ("Overdue", "This week"). Omit for a plain list. */
  title?: ReactNode;
  /** Right side of the header, e.g. a count or a total. */
  aside?: ReactNode;
  /**
   * Heading level of the title. Default 2: lists usually sit right under the page's `h1`.
   * Use 3 inside a section or panel that already has an `h2`.
   */
  headingLevel?: 2 | 3 | 4;
  /** Keep the header stuck to the top while scrolling the group. Default true. */
  sticky?: boolean;
  /** `ListRow`s. */
  children?: ReactNode;
}

/** A list of `ListRow`s with an optional sticky group header. */
export const ListGroup = forwardRef<HTMLElement, ListGroupProps>(function ListGroup(
  { title, aside, headingLevel = 2, sticky = true, className, children, ...rest },
  ref,
) {
  const headId = useId();
  const hasHeader = title != null;
  const Heading = `h${headingLevel}` as const;
  const settled = useRef(false);
  useEffect(() => {
    settled.current = true;
  }, []);
  return (
    <section
      {...rest}
      ref={ref}
      aria-labelledby={hasHeader && !rest["aria-label"] ? headId : undefined}
      className={cx("polvo-list-group", className)}
    >
      {hasHeader ? (
        <div className={cx("polvo-list-group__header", sticky && "polvo-list-group__header--sticky")}>
          <Heading id={headId} className="polvo-list-group__title">
            {title}
          </Heading>
          {aside != null ? <span className="polvo-list-group__aside polvo-num">{aside}</span> : null}
        </div>
      ) : null}
      <ul className="polvo-list-group__list" role="list">
        <ListSettledContext.Provider value={settled}>{children}</ListSettledContext.Provider>
      </ul>
    </section>
  );
});
