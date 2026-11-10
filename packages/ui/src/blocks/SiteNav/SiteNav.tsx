import type { HTMLAttributes, ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import { ActionLinks } from "../internal/ActionLinks.js";
import { useDomId } from "../internal/ids.js";
import { safeHref } from "../internal/links.js";
import type { SiteAction, SiteImageSource } from "../internal/types.js";
import { useSiteLocale } from "../Site/index.js";

export interface SiteNavLink {
  label: string;
  /** Page path (`/menu`) or anchor (`#contact`). */
  href: string;
  /** Marks the page being viewed (`aria-current="page"`). */
  current?: boolean;
}

export interface SiteNavProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  /** Business name. Always rendered as text; it is the link's accessible name. */
  name: string;
  /** Optional logo shown before the name. Decorative: the name already labels the link. */
  logo?: Omit<SiteImageSource, "alt">;
  /**
   * Inline mark (an SVG that draws in `currentColor`) shown before the name, so it follows
   * the theme. Decorative, like `logo`; `logo` wins when both are set.
   */
  mark?: ReactNode;
  homeHref?: string;
  /** At most 6. */
  links: ReadonlyArray<SiteNavLink>;
  cta?: SiteAction;
  /** Trailing controls after the links (a theme toggle). Kit components only. */
  extra?: ReactNode;
  /** Id of the page's `<main>`, target of the skip link. Default `main`. */
  mainId?: string;
}

const MAX_LINKS = 6;

/** The logo renders at 2rem; 4rem covers 2x screens. */
const NAV_LOGO_SIZES = "4rem";

/**
 * Site header: skip link, brand, links, optional CTA. On phones the links collapse behind a
 * menu button that works with CSS only (a visually hidden checkbox), so it needs no script.
 */
export function SiteNav({
  name,
  logo,
  mark,
  homeHref = "/",
  links,
  cta,
  extra,
  mainId = "main",
  className,
  ...rest
}: SiteNavProps) {
  const { strings } = useSiteLocale();
  const toggleId = useDomId("nav-toggle");
  if (links.length > MAX_LINKS) {
    throw new Error(`SiteNav supports at most ${MAX_LINKS} links, got ${links.length}`);
  }
  return (
    <header {...rest} className={cx("polvo-site-nav", className)}>
      <a className="polvo-site-skip" href={`#${mainId}`}>
        {strings.skipToContent}
      </a>
      <div className="polvo-site-container polvo-site-nav__inner">
        <a className="polvo-site-nav__brand" href={safeHref(homeHref) ?? "/"}>
          {logo ? (
            <img
              className="polvo-site-nav__logo"
              src={logo.src}
              srcSet={logo.srcSet}
              // Rendered 2rem tall: never let a page-wide `sizes` pick the largest file.
              sizes={NAV_LOGO_SIZES}
              width={logo.width}
              height={logo.height}
              alt=""
              decoding="async"
            />
          ) : mark ? (
            <span className="polvo-site-nav__mark" aria-hidden="true">
              {mark}
            </span>
          ) : null}
          <span>{name}</span>
        </a>
        <input id={toggleId} type="checkbox" className="polvo-site-nav__toggle" />
        <label htmlFor={toggleId} className="polvo-site-nav__burger">
          <span className="polvo-site-sr-only">{strings.menu}</span>
          <span className="polvo-site-nav__bars" aria-hidden="true" />
        </label>
        <nav className="polvo-site-nav__menu" aria-label={strings.mainNavigation}>
          <ul className="polvo-site-nav__list">
            {links.flatMap((link) => {
              const href = safeHref(link.href);
              if (!href) return [];
              return [
                <li key={`${href}-${link.label}`}>
                  <a
                    className="polvo-site-nav__link"
                    href={href}
                    aria-current={link.current ? "page" : undefined}
                  >
                    {link.label}
                  </a>
                </li>,
              ];
            })}
          </ul>
          {cta ? <ActionLinks actions={[cta]} /> : null}
          {extra ? <div className="polvo-site-nav__extra">{extra}</div> : null}
        </nav>
      </div>
    </header>
  );
}
