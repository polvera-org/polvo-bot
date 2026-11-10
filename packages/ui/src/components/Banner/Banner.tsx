import { forwardRef, type HTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import {
  CheckCircleIcon,
  InfoIcon,
  WarningCircleIcon,
  WarningIcon,
  XIcon,
} from "../../internal/icons.js";
import { Icon } from "../Icon/index.js";

export type BannerTone = "info" | "success" | "warning" | "danger";

export interface BannerProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  tone?: BannerTone;
  /** Bold first line. */
  title?: ReactNode;
  /** Plain-language detail. */
  children?: ReactNode;
  /** One action, e.g. `<Button size="sm">Try again</Button>`. */
  action?: ReactNode;
  /** Shows a dismiss button. */
  onDismiss?: () => void;
  /** Replace the tone icon. */
  icon?: ReactNode;
}

const ICONS = {
  info: InfoIcon,
  success: CheckCircleIcon,
  warning: WarningIcon,
  danger: WarningCircleIcon,
};

/** Inline message at the top of a list or form, e.g. "Couldn't load your tasks." + Try again. */
export const Banner = forwardRef<HTMLDivElement, BannerProps>(function Banner(
  { tone = "info", title, children, action, onDismiss, icon, className, ...rest },
  ref,
) {
  const glyph = ICONS[tone];
  const urgent = tone === "danger" || tone === "warning";
  return (
    <div
      role={urgent ? "alert" : "status"}
      {...rest}
      ref={ref}
      className={cx("polvo-banner", `polvo-banner--${tone}`, className)}
    >
      <span className="polvo-banner__icon" aria-hidden="true">
        {icon ?? <Icon icon={glyph} />}
      </span>
      <div className="polvo-banner__content">
        {title != null ? <p className="polvo-banner__title">{title}</p> : null}
        {children != null ? <div className="polvo-banner__text">{children}</div> : null}
      </div>
      {action != null ? <div className="polvo-banner__action">{action}</div> : null}
      {onDismiss ? (
        <button
          type="button"
          className="polvo-banner__dismiss"
          aria-label="Dismiss"
          onClick={onDismiss}
        >
          <Icon icon={XIcon} />
        </button>
      ) : null}
    </div>
  );
});
