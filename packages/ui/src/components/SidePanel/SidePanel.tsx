import {
  forwardRef,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { cx } from "../../internal/cx.js";
import { CaretLeftIcon, XIcon } from "../../internal/icons.js";
import { Icon } from "../Icon/index.js";

export interface SidePanelProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  /** Render the panel. `false` renders nothing (and returns focus to where it came from). */
  open: boolean;
  /** Close button, mobile back button and Escape. */
  onClose: () => void;
  /** Header title (18/600). May hold an inline-editable field. */
  title: ReactNode;
  /** Muted line under the header, e.g. "Added by Polvo · Oct 25". */
  subtitle?: ReactNode;
  /** Before the title. */
  icon?: ReactNode;
  /** Header actions before the close button, e.g. a "⋯" `Menu`, a "Saved" note. */
  actions?: ReactNode;
  /** Sticky footer, e.g. the comment composer. */
  footer?: ReactNode;
  /** Mobile back button text, the list it returns to ("Tasks"). Default "Back". */
  backLabel?: string;
  /** Accessible name of the close button. Default "Close". */
  closeLabel?: string;
  children?: ReactNode;
}

/**
 * Record details next to a list. Responsive by CSS alone: pushes the list on wide screens
 * (inside `SidePanelLayout`), overlays from the right on medium ones, and is a full-screen
 * sheet with a back button on mobile. Focus moves in on open and returns on close.
 */
export const SidePanel = forwardRef<HTMLElement, SidePanelProps>(function SidePanel(
  {
    open,
    onClose,
    title,
    subtitle,
    icon,
    actions,
    footer,
    backLabel = "Back",
    closeLabel = "Close",
    className,
    children,
    onKeyDown,
    ...rest
  },
  ref,
) {
  const titleId = useId();
  const panelRef = useRef<HTMLElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const setRef = useCallback(
    (node: HTMLElement | null) => {
      panelRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  // Focus the heading on open; on close, give focus back to the opener (usually the row)
  // unless the user has already moved it somewhere else.
  useLayoutEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    headingRef.current?.focus({ preventScroll: true });
    const panel = panelRef.current;
    return () => {
      const active = document.activeElement;
      const focusLost = !active || active === document.body || panel?.contains(active);
      if (focusLost && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;

  const onPanelKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    onKeyDown?.(event);
    // Only Escapes that happen in the panel's own DOM. Portaled popovers (date picker,
    // menus) bubble here through React but handle their own Escape.
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    event.preventDefault();
    onClose();
  };

  return (
    <aside
      {...rest}
      ref={setRef}
      aria-labelledby={rest["aria-label"] ? undefined : titleId}
      className={cx("polvo-side-panel", className)}
      onKeyDown={onPanelKeyDown}
    >
      <div className="polvo-side-panel__header">
        <button type="button" className="polvo-side-panel__back" onClick={onClose}>
          <Icon icon={CaretLeftIcon} />
          {backLabel}
        </button>
        {icon != null ? (
          <span className="polvo-side-panel__icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <h2 ref={headingRef} id={titleId} tabIndex={-1} className="polvo-side-panel__title">
          {title}
        </h2>
        {actions != null ? <div className="polvo-side-panel__actions">{actions}</div> : null}
        <button
          type="button"
          className="polvo-side-panel__close"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onClose}
        >
          <Icon icon={XIcon} />
        </button>
      </div>
      {subtitle != null ? <p className="polvo-side-panel__subtitle">{subtitle}</p> : null}
      <div className="polvo-side-panel__body polvo-scroll">{children}</div>
      {footer != null ? <div className="polvo-side-panel__footer">{footer}</div> : null}
    </aside>
  );
});

export interface SidePanelLayoutProps extends HTMLAttributes<HTMLDivElement> {
  /** The `SidePanel` (or `null` when nothing is open). */
  panel?: ReactNode;
  /** The list column. */
  children?: ReactNode;
}

/** List + panel container: side by side (push) at ≥ 1200px; the panel overlays below that. */
export const SidePanelLayout = forwardRef<HTMLDivElement, SidePanelLayoutProps>(
  function SidePanelLayout({ panel, className, children, ...rest }, ref) {
    const hasPanel = panel != null && panel !== false;
    return (
      <div
        {...rest}
        ref={ref}
        data-panel-open={hasPanel || undefined}
        className={cx("polvo-panel-layout", className)}
      >
        <div className="polvo-panel-layout__main">{children}</div>
        {panel}
      </div>
    );
  },
);
