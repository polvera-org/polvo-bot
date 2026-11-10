import type { HTMLAttributes, ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import { useDomId } from "../internal/ids.js";
import type { SiteHeadingLevel } from "../internal/types.js";

export type SectionTone = "default" | "alt" | "accent";
export type SectionWidth = "default" | "narrow";

export interface SectionProps extends HTMLAttributes<HTMLElement> {
  /** Anchor target for nav links (`#menu`). */
  id?: string;
  heading?: string;
  intro?: string;
  /** Default 2. */
  headingLevel?: SiteHeadingLevel;
  /** `alt` = tinted band, `accent` = primary-colored band. */
  tone?: SectionTone;
  /** `narrow` = reading width. */
  width?: SectionWidth;
  align?: "start" | "center";
  children?: ReactNode;
}

/** A page band: optional heading + intro, then content. Layout primitive used by most blocks. */
export function Section({
  id,
  heading,
  intro,
  headingLevel = 2,
  tone = "default",
  width = "default",
  align = "start",
  className,
  children,
  ...rest
}: SectionProps) {
  const headingId = useDomId("section", id ? `${id}-heading` : undefined);
  const Heading = `h${headingLevel}` as const;
  return (
    <section
      aria-labelledby={heading ? headingId : undefined}
      {...rest}
      id={id}
      className={cx("polvo-site-section", `polvo-site-section--${tone}`, className)}
      data-align={align}
    >
      <div className={cx("polvo-site-container", width === "narrow" && "polvo-site-container--narrow")}>
        {heading || intro ? (
          <header className="polvo-site-section__head">
            {heading ? (
              <Heading id={headingId} className="polvo-site-section__heading">
                {heading}
              </Heading>
            ) : null}
            {intro ? <p className="polvo-site-section__intro">{intro}</p> : null}
          </header>
        ) : null}
        {children}
      </div>
    </section>
  );
}
