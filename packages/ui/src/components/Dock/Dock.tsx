import { forwardRef, type HTMLAttributes, type MouseEvent, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import { CountBadge } from "../CountBadge/index.js";

export interface DockProps extends HTMLAttributes<HTMLElement> {
  /** Names the navigation for screen readers. Default "Main". */
  "aria-label"?: string;
  /** `DockItem`s: two to five. */
  children?: ReactNode;
}

/**
 * The app's few top-level places as a row of icon-over-label links: the bottom bar on a phone,
 * the foot of the chat list on wider screens. Not for more than five places.
 */
export const Dock = forwardRef<HTMLElement, DockProps>(function Dock(
  { className, children, ...rest },
  ref,
) {
  return (
    <nav
      {...rest}
      ref={ref}
      aria-label={rest["aria-label"] ?? "Main"}
      className={cx("polvo-dock", className)}
    >
      <ul className="polvo-dock__items" role="list">
        {children}
      </ul>
    </nav>
  );
});

export interface DockItemProps {
  /** One word: "Chats". Always visible; an icon alone is a guess. */
  label: string;
  /** A Phosphor icon through `Icon`. */
  icon: ReactNode;
  href: string;
  /** For client-side routing (call `preventDefault`). */
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  /** This is the place you are in (`aria-current="page"`). */
  current?: boolean;
  /** Things waiting in this place. 0 hides the badge. */
  badge?: number;
  /** What the badge counts, for screen readers: "unread". */
  badgeLabel?: string;
  className?: string;
  /**
   * Draw the link without its own `<li>`, for a parent that wraps each item itself (a
   * `Reorderable` with `itemAs="li"` and `itemClassName="polvo-dock__cell"`).
   */
  bare?: boolean;
}

export const DockItem = forwardRef<HTMLAnchorElement, DockItemProps>(function DockItem(
  { label, icon, href, onClick, current = false, badge = 0, badgeLabel, className, bare = false },
  ref,
) {
  const link = (
      <a
        ref={ref}
        href={href}
        onClick={onClick}
        aria-current={current ? "page" : undefined}
        aria-label={badge > 0 && badgeLabel ? `${label}, ${badge} ${badgeLabel}` : undefined}
        className={cx("polvo-dock__item", current && "polvo-dock__item--current", className)}
      >
        <span className="polvo-dock__icon" aria-hidden="true">
          {icon}
          <CountBadge count={badge} className="polvo-dock__badge" />
        </span>
        <span className="polvo-dock__label">{label}</span>
      </a>
  );
  return bare ? link : <li className="polvo-dock__cell">{link}</li>;
});
