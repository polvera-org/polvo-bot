import type { HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";
import { emailHref, phoneHref, relFor, safeHref, whatsappHref } from "../internal/links.js";
import { useSiteLocale } from "../Site/index.js";

export interface FooterLink {
  label: string;
  href: string;
}

export interface FooterProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  name: string;
  tagline?: string;
  /** Short contact: each line is a link. */
  contact?: { address?: string; phone?: string; whatsapp?: string; email?: string };
  /** Instagram, Facebook… Each is plain link text. */
  social?: ReadonlyArray<FooterLink>;
  /** Shown as "© <year> <name>". Pass it in: the block never reads the clock (SSR must be deterministic). */
  year?: number;
  /** Small print: CNPJ, legal notice. */
  legal?: string;
}

/** Page footer: name, short contact, social links, copyright and small print. */
export function Footer({
  name,
  tagline,
  contact,
  social,
  year,
  legal,
  className,
  ...rest
}: FooterProps) {
  const { strings } = useSiteLocale();
  const contactLinks = [
    contact?.phone
      ? { key: "phone", label: contact.phone, href: phoneHref(contact.phone), aria: strings.phone }
      : undefined,
    contact?.whatsapp
      ? {
          key: "whatsapp",
          label: contact.whatsapp,
          href: whatsappHref(contact.whatsapp),
          aria: strings.whatsapp,
        }
      : undefined,
    contact?.email
      ? { key: "email", label: contact.email, href: emailHref(contact.email), aria: strings.email }
      : undefined,
  ].filter((l) => l !== undefined);
  const socialLinks = (social ?? []).flatMap((s) => {
    const href = safeHref(s.href);
    return href ? [{ ...s, href }] : [];
  });
  return (
    <footer {...rest} className={cx("polvo-site-footer", className)}>
      <div className="polvo-site-container">
        <div className="polvo-site-footer__cols">
          <div className="polvo-site-footer__brand">
            <p className="polvo-site-footer__name">{name}</p>
            {tagline ? <p className="polvo-site-footer__tagline">{tagline}</p> : null}
          </div>
          {contact?.address || contactLinks.length > 0 ? (
            <ul className="polvo-site-footer__list">
              {contact?.address ? <li>{contact.address}</li> : null}
              {contactLinks.map((l) => (
                <li key={l.key}>
                  <a href={l.href} rel={relFor(l.href)} aria-label={`${l.aria}: ${l.label}`}>
                    {l.label}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
          {socialLinks.length > 0 ? (
            <ul className="polvo-site-footer__list">
              {socialLinks.map((s) => (
                <li key={s.href}>
                  <a href={s.href} rel={relFor(s.href)}>
                    {s.label}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <p className="polvo-site-footer__legal">
          {year !== undefined ? `© ${year} ${name}` : `© ${name}`}
          {legal ? ` · ${legal}` : ""}
        </p>
      </div>
    </footer>
  );
}
