import type { HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";
import { ActionLinks } from "../internal/ActionLinks.js";
import { Section } from "../Section/index.js";
import type { SiteAction, SiteHeadingLevel } from "../internal/types.js";

export interface CTAProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  heading: string;
  /** Default 2. */
  headingLevel?: SiteHeadingLevel;
  text?: string;
  /** One to three buttons: WhatsApp, phone, email or a link. */
  actions: ReadonlyArray<SiteAction>;
}

/** Full-width call-to-action band: a heading, a line of text and buttons. */
export function CTA({ heading, headingLevel, text, actions, className, ...rest }: CTAProps) {
  return (
    <Section
      {...rest}
      tone="accent"
      align="center"
      width="narrow"
      heading={heading}
      headingLevel={headingLevel}
      intro={text}
      className={cx("polvo-site-cta", className)}
    >
      <ActionLinks actions={actions} className="polvo-site-cta__actions" />
    </Section>
  );
}
