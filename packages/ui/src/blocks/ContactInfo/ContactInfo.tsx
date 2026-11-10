import type { HTMLAttributes, ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import {
  emailHref,
  instagramHref,
  instagramLabel,
  mapsSearchHref,
  phoneHref,
  relFor,
  safeHref,
  whatsappHref,
} from "../internal/links.js";
import type { SiteHeadingLevel } from "../internal/types.js";
import { useSiteLocale, type Weekday } from "../Site/index.js";
import { WEEKDAYS } from "../Site/strings.js";

export interface OpeningRange {
  /** 24h `HH:MM`, shown as given. */
  open: string;
  close: string;
}

/** Per weekday: one or more ranges (lunch break = two), or `"closed"`. Omitted days are not listed. */
export type OpeningHours = Partial<Record<Weekday, ReadonlyArray<OpeningRange> | "closed">>;

export interface ContactInfoProps extends HTMLAttributes<HTMLDivElement> {
  /** One string, or one string per line. */
  address?: string | ReadonlyArray<string>;
  hours?: OpeningHours;
  /** Shown as given; the link is built from its digits and `+`. */
  phone?: string;
  /** Number with country code, shown as given; link is `https://wa.me/<digits>`. */
  whatsapp?: string;
  /** Message prefilled in the WhatsApp chat. */
  whatsappMessage?: string;
  email?: string;
  /** `@handle`, `handle` or full URL. */
  instagram?: string;
  /** Link for "Open in Maps". Default: a maps search link built from `address`. Link only, no embed. */
  mapsUrl?: string;
  /** Level of the two card titles. Default 3 (under a Section's h2). */
  headingLevel?: SiteHeadingLevel;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="polvo-site-contact__row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Where, when and how to reach the business. Links only: nothing is embedded or fetched. */
export function ContactInfo({
  address,
  hours,
  phone,
  whatsapp,
  whatsappMessage,
  email,
  instagram,
  mapsUrl,
  headingLevel = 3,
  className,
  ...rest
}: ContactInfoProps) {
  const { strings } = useSiteLocale();
  const Heading = `h${headingLevel}` as const;
  const lines = address === undefined ? [] : typeof address === "string" ? [address] : address;
  const mapsHref = mapsUrl
    ? safeHref(mapsUrl)
    : lines.length
      ? mapsSearchHref(lines.join(", "))
      : undefined;
  const instagramLink = instagram ? instagramHref(instagram) : undefined;
  const days = hours ? WEEKDAYS.filter((d) => hours[d] !== undefined) : [];
  const hasContact = lines.length > 0 || phone || whatsapp || email || instagram;
  return (
    <div {...rest} className={cx("polvo-site-contact", className)}>
      {hasContact ? (
        <address className="polvo-site-contact__card">
          <Heading className="polvo-site-contact__title">{strings.contact}</Heading>
          <dl className="polvo-site-contact__list">
            {lines.length > 0 ? (
              <Row label={strings.address}>
                {lines.map((line, i) => (
                  <span key={`${line}-${i}`} className="polvo-site-contact__line">
                    {line}
                  </span>
                ))}
                {mapsHref ? (
                  <a className="polvo-site-contact__line" href={mapsHref} rel={relFor(mapsHref)}>
                    {strings.openInMaps}
                  </a>
                ) : null}
              </Row>
            ) : null}
            {phone ? (
              <Row label={strings.phone}>
                <a href={phoneHref(phone)}>{phone}</a>
              </Row>
            ) : null}
            {whatsapp ? (
              <Row label={strings.whatsapp}>
                <a href={whatsappHref(whatsapp, whatsappMessage)} rel="noopener noreferrer">
                  {whatsapp}
                </a>
              </Row>
            ) : null}
            {email ? (
              <Row label={strings.email}>
                <a href={emailHref(email)}>{email}</a>
              </Row>
            ) : null}
            {instagram && instagramLink ? (
              <Row label={strings.instagram}>
                <a href={instagramLink} rel="noopener noreferrer">
                  {instagramLabel(instagram)}
                </a>
              </Row>
            ) : null}
          </dl>
        </address>
      ) : null}
      {days.length > 0 && hours ? (
        <div className="polvo-site-contact__card polvo-site-contact__card--hours">
          <Heading className="polvo-site-contact__title">{strings.openingHours}</Heading>
          <dl className="polvo-site-contact__list polvo-num">
            {days.map((day) => {
              const value = hours[day];
              return (
                <Row key={day} label={strings.weekdays[day]}>
                  {value === "closed" || value === undefined || value.length === 0
                    ? strings.closed
                    : value.map((r) => `${r.open}–${r.close}`).join(", ")}
                </Row>
              );
            })}
          </dl>
        </div>
      ) : null}
    </div>
  );
}
