import type { HTMLAttributes, ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import { ActionLinks } from "../internal/ActionLinks.js";
import { useDomId } from "../internal/ids.js";
import { ResponsiveImg } from "../internal/ResponsiveImg.js";
import type { SiteAction, SiteHeadingLevel, SiteImageSource } from "../internal/types.js";

export interface HeroProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  heading: string;
  /** Default 1: a page has one Hero. */
  headingLevel?: SiteHeadingLevel;
  /** Small line above the heading ("Fresh bread since the morning"). Only text the owner gave. */
  eyebrow?: string;
  subheading?: string;
  /** Shown beside the text on wide screens, below it on phones. Loaded eagerly (it is the LCP). */
  image?: SiteImageSource;
  /**
   * Art that is not a processed image: an inline SVG drawing, a canvas character, a coded
   * mock. Takes the picture's place beside the text; `image` wins when both are set. It sits
   * straight on the page: the block adds no frame, fill or shadow around it.
   */
  media?: ReactNode;
  /** One or two buttons. */
  actions?: readonly [SiteAction] | readonly [SiteAction, SiteAction];
}

/** Page opener: headline, subline, optional picture and one or two calls to action. */
export function Hero({
  heading,
  headingLevel = 1,
  eyebrow,
  subheading,
  image,
  media,
  actions,
  className,
  id,
  ...rest
}: HeroProps) {
  const headingId = useDomId("hero", id ? `${id}-heading` : undefined);
  const Heading = `h${headingLevel}` as const;
  return (
    <section
      aria-labelledby={headingId}
      {...rest}
      id={id}
      className={cx("polvo-site-hero", className)}
      data-has-image={image || media ? "true" : undefined}
    >
      <div className="polvo-site-container polvo-site-hero__inner">
        <div className="polvo-site-hero__copy">
          {eyebrow ? <p className="polvo-site-hero__eyebrow">{eyebrow}</p> : null}
          <Heading id={headingId} className="polvo-site-hero__heading">
            {heading}
          </Heading>
          {subheading ? <p className="polvo-site-hero__sub">{subheading}</p> : null}
          {actions ? <ActionLinks actions={actions} /> : null}
        </div>
        {image ? (
          <div className="polvo-site-hero__media">
            <ResponsiveImg image={image} priority />
          </div>
        ) : media ? (
          <div className="polvo-site-hero__media">{media}</div>
        ) : null}
      </div>
    </section>
  );
}
