import type { HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";
import { Grid, type GridColumns } from "../Grid/index.js";
import { relFor, safeHref } from "../internal/links.js";
import { ResponsiveImg } from "../internal/ResponsiveImg.js";
import type { SiteHeadingLevel, SiteImageSource } from "../internal/types.js";

export interface CardGridItem {
  title: string;
  text?: string;
  image?: SiteImageSource;
  /** Makes the whole card a link (the title is the link text). */
  href?: string;
}

export interface CardGridProps extends Omit<HTMLAttributes<HTMLUListElement>, "children"> {
  items: ReadonlyArray<CardGridItem>;
  columns?: GridColumns;
  /** Level of each card title. Default 3 (under a Section's h2). */
  headingLevel?: SiteHeadingLevel;
}

/** Cards in a grid: specials, team, services. Each card has an optional image, a title, text and link. */
export function CardGrid({
  items,
  columns = 3,
  headingLevel = 3,
  className,
  ...rest
}: CardGridProps) {
  const Heading = `h${headingLevel}` as const;
  return (
    <Grid {...rest} as="ul" columns={columns} className={cx("polvo-site-cards", className)}>
      {items.map((item, i) => {
        const href = item.href ? safeHref(item.href) : undefined;
        return (
          <li
            key={`${item.title}-${i}`}
            className="polvo-site-card"
            data-linked={href ? "true" : undefined}
          >
            {item.image ? (
              <div className="polvo-site-card__media">
                <ResponsiveImg image={item.image} />
              </div>
            ) : null}
            <div className="polvo-site-card__body">
              <Heading className="polvo-site-card__title">
                {href ? (
                  <a className="polvo-site-card__link" href={href} rel={relFor(href)}>
                    {item.title}
                  </a>
                ) : (
                  item.title
                )}
              </Heading>
              {item.text ? <p className="polvo-site-card__text">{item.text}</p> : null}
            </div>
          </li>
        );
      })}
    </Grid>
  );
}
