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

export type SheetSize = "sm" | "md" | "lg";

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  /** Names the sheet (`aria-labelledby`). Always required, even when hidden. */
  title: ReactNode;
  /** Keep the title for screen readers only (a search sheet whose input says it all). */
  hideTitle?: boolean;
  /** One muted line under the title. */
  description?: ReactNode;
  children?: ReactNode;
  /** Actions pinned under the body, primary last. */
  footer?: ReactNode;
  /** Width on tablet and desktop: 26, 32 or 44rem. On a phone it is always full width. */
  size?: SheetSize;
  /** Body padding. Turn off when the body is a list of rows that should reach the edges. */
  padded?: boolean;
  /** Close when the backdrop is clicked. Default true. */
  closeOnOverlayClick?: boolean;
  /** Element focused on open; defaults to the first focusable inside. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  id?: string;
}

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"]),[contenteditable]:not([contenteditable="false"])';

function focusable(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.getAttribute("aria-hidden") !== "true",
  );
}

/**
 * A short task on top of the screen you are on: pick one, fill three fields, jump somewhere.
 * Slides up from the bottom on a phone, sits centred near the top on wider screens. Modal: focus
 * is trapped inside and returns to the opener; Escape and the backdrop close it.
 */
export const Sheet = forwardRef<HTMLDivElement, SheetProps>(function Sheet(
  {
    open,
    onClose,
    title,
    hideTitle = false,
    description,
    children,
    footer,
    size = "md",
    padded = true,
    closeOnOverlayClick = true,
    initialFocusRef,
    className,
    id,
  },
  ref,
) {
  const autoId = useId();
  const baseId = id ?? autoId;
  const titleId = `${baseId}-title`;
  const descriptionId = description ? `${baseId}-description` : undefined;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  const setPanelRef = useCallback(
    (node: HTMLDivElement | null) => {
      panelRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  // Remember the opener, move focus in; give it back on close.
  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    if (panel) (initialFocusRef?.current ?? focusable(panel)[0] ?? panel).focus();
    return () => {
      if (opener.current?.isConnected) opener.current.focus();
      opener.current = null;
    };
  }, [open, initialFocusRef]);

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
      const nodes = focusable(panel);
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (!first || !last) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const active = document.activeElement;
      const inside = active instanceof Node && panel.contains(active);
      if (event.shiftKey ? !inside || active === first : !inside || active === last) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div className="polvo-sheet">
      <div
        className="polvo-sheet__backdrop"
        aria-hidden="true"
        onClick={closeOnOverlayClick ? onClose : undefined}
      />
      <div
        ref={setPanelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        className={cx(
          "polvo-sheet__panel",
          `polvo-sheet__panel--${size}`,
          !padded && "polvo-sheet__panel--flush",
          className,
        )}
      >
        <span className="polvo-sheet__grabber" aria-hidden="true" />
        <div className={cx("polvo-sheet__header", hideTitle && "polvo-sheet__header--bare")}>
          <div className="polvo-sheet__titles">
            <h2 id={titleId} className={cx("polvo-sheet__title", hideTitle && "polvo-sr-only")}>
              {title}
            </h2>
            {description ? (
              <p id={descriptionId} className="polvo-sheet__description">
                {description}
              </p>
            ) : null}
          </div>
          <button type="button" className="polvo-sheet__close" aria-label="Close" onClick={onClose}>
            <Icon icon={XIcon} />
          </button>
        </div>
        <div className="polvo-sheet__body polvo-scroll">{children}</div>
        {footer ? <div className="polvo-sheet__footer">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
});
