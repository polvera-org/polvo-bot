import {
  forwardRef,
  useContext,
  useId,
  useState,
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";

import { cx } from "../../internal/cx.js";
import { ListSettledContext } from "./enter.js";

/** At most two signals per row (due chip, status, avatar…). */
export type ListRowSignals = readonly [ReactNode] | readonly [ReactNode, ReactNode];

export interface ListRowProps extends Omit<HTMLAttributes<HTMLLIElement>, "title" | "onClick"> {
  /** Row title (16/560, one line). Also the accessible name of the row action. */
  title: ReactNode;
  /** Optional muted second line. */
  subtitle?: ReactNode;
  /** Before the text: checkbox, avatar, direction icon, stage dot. */
  leading?: ReactNode;
  /** Small facts after the title. Max two. */
  signals?: ListRowSignals;
  /** Far right: amount, chevron, menu. */
  trailing?: ReactNode;
  /** Current record (its panel is open). Sets `aria-current` on the row action. */
  selected?: boolean;
  /** Done items: title muted + strike-through. */
  completed?: boolean;
  /** Makes the whole row a button. Inner controls (checkbox, menu) keep their own clicks. */
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Accessible name override for the row action. Defaults to the title text. */
  actionLabel?: string;
}

/**
 * One record in a list. Render inside `ListGroup`. The row action is a full-size button
 * layered under the content, so interactive leading/trailing controls stay valid and clickable.
 */
export const ListRow = forwardRef<HTMLLIElement, ListRowProps>(function ListRow(
  {
    title,
    subtitle,
    leading,
    signals,
    trailing,
    selected = false,
    completed = false,
    onClick,
    actionLabel,
    className,
    ...rest
  },
  ref,
) {
  const titleId = useId();
  const settled = useContext(ListSettledContext);
  // Decided once, at mount: rows added to a list that is already on screen fade up.
  const [entering] = useState(() => settled?.current === true);
  const interactive = onClick !== undefined;
  return (
    <li
      {...rest}
      ref={ref}
      data-selected={selected || undefined}
      className={cx(
        "polvo-list-row",
        interactive && "polvo-list-row--interactive",
        selected && "polvo-list-row--selected",
        completed && "polvo-list-row--completed",
        entering && "polvo-list-row--enter",
        className,
      )}
    >
      {interactive ? (
        <button
          type="button"
          className="polvo-list-row__action"
          aria-labelledby={actionLabel ? undefined : titleId}
          aria-label={actionLabel}
          aria-current={selected || undefined}
          onClick={onClick}
        />
      ) : null}
      {leading != null ? <span className="polvo-list-row__leading">{leading}</span> : null}
      <span className="polvo-list-row__text">
        <span id={titleId} className="polvo-list-row__title">
          {title}
        </span>
        {subtitle != null ? <span className="polvo-list-row__subtitle">{subtitle}</span> : null}
      </span>
      {signals ? (
        <span className="polvo-list-row__signals">
          {signals.map((signal, i) => (
            <span key={i} className="polvo-list-row__signal">
              {signal}
            </span>
          ))}
        </span>
      ) : null}
      {trailing != null ? <span className="polvo-list-row__trailing">{trailing}</span> : null}
    </li>
  );
});
