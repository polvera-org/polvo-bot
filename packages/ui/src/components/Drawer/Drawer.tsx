import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { cx } from "../../internal/cx.js";

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  /** Names the drawer (`aria-label`). */
  label: string;
  id?: string;
  children?: ReactNode;
  /** Element focused on open; defaults to the first focusable inside. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Element focused on close; defaults to whatever had focus when it opened. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  /**
   * The edge it slides in from: `"start"` (the default) or `"end"`, the right edge in a
   * left-to-right page. A swipe toward that edge closes it.
   */
  side?: "start" | "end";
}

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"]),[contenteditable]:not([contenteditable="false"])';

function focusable(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.getAttribute("aria-hidden") !== "true",
  );
}

/** A swipe toward the drawer's own edge closes: far enough, or fast enough. */
const SWIPE_DISTANCE = 64;
const SWIPE_SPEED = 0.5; // px per ms
const SWIPE_MIN = 16;

/**
 * A modal panel that slides in from the start edge (or the end edge with `side="end"`): the
 * phone's way to hold navigation. Focus is trapped inside and returns to the opener; Escape (with
 * focus inside), the scrim and a swipe toward its edge close it. The rest of the page is `inert` while it is open.
 */
export const Drawer = forwardRef<HTMLDivElement, DrawerProps>(function Drawer(
  {
    open,
    onClose,
    label,
    id,
    children,
    initialFocusRef,
    returnFocusRef,
    className,
    side = "start",
  },
  ref,
) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const swipe = useRef<{ x: number; y: number; t: number; id: number } | null>(null);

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
      const back = returnFocusRef?.current ?? opener.current;
      if (back?.isConnected) back.focus();
      opener.current = null;
    };
  }, [open, initialFocusRef, returnFocusRef]);

  // The rest of the page is inert while open (a modal dialog's page is not there).
  useEffect(() => {
    if (!open) return;
    const marked: HTMLElement[] = [];
    for (const el of Array.from(document.body.children)) {
      if (!(el instanceof HTMLElement) || el === hostRef.current || el.hasAttribute("inert")) {
        continue;
      }
      el.setAttribute("inert", "");
      marked.push(el);
    }
    return () => {
      for (const el of marked) el.removeAttribute("inert");
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const panel = panelRef.current;
      if (!panel) return;
      const active = document.activeElement;
      const inside = active instanceof Node && panel.contains(active);
      if (event.key === "Escape") {
        // A sheet portaled above the drawer owns Escape while focus is in it.
        if (!inside || event.defaultPrevented) return;
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const nodes = focusable(panel);
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (!first || !last) {
        event.preventDefault();
        panel.focus();
        return;
      }
      if (event.shiftKey ? !inside || active === first : !inside || active === last) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse") return;
    swipe.current = { x: event.clientX, y: event.clientY, t: event.timeStamp, id: event.pointerId };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = swipe.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dy) > Math.abs(dx)) return; // a vertical scroll, not a swipe
    const dt = Math.max(event.timeStamp - start.t, 1);
    // toward the end edge is +x in a left-to-right page and -x in a right-to-left one
    const rtl =
      side === "end" &&
      panelRef.current !== null &&
      getComputedStyle(panelRef.current).direction === "rtl";
    const toward = side === "end" ? (rtl ? -dx : dx) : -dx;
    if (toward > SWIPE_DISTANCE || (toward > SWIPE_MIN && toward / dt > SWIPE_SPEED)) {
      swipe.current = null;
      onClose();
    }
  };
  const endSwipe = () => {
    swipe.current = null;
  };

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div ref={hostRef} className="polvo-drawer">
      <div className="polvo-drawer__scrim" aria-hidden="true" onClick={onClose} />
      <div
        ref={setPanelRef}
        id={id}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={cx(
          "polvo-drawer__panel",
          side === "end" && "polvo-drawer__panel--end",
          className,
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endSwipe}
        onPointerCancel={endSwipe}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
});
