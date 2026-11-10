import { forwardRef, type MouseEvent, type ReactNode, type Ref } from "react";

import { cx } from "../../internal/cx.js";
import { CaretRightIcon } from "../../internal/icons.js";
import { Icon } from "../Icon/index.js";

export type NavRowTone = "default" | "danger";

export interface NavRowProps {
  /** What the row is or where it goes: "Skills". */
  label: ReactNode;
  /** One muted line under the label, in plain words: "What your agents know how to do". */
  description?: ReactNode;
  /** An icon printed on the row (no tile), or an avatar. */
  icon?: ReactNode;
  /** Short current value before the chevron: "3", "On", "claude". */
  value?: ReactNode;
  /** Replaces the chevron: a `Switch`, a `Badge`, a `CountBadge`. */
  trailing?: ReactNode;
  /** Renders a link. Give `onClick` too for client-side routing (call `preventDefault`). */
  href?: string;
  /** Without `href`, renders a button. With neither, the row is plain (it only holds `trailing`). */
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  /** This row's destination is the open screen (`aria-current="page"`). */
  current?: boolean;
  /** `danger` for a row that removes something. */
  tone?: NavRowTone;
  disabled?: boolean;
  className?: string;
  id?: string;
}

/**
 * One row that takes you somewhere or does one thing: icon, label, a line of explanation, the
 * current value, a chevron. The building block of Settings and of every "pick one" list.
 */
export const NavRow = forwardRef<HTMLElement, NavRowProps>(function NavRow(
  {
    label,
    description,
    icon,
    value,
    trailing,
    href,
    onClick,
    current = false,
    tone = "default",
    disabled = false,
    className,
    id,
  },
  ref,
) {
  const navigates = href !== undefined || onClick !== undefined;
  const classes = cx(
    "polvo-nav-row",
    navigates && "polvo-nav-row--interactive",
    tone === "danger" && "polvo-nav-row--danger",
    current && "polvo-nav-row--current",
    className,
  );
  const content = (
    <>
      {icon != null ? (
        <span className="polvo-nav-row__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className="polvo-nav-row__text">
        <span className="polvo-nav-row__label">{label}</span>
        {description != null ? (
          <span className="polvo-nav-row__description">{description}</span>
        ) : null}
      </span>
      {value != null ? <span className="polvo-nav-row__value">{value}</span> : null}
      {trailing != null ? (
        <span className="polvo-nav-row__trailing">{trailing}</span>
      ) : href !== undefined ? (
        <Icon icon={CaretRightIcon} className="polvo-nav-row__chevron" />
      ) : null}
    </>
  );

  if (href !== undefined && !disabled) {
    return (
      <a
        ref={ref as Ref<HTMLAnchorElement>}
        id={id}
        href={href}
        className={classes}
        aria-current={current ? "page" : undefined}
        onClick={onClick}
      >
        {content}
      </a>
    );
  }
  if (navigates) {
    return (
      <button
        ref={ref as Ref<HTMLButtonElement>}
        id={id}
        type="button"
        className={classes}
        disabled={disabled}
        onClick={onClick}
      >
        {content}
      </button>
    );
  }
  return (
    <div ref={ref as Ref<HTMLDivElement>} id={id} className={classes}>
      {content}
    </div>
  );
});
