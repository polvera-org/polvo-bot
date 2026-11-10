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
      className="agent-editor__section"
      aria-labelledby={id ? `${id}-title` : undefined}
    >
      <header className="agent-editor__section-head">
        <h2 id={id ? `${id}-title` : undefined} className="agent-editor__section-title">
          {title}
        </h2>
        {description ? <p className="agent-editor__section-note">{description}</p> : null}
      </header>
      {children}
    </section>
  );
}
