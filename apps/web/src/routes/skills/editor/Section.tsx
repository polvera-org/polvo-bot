import type { ReactNode } from "react";

/** A titled stretch of the form: an `h2`, one muted line, then the content. */
export function Section({
  id,
  title,
  description,
  children,
}: {
  id?: string;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className="skill-editor__section"
      aria-labelledby={id ? `${id}-title` : undefined}
    >
      <header className="skill-editor__section-head">
        <h2 id={id ? `${id}-title` : undefined} className="skill-editor__section-title">
          {title}
        </h2>
        {description ? <p className="skill-editor__muted">{description}</p> : null}
      </header>
      {children}
    </section>
  );
}
