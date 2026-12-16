import type { ApprovalDetail } from "@polvo/shared";
import { Card, ScrollArea, StatusPill } from "@polvo/ui";
import type { ReactNode } from "react";

import "./chat-card.css";

/**
 * One thing that happened in a conversation (the chat, a call), and what you can do about it.
 *
 * Printed on the page by default: a line that names it, tied to its details by one rule on the
 * left. No box. The box is kept for the one thing that waits on a yes or a no (`consent`): the
 * kit's consent card, an ink edge, never with a character on it.
 */
export function ChatCard({
  consent = false,
  tone,
  pill,
  icon,
  title,
  children,
  actions,
  testId,
  scrollBody = false,
}: {
  /** It waits on the owner's yes or no: drawn as the consent card. */
  consent?: boolean;
  /** `needs` = your turn (lime), `failed` = it broke (flame). */
  tone?: "needs" | "failed";
  /** The state in a pill before (or instead of) the title: "Needs your OK". Needs a `tone`. */
  pill?: ReactNode;
  icon?: ReactNode;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  testId?: string;
  /**
   * The body scrolls inside itself when the card is given less height than it needs, so the title
   * and the actions stay in view (the call screen's notes, on a short window).
   */
  scrollBody?: boolean;
}) {
  const inside = (
    <>
      <h3 className="chat-card__title">
        {pill && tone ? (
          <StatusPill tone={tone} icon={icon}>
            {pill}
            {title ? <span className="polvo-sr-only">: </span> : null}
          </StatusPill>
        ) : icon ? (
          <span className="chat-card__icon" aria-hidden>
            {icon}
          </span>
        ) : null}
        {title ? <span className="chat-card__name">{title}</span> : null}
      </h3>
      {children ? (
        scrollBody ? (
          <ScrollArea
            className="chat-card__body chat-card__body--scroll"
            tabIndex={0}
            role="region"
            aria-label="Details"
          >
            {children}
          </ScrollArea>
        ) : (
          <div className="chat-card__body">{children}</div>
        )
      ) : null}
      {actions ? <div className="chat-card__actions">{actions}</div> : null}
    </>
  );
  const tint = tone ? ` chat-card--${tone}` : "";
  return consent ? (
    <Card variant="consent" className={`chat-card chat-card--consent${tint}`} data-testid={testId}>
      {inside}
    </Card>
  ) : (
    <div className={`chat-card chat-card--printed${tint}`} data-testid={testId}>
      {inside}
    </div>
  );
}

/** A fact long enough to have lines of its own (a pull request's description). */
const isLongFact = (value: string) => value.includes("\n") || value.length > 240;

/**
 * One fact's value. A long one, like a pull request's whole description, is shown in full as
 * written (its lines kept) and scrolls in place: what is approved is exactly what goes out.
 */
export function FactValue({ label, value }: { label: string; value: string }) {
  if (!isLongFact(value)) return <dd>{value}</dd>;
  return (
    <dd>
      <ScrollArea
        maxHeight={260}
        className="chat-facts__long"
        tabIndex={0}
        role="region"
        aria-label={label}
      >
        {value}
      </ScrollArea>
    </dd>
  );
}

/** The facts of a thing: hairline rows, a small label and what it is. Nothing when there are none. */
export function Facts({ details, id }: { details: readonly ApprovalDetail[]; id?: string }) {
  if (details.length === 0) return null;
  return (
    <dl className="chat-facts" id={id}>
      {details.map((d) => (
        <div key={d.label}>
          <dt>{d.label}</dt>
          <FactValue label={d.label} value={d.value} />
        </div>
      ))}
    </dl>
  );
}
