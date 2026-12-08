/*
 * The parts the page's own sections share: a link that looks like a button, the way into the
 * app, content that eases in, a line Polvo says, a section's heading, and the links to the legal
 * pages.
 */
import type { PolvoExpression } from "@polvo/ui";
import { Fragment, type ReactNode } from "react";

import { CAST_SEEDS } from "../cast";
import { Character } from "../Character";
import { APP_URL, JOIN, LEGAL, OPEN_APP } from "../content";
import { useSeen } from "../lib/hooks";
import { waitlistHref } from "../waitlist/capture";

/** A link that looks like the kit's Button: the same classes, on an anchor. */
export function LinkButton({
  href,
  look = "secondary",
  size = "lg",
  children,
}: {
  href: string;
  look?: "sky" | "secondary" | "ghost";
  size?: "sm" | "md" | "lg";
  children: ReactNode;
}) {
  /* a page of this site ("/waitlist") is not outbound */
  const outbound = !href.startsWith("#") && !href.startsWith("/");
  return (
    <a
      className={`polvo-button polvo-button--${look} polvo-button--${size}`}
      href={href}
      {...(outbound ? { rel: "noopener noreferrer" } : {})}
    >
      {children}
    </a>
  );
}

export function OpenApp({ size = "lg" }: { size?: "sm" | "lg" }) {
  return (
    <LinkButton href={APP_URL} look="sky" size={size}>
      {OPEN_APP.label}
    </LinkButton>
  );
}

/** The way to the waitlist. `section` names where on the landing it sits, for the form to keep. */
export function JoinWaitlist({ section, size = "lg" }: { section: string; size?: "sm" | "lg" }) {
  return (
    <LinkButton href={waitlistHref(section)} look="sky" size={size}>
      {JOIN.label}
    </LinkButton>
  );
}

/** Content that eases in the first time it comes on screen. Still, and shown, with motion off. */
export function Reveal({ className, children }: { className?: string; children: ReactNode }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  return (
    <div ref={ref} className={["reveal", seen && "is-seen", className].filter(Boolean).join(" ")}>
      {children}
    </div>
  );
}

/**
 * A line Polvo says: each word lights as it is spoken. `lit` is how many words are lit. `mark`
 * is one word to underline.
 */
export function SpokenLine({ text, lit, mark }: { text: string; lit: number; mark?: string }) {
  return (
    <>
      {text.split(" ").map((word, i) => (
        <Fragment key={`${i}-${word}`}>
          <span
            className={["w", i < lit && "is-on", word === mark && "u"].filter(Boolean).join(" ")}
          >
            {word}
          </span>{" "}
        </Fragment>
      ))}
    </>
  );
}

/** Polvo in one state, with the line it says. The state is in the drawing and in its name. */
export function Says({
  state,
  label,
  says,
}: {
  state: PolvoExpression;
  label: string;
  says: string;
}) {
  return (
    <div className="says" data-state={state}>
      <Character
        seed={CAST_SEEDS.polvo}
        size={88}
        expression={state}
        label={`Polvo, ${label.toLowerCase()}`}
      />
      <p className="says__line">“{says}”</p>
    </div>
  );
}

export function Head({
  id,
  eyebrow,
  heading,
  lede,
  body = [],
  center = false,
}: {
  id: string;
  eyebrow: string;
  heading: string;
  lede?: string;
  body?: readonly string[];
  center?: boolean;
}) {
  return (
    <header className={center ? "block-head block-head--center" : "block-head"}>
      <p className="eyebrow">{eyebrow}</p>
      <h2 id={id}>{heading}</h2>
      {lede ? <p className="lede">{lede}</p> : null}
      {body.map((text) => (
        <p key={text} className="lede">
          {text}
        </p>
      ))}
    </header>
  );
}

/** The Terms and the Privacy Policy, linked by path: every footer carries them. */
export function LegalLinks() {
  return (
    <nav className="foot__legal" aria-label={LEGAL.links}>
      {Object.entries(LEGAL.pages).map(([href, label], i) => (
        <Fragment key={href}>
          {i > 0 ? " · " : null}
          <a href={href}>{label}</a>
        </Fragment>
      ))}
    </nav>
  );
}
