import { cx } from "../../internal/cx.js";
import { actionHref, relFor } from "./links.js";
import type { SiteAction } from "./types.js";

export interface ActionLinksProps {
  actions: ReadonlyArray<SiteAction>;
  className?: string;
}

/** Row of button-styled links shared by Hero, CTA and SiteNav. Actions with an unsafe href are dropped. */
export function ActionLinks({ actions, className }: ActionLinksProps) {
  const links = actions.flatMap((action) => {
    const href = actionHref(action);
    return href ? [{ action, href }] : [];
  });
  if (links.length === 0) return null;
  return (
    <div className={cx("polvo-site-actions", className)}>
      {links.map(({ action, href }, i) => (
        <a
          key={`${href}-${i}`}
          className={cx("polvo-site-button", `polvo-site-button--${action.variant ?? "primary"}`)}
          href={href}
          rel={relFor(href)}
        >
          {action.label}
        </a>
      ))}
    </div>
  );
}
