import { forwardRef, type HTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";

export interface PageHeaderProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  /** Page title (24/600), rendered as the page's `h1`. */
  title: ReactNode;
  /** One muted line under the title: what this page is for. */
  description?: ReactNode;
  /** The single primary action (one loud thing per screen). */
  primaryAction?: ReactNode;
  /** Quiet actions before the primary one (secondary/ghost buttons, a "⋯" Menu). */
  secondaryActions?: ReactNode;
  /** Before the title, e.g. a back IconButton on detail pages. */
  leading?: ReactNode;
}

/** Title + optional description + right-aligned actions at the top of every page. */
export const PageHeader = forwardRef<HTMLElement, PageHeaderProps>(function PageHeader(
  { title, description, primaryAction, secondaryActions, leading, className, ...rest },
  ref,
) {
  const hasActions = primaryAction != null || secondaryActions != null;
  return (
    <header {...rest} ref={ref} className={cx("polvo-page-header", className)}>
      {leading != null ? <div className="polvo-page-header__leading">{leading}</div> : null}
      <div className="polvo-page-header__text">
        <h1 className="polvo-page-header__title">{title}</h1>
        {description != null ? <p className="polvo-page-header__description">{description}</p> : null}
      </div>
      {hasActions ? (
        <div className="polvo-page-header__actions">
          {secondaryActions}
          {primaryAction}
        </div>
      ) : null}
    </header>
  );
});
