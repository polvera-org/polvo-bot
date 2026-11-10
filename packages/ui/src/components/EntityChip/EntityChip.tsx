import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import { CaretRightIcon } from "../../internal/icons.js";
import { Icon } from "../Icon/index.js";

export interface EntityChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "title"> {
  /** Record type icon (task, customer, payment…). Decorative. */
  icon?: ReactNode;
  /** What happened, muted: "Created task", "Recorded payment". */
  action?: ReactNode;
  /** The record's name (560). */
  title: ReactNode;
  /** One signal: due date, amount (`Money`) or stage. */
  meta?: ReactNode;
  /** Visible open affordance text. Default "Open". */
  openLabel?: string;
}

/**
 * A record mentioned in chat: icon + what happened + title + one signal. With `onClick`
 * it's a button that opens the record (shows the "Open ›" affordance); without, it's static.
 */
export const EntityChip = forwardRef<HTMLButtonElement, EntityChipProps>(function EntityChip(
  { icon, action, title, meta, openLabel = "Open", onClick, className, type = "button", ...rest },
  ref,
) {
  const body = (
    <>
      {icon != null ? (
        <span className="polvo-entity-chip__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className="polvo-entity-chip__text">
        {action != null ? <span className="polvo-entity-chip__action">{action}</span> : null}
        <span className="polvo-entity-chip__title">{title}</span>
      </span>
      {meta != null ? <span className="polvo-entity-chip__meta">{meta}</span> : null}
    </>
  );
  if (!onClick) {
    return <div className={cx("polvo-entity-chip", className)}>{body}</div>;
  }
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      className={cx("polvo-entity-chip", "polvo-entity-chip--interactive", className)}
      onClick={onClick}
    >
      {body}
      <span className="polvo-entity-chip__open">
        {openLabel}
        <Icon icon={CaretRightIcon} />
      </span>
    </button>
  );
});
