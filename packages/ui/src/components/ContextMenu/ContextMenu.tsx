import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { cx } from "../../internal/cx.js";
import { AVAILABLE_HEIGHT, computePosition } from "../../internal/position.js";
import { MenuClose, MenuKeys } from "../Menu/Menu.js";

export interface ContextMenuPoint {
  /** Viewport coordinates (`clientX`, `clientY` of the event). */
  x: number;
  y: number;
}

export interface ContextMenuProps {
  open: boolean;
  /** Where it opens: the pointer, or for the keyboard the middle of the thing it is for. */
  point: ContextMenuPoint;
  /** Runs on Escape, a press outside, Tab, and after an item is chosen. Set `open` to false. */
  onClose: () => void;
  /** `MenuItem`s and `MenuSeparator`s. */
  children: ReactNode;
  "aria-label": string;
  className?: string;
}

const FOCUS_ON_OPEN = '[role="menuitem"]:not(:disabled)';

/**
 * A `Menu`'s panel opened at a point (right-click, long-press, the menu key) and kept inside the
 * window: it opens below-right of the point, flips above it, and shifts to fit. Controlled: the
 * app owns `open` and `point`. Focus goes to the first item and, on Escape, Tab or a chosen item,
 * back to what had it; a press outside leaves focus where the press put it.
 */
export function ContextMenu({
  open,
  point,
  onClose,
  children,
  "aria-label": ariaLabel,
  className,
}: ContextMenuProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined);
  const [placement, setPlacement] = useState<"top" | "bottom">("bottom");

  // Remember who had focus before the panel takes it (layout effects run before the focus one).
  useLayoutEffect(() => {
    if (open) returnTo.current = document.activeElement as HTMLElement | null;
    else returnTo.current = null;
  }, [open]);

  const close = useCallback((restoreFocus: boolean) => {
    const target = returnTo.current;
    returnTo.current = null;
    onCloseRef.current();
    if (restoreFocus && target?.isConnected) target.focus();
  }, []);

  const place = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const rendered = panel.getBoundingClientRect();
    const gapToken = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue("--polvo-space-1"),
    );
    const result = computePosition({
      anchor: {
        top: point.y,
        bottom: point.y,
        left: point.x,
        right: point.x,
        width: 0,
        height: 0,
      },
      floating: { width: rendered.width, height: rendered.height },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      placement: "bottom-start",
      gap: Number.isFinite(gapToken) ? gapToken : 4,
    });
    setPlacement(result.placement.startsWith("top") ? "top" : "bottom");
    setStyle({
      position: "fixed",
      top: result.top,
      left: result.left,
      [AVAILABLE_HEIGHT]: `${result.maxHeight}px`,
    } as CSSProperties);
  }, [point.x, point.y]);

  // Measure and place before paint (a reopen replaces the last place before it shows), again when
  // the point moves or the window changes size.
  useLayoutEffect(() => {
    if (!open) return;
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, place]);

  // Focus the first item once, when it opens.
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    (panel?.querySelector<HTMLElement>(FOCUS_ON_OPEN) ?? panel)?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (panelRef.current?.contains(event.target as Node)) return;
      close(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      close(true);
    };
    // The owner scrolling the page under a menu that points at it (wheel or touch, outside the
    // menu) leaves it pointing at nothing. A scroll the page does itself (a streaming chat
    // following its tail) is not the owner's and keeps it open.
    const onScroll = (event: Event) => {
      if (panelRef.current?.contains(event.target as Node)) return;
      close(false);
    };
    const onBlur = () => close(false);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("wheel", onScroll, { capture: true, passive: true });
    window.addEventListener("touchmove", onScroll, { capture: true, passive: true });
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("wheel", onScroll, true);
      window.removeEventListener("touchmove", onScroll, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [open, close]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={panelRef}
      role="menu"
      aria-label={ariaLabel}
      tabIndex={-1}
      style={style ?? { position: "fixed", top: point.y, left: point.x, opacity: 0 }}
      data-placement={placement}
      className={cx(
        "polvo-popover",
        "polvo-scroll",
        `polvo-popover--${placement}`,
        "polvo-menu",
        "polvo-context-menu",
        className,
      )}
      onContextMenu={(event) => event.preventDefault()}
    >
      <MenuClose.Provider value={() => close(true)}>
        <MenuKeys close={() => close(true)}>{children}</MenuKeys>
      </MenuClose.Provider>
    </div>,
    document.body,
  );
}
