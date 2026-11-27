/*
 * The parts every drawn screen on the page shares: a character's face, the frame of a picture,
 * a screen's header, the message box, a chat thread, and a request for your OK with what it turns
 * into. All built from the same @polvo/ui components the app uses, in the landing's theme scope.
 *
 * The hero's app (demo/), the phone and the still screens (scenes/) are drawn from these.
 * Anything that asks for your OK never carries a character.
 */
import {
  Button,
  IconButton,
  Input,
  PolvoCharacter,
  TypingDots,
  type PolvoExpression,
} from "@polvo/ui";
import type { ReactNode, Ref } from "react";

import { CAST, type CastId } from "../cast";
import { Icon } from "../lib/icons";

/** How a screen's header line reads: plain, at work, or waiting on you. */
export type StatusTone = "plain" | "working" | "needs";
/** Where a request for your OK stands, in any screen that shows one. */
export type ApprovalState = "none" | "waiting" | "pressed" | "yes";

export function Face({
  who,
  size,
  expression = "idle",
}: {
  who: CastId;
  size: number;
  expression?: PolvoExpression;
}) {
  return <PolvoCharacter spec={CAST[who]} size={size} expression={expression} label="" />;
}

export function MockFigure({
  name,
  caption,
  className,
  frame = "mock",
  figureRef,
  children,
}: {
  name: string;
  caption: string;
  className?: string;
  /** The class of the drawn screen: a plain panel, the desktop app or the phone. */
  frame?: string;
  figureRef?: Ref<HTMLElement>;
  children: ReactNode;
}) {
  return (
    <figure
      ref={figureRef}
      className={className ? `mock-fig ${className}` : "mock-fig"}
      data-mock={name}
    >
      <div className={frame} inert>
        {children}
      </div>
      <figcaption className="mock-cap">{caption}</figcaption>
    </figure>
  );
}

export function MockHead({
  who,
  expression,
  title,
  sub,
  tone = "plain",
  busy = false,
  aside,
}: {
  who?: CastId;
  expression?: PolvoExpression;
  title: string;
  sub?: string;
  tone?: StatusTone;
  busy?: boolean;
  /** A control at the end of the header (a view switch). */
  aside?: ReactNode;
}) {
  return (
    <div className="m-head">
      {who ? <Face who={who} size={40} expression={expression ?? "idle"} /> : null}
      <div className="m-id">
        <p className="m-title">{title}</p>
        {sub ? (
          <p className={`m-sub m-sub--${tone}`}>
            {busy ? <TypingDots label="" /> : null}
            {sub}
          </p>
        ) : null}
      </div>
      {aside}
    </div>
  );
}

/** The message box. `value` is what has been typed so far. */
export function Composer({ label, value = "" }: { label: string; value?: string }) {
  return (
    <div className="composer">
      <Input
        className="composer__field"
        aria-label={label}
        placeholder={label}
        value={value}
        readOnly
      />
      <IconButton
        className="composer__send"
        variant="sky"
        aria-label="Send"
        icon={<Icon name="send" size={18} />}
      />
    </div>
  );
}

/**
 * A chat thread of a fixed height. A short conversation starts at the top; once it no longer
 * fits, the newest message stays in view and the oldest leave at the top, as in the app.
 */
export function Thread({ children }: { children: ReactNode }) {
  return (
    <div className="thread">
      <div className="thread__in">{children}</div>
    </div>
  );
}

/**
 * A request for your OK, as it appears in a chat: what will happen, in full, and two answers.
 * No character on it, and the button that lets it happen is ink.
 */
export function AskCard({
  testId,
  status,
  action,
  summary,
  facts = [],
  allow,
  deny,
  pressed = false,
  onAllow,
  onDeny,
}: {
  testId: string;
  status: string;
  action: string;
  summary: string;
  facts?: readonly (readonly [string, string])[];
  allow: string;
  deny: string;
  /** The moment "Allow" is being tapped. */
  pressed?: boolean;
  /** Where the card can be answered (the first fold, once you take over): what each answer does. */
  onAllow?: () => void;
  onDeny?: () => void;
}) {
  return (
    <div className="approve approve--chat enter" data-testid={testId}>
      <p className="status status--needs">
        <Icon name="hand" size={14} />
        {status}
      </p>
      <h4 className="approve__title">{action}</h4>
      <p className="approve__literal">{summary}</p>
      {facts.length > 0 ? (
        <dl className="facts">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div className="approve__actions">
        <Button variant="primary" className={pressed ? "is-pressed" : undefined} onClick={onAllow}>
          {allow}
        </Button>
        <Button onClick={onDeny}>{deny}</Button>
      </div>
    </div>
  );
}

/** What an answered request turns into: a tick for a yes, a plain line for a no. */
export function Outcome({
  title,
  note,
  refused = false,
}: {
  title: string;
  note: string;
  refused?: boolean;
}) {
  return (
    <p className="outcome enter">
      {refused ? null : <Icon name="check" size={15} />}
      <b>{title}</b>
      <span>{note}</span>
    </p>
  );
}
