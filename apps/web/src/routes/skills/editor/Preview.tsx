import { Badge, Card, CardBody, Markdown } from "@polvo/ui";

/**
 * "How the agent will read this." An agent sees the name and the "use this when" line first, and
 * opens the page only when the task fits. Showing both halves is how the screen teaches what a
 * skill is without a paragraph of explanation.
 */
export function Preview({
  name,
  description,
  body,
}: {
  name: string;
  description: string;
  body: string;
}) {
  return (
    <aside className="skill-editor__preview" aria-label="How an agent will read this">
      <h2 className="skill-editor__section-title">How an agent will read it</h2>
      {/* The first half is printed on the page; only the page itself is an object: one card. */}
      <div className="skill-editor__glance">
        <p className="skill-editor__step">First, it only sees this line</p>
        <p className="skill-editor__glance-name">
          <Badge>{name.trim() || "Name of the skill"}</Badge>
        </p>
        <p className="skill-editor__glance-line">
          {description.trim() || (
            <span className="skill-editor__muted">"Use this when…" goes here.</span>
          )}
        </p>
      </div>
      <div className="skill-editor__glance">
        <p className="skill-editor__step">If the task fits, it opens the whole page</p>
        <Card className="skill-editor__page-view">
          <CardBody>
            {body.trim() ? (
              <Markdown topHeading={3}>{body}</Markdown>
            ) : (
              <p className="skill-editor__muted">Start writing and it appears here.</p>
            )}
          </CardBody>
        </Card>
      </div>
    </aside>
  );
}
