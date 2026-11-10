import type { HTMLAttributes } from "react";

import { formatMoney } from "../../components/Money/index.js";
import { cx } from "../../internal/cx.js";
import type { SiteHeadingLevel } from "../internal/types.js";
import { useSiteLocale } from "../Site/index.js";

/** `fixed` = exact price, `from` = "From R$ 12,50", `on-request` = no number shown. */
export type PriceValue =
  { kind: "fixed" | "from"; amount: string; currency: string } | { kind: "on-request" };

export interface PriceItem {
  name: string;
  description?: string;
  price: PriceValue;
}

export interface PriceGroup {
  /** Group heading ("Breads", "Haircuts"). Omit for a single flat list. */
  title?: string;
  items: ReadonlyArray<PriceItem>;
}

export interface PriceListProps extends HTMLAttributes<HTMLDivElement> {
  groups: ReadonlyArray<PriceGroup>;
  /** Level of the group titles. Default 3 (under a Section's h2). */
  headingLevel?: SiteHeadingLevel;
}

/**
 * Menu / services / packages with prices. `amount` is a decimal string ("12.50", never a float);
 * it is formatted for the site language ("R$ 12,50" in pt-BR).
 */
export function PriceList({ groups, headingLevel = 3, className, ...rest }: PriceListProps) {
  const { locale, strings } = useSiteLocale();
  const Heading = `h${headingLevel}` as const;
  return (
    <div {...rest} className={cx("polvo-site-prices", className)}>
      {groups.map((group, g) => (
        <div key={`${group.title ?? "group"}-${g}`} className="polvo-site-prices__group">
          {group.title ? <Heading className="polvo-site-prices__title">{group.title}</Heading> : null}
          <ul className="polvo-site-prices__list">
            {group.items.map((item, i) => (
              <li key={`${item.name}-${i}`} className="polvo-site-prices__item">
                <div className="polvo-site-prices__info">
                  <span className="polvo-site-prices__name">{item.name}</span>
                  {item.description ? (
                    <span className="polvo-site-prices__desc">{item.description}</span>
                  ) : null}
                </div>
                <span className="polvo-site-prices__price polvo-num">
                  {item.price.kind === "on-request"
                    ? strings.onRequest
                    : `${item.price.kind === "from" ? `${strings.from} ` : ""}${formatMoney(
                        item.price.amount,
                        item.price.currency,
                        { locale },
                      )}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
