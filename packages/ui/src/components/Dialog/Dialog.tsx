import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { cx } from "../../internal/cx.js";
import { XIcon } from "../../internal/icons.js";
import { Icon } from "../Icon/index.js";

export type DialogSize = "sm" | "md" | "lg";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** Dialog title; used as the accessible name via aria-labelledby. */
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Actions rendered in the dialog footer. */
  footer?: ReactNode;
  size?: DialogSize;
  /** Close when the overlay is clicked. Default true. */
  closeOnOverlayClick?: boolean;
  /** Element focused when the dialog opens; defaults to the first focusable inside. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /**
   * `danger` draws a flame edge (`--polvo-control-border`): the dialog confirms something that
   * cannot be undone. Use it on every hard delete, and only there.
   */
  tone?: DialogTone;
  /**
   * Ids of elements in the body that also describe the dialog (a warning printed there), added
   * to `aria-describedby` after `description`, so a screen reader announces them on open.
   */
  describedBy?: string;
  className?: string;
  id?: string;
}

export type DialogTone = "default" | "danger";

const FOCUSABLE_SELECTOR =
  'a[href],area[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),iframe,object,embed,[tabindex]:not([tabindex="-1"]),[contenteditable]:not([contenteditable="false"])';

function focusableWithin(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute("disabled") && el.getAttribute("aria-hidden") !== "true",
  );
}

export const Dialog = forwardRef<HTMLDivElement, DialogProps>(function Dialog(
  {
    open,
    onClose,
    title,
    description,
    children,
    footer,
    size = "md",
    closeOnOverlayClick = true,
    initialFocusRef,
    tone = "default",
    describedBy,
    className,
    id,
  },
  ref,
) {
  const autoId = useId();
  const baseId = id ?? autoId;
  const titleId = `${baseId}-title`;
  const descriptionId = description ? `${baseId}-description` : undefined;
  const describedByIds = [descriptionId, describedBy].filter(Boolean).join(" ") || undefined;

  const panelRef = useRef<HTMLDivElement | null>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  const setPanelRef = useCallback(
    (node: HTMLDivElement | null) => {
      panelRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  // Remember what had focus, then move focus into the dialog.
  useEffect(() => {
    if (!open) return;
    previousFocus.current = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    if (!panel) return;
    const target = initialFocusRef?.current ?? focusableWithin(panel)[0] ?? panel;
    target.focus();
  }, [open, initialFocusRef]);

  // Return focus to the opener once closed.
  useEffect(() => {
    if (open) return;
    previousFocus.current?.focus();
    previousFocus.current = null;
  }, [open]);

  // Escape closes; Tab is trapped inside the panel.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const nodes = focusableWithin(panel);
      if (nodes.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = nodes[0]!;
      const last = nodes[nodes.length - 1]!;
      const active = document.activeElement;
      const inside = active instanceof Node && panel.contains(active);
      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div className="polvo-dialog">
      <div
        className="polvo-dialog__overlay"
        aria-hidden="true"
        onClick={closeOnOverlayClick ? onClose : undefined}
      />
      <div
        ref={setPanelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedByIds}
        tabIndex={-1}
        className={cx(
          "polvo-dialog__panel",
          `polvo-dialog__panel--${size}`,
          tone === "danger" && "polvo-dialog__panel--danger",
          className,
        )}
      >
        <div className="polvo-dialog__header">
          <h2 id={titleId} className="polvo-dialog__title">
            {title}
          </h2>
          <button type="button" className="polvo-dialog__close" aria-label="Close" onClick={onClose}>
            <Icon icon={XIcon} />
          </button>
        </div>
        {description ? (
          <p id={descriptionId} className="polvo-dialog__description">
            {description}
          </p>
        ) : null}
        <div className="polvo-dialog__body polvo-scroll">{children}</div>
        {footer ? <div className="polvo-dialog__footer">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
});
