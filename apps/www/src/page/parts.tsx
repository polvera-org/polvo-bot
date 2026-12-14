/*
 * Shared page parts: button links, section headings and legal links.
 */
import { Fragment, type ReactNode } from "react";

import { JOIN, LEGAL } from "../content";
import { waitlistHref } from "../waitlist/capture";

/** A link that looks like the kit's Button: the same classes, on an anchor. */
export function LinkButton({
  href,
  look = "secondary",
  size = "lg",
  children,
}: {
  href: string;
  look?: "primary" | "secondary" | "ghost";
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

/** The way to the waitlist. `section` names where on the landing it sits, for the form to keep. */
export function JoinWaitlist({ section, size = "lg" }: { section: string; size?: "sm" | "lg" }) {
  return (
    <LinkButton href={waitlistHref(section)} look="primary" size={size}>
      {JOIN.label}
    </LinkButton>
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
