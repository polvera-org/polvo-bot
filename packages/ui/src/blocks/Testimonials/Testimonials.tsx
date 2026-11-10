import type { HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";
import { Grid, type GridColumns } from "../Grid/index.js";

export interface Testimonial {
  /** The customer's own words, supplied by the owner. Never invent one. */
  quote: string;
  author: string;
  /** "Regular customer", "Wedding client". */
  role?: string;
}

export interface TestimonialsProps extends Omit<HTMLAttributes<HTMLUListElement>, "children"> {
  items: ReadonlyArray<Testimonial>;
  /** Default: one per item, up to 3. */
  columns?: GridColumns;
}

/** Customer quotes. Only quotes the owner supplied; if there are none, leave the block out. */
export function Testimonials({ items, columns, className, ...rest }: TestimonialsProps) {
  const cols = columns ?? (Math.min(Math.max(items.length, 1), 3) as GridColumns);
  return (
    <Grid {...rest} as="ul" columns={cols} className={cx("polvo-site-quotes", className)}>
      {items.map((item, i) => (
        <li key={`${item.author}-${i}`}>
          <figure className="polvo-site-quote">
            <blockquote className="polvo-site-quote__text">
              <p>{item.quote}</p>
            </blockquote>
            <figcaption className="polvo-site-quote__by">
              <span className="polvo-site-quote__author">{item.author}</span>
              {item.role ? <span className="polvo-site-quote__role">{item.role}</span> : null}
            </figcaption>
          </figure>
        </li>
      ))}
    </Grid>
  );
}
