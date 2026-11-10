import type { ReactNode } from "react";

import "./section.css";

/**
 * A titled stretch of a long form or page: an `h2`, one muted line, then the content. Use it
 * where the content is not rows (those go in a `RowGroup`, which has its own heading).
 */
export function Section({
  id,
  title,
  description,
  quiet = false,
  className,
  children,
}: {
  /** Also the anchor a `?focus=` link scrolls to. */
  id?: string;
  title: ReactNode;
  description?: ReactNode;
  /** The small muted heading of a `RowGroup`: for groups of facts on a detail screen. */
  quiet?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className={["form-section", quiet && "form-section--quiet", className]
        .filter(Boolean)
        .join(" ")}
      aria-labelledby={id ? `${id}-title` : undefined}
    >
      <header className="form-section__head">
        <h2 id={id ? `${id}-title` : undefined} className="form-section__title">
          {title}
        </h2>
        {description ? (
          typeof description === "string" ? (
            <p className="form-section__note">{description}</p>
          ) : (
            <div className="form-section__note">{description}</div>
          )
        ) : null}
      </header>
      {children}
    </section>
  );
}
