import { forwardRef, type HTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";

export interface EmptyStateProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  /** 40px muted icon (Phosphor, `weight="regular"`). Decorative. */
  icon?: ReactNode;
  /** Short and human: "Nothing to do. Nice." */
  title: ReactNode;
  /** One sentence on what to do next. */
  description?: ReactNode;
  /** Primary way out, e.g. `<Button variant="primary">Add a task</Button>`. */
  action?: ReactNode;
  /** Quiet second way out, e.g. an "Ask Polvo" button. */
  secondaryAction?: ReactNode;
  /** Optional slot under the actions, e.g. `SuggestionChip`s with example prompts. */
  suggestion?: ReactNode;
}

/** What a list shows when it has nothing in it (or nothing matches the filters). */
export const EmptyState = forwardRef<HTMLDivElement, EmptyStateProps>(function EmptyState(
  { icon, title, description, action, secondaryAction, suggestion, className, ...rest },
  ref,
) {
  const hasActions = action != null || secondaryAction != null;
  return (
    <div {...rest} ref={ref} className={cx("polvo-empty", className)}>
      {icon != null ? (
        <span className="polvo-empty__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <p className="polvo-empty__title">{title}</p>
      {description != null ? <p className="polvo-empty__description">{description}</p> : null}
      {hasActions ? (
        <div className="polvo-empty__actions">
          {action}
          {secondaryAction}
        </div>
      ) : null}
      {suggestion != null ? <div className="polvo-empty__suggestion">{suggestion}</div> : null}
    </div>
  );
});
