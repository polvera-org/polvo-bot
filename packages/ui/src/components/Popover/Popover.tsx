import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ForwardedRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  type RefCallback,
} from "react";
import { createPortal } from "react-dom";

import { cx } from "../../internal/cx.js";
import { useAnchoredPosition, type AnchorPlacement } from "../../internal/position.js";

/** Preferred side; flips to the other side and shifts to stay inside the viewport. */
export type PopoverPlacement = AnchorPlacement;

/** Props handed to the trigger render function. Spread them onto your trigger element. */
export interface PopoverTriggerProps {
  ref: RefCallback<HTMLElement>;
  id: string;
  "aria-haspopup": "dialog" | "menu" | "listbox" | "grid";
  "aria-expanded": boolean;
  "aria-controls": string;
  onClick: (event: ReactMouseEvent<HTMLElement>) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
}

export type PopoverRole = "dialog" | "menu" | "listbox" | "grid" | "region";

export interface PopoverProps {
  /** Render the trigger from the provided props (ref + aria + handlers). */
  trigger: (props: PopoverTriggerProps) => ReactElement;
  /** Panel content. Pass a function to get a `close()` helper. */
  children: ReactNode | ((args: { close: () => void }) => ReactNode);
  /** Controlled open state. Omit for uncontrolled. */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  placement?: PopoverPlacement;
  /** Move focus into the panel when it opens. Default true. */
  initialFocus?: boolean;
  /** Return focus to the trigger when it closes. Default true. */
  returnFocus?: boolean;
  role?: PopoverRole;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  className?: string;
  id?: string;
}

const FOCUSABLE_SELECTOR =
  'a[href],area[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),iframe,object,embed,[tabindex]:not([tabindex="-1"]),[contenteditable]:not([contenteditable="false"])';

function setRef<T>(ref: ForwardedRef<T>, node: T | null): void {
  if (typeof ref === "function") ref(node);
  else if (ref) ref.current = node;
}

function haspopupFor(role: PopoverRole): PopoverTriggerProps["aria-haspopup"] {
  if (role === "menu" || role === "listbox" || role === "grid") return role;
  return "dialog";
}

export const Popover = forwardRef<HTMLDivElement, PopoverProps>(function Popover(
  {
    trigger,
    children,
    open,
    defaultOpen = false,
    onOpenChange,
    placement = "bottom-start",
    initialFocus = true,
    returnFocus = true,
    role = "dialog",
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledBy,
    className,
    id,
  },
  ref,
) {
  const autoId = useId();
  const panelId = id ?? `${autoId}-panel`;

  const isControlled = open !== undefined;
  const [innerOpen, setInnerOpen] = useState(defaultOpen);
  const isOpen = isControlled ? open : innerOpen;

  const triggerRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const { style: position, placement: resolvedPlacement } = useAnchoredPosition(
    isOpen,
    triggerRef,
    panelRef,
    { placement },
  );

  const setOpen = useCallback(
    (next: boolean, focusTrigger: boolean) => {
      if (!isControlled) setInnerOpen(next);
      onOpenChange?.(next);
      if (!next && focusTrigger && returnFocus) triggerRef.current?.focus();
    },
    [isControlled, onOpenChange, returnFocus],
  );

  const close = useCallback(() => setOpen(false, true), [setOpen]);

  const setTriggerRef = useCallback<RefCallback<HTMLElement>>((node) => {
    triggerRef.current = node;
  }, []);

  const setPanelRef = useCallback(
    (node: HTMLDivElement | null) => {
      panelRef.current = node;
      setRef(ref, node);
    },
    [ref],
  );

  // Click outside closes (without stealing focus back).
  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      setOpen(false, false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [isOpen, setOpen]);

  // Escape closes and returns focus to the trigger.
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false, true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen, setOpen]);

  // Move focus into the panel on open (unless the consumer manages focus).
  useEffect(() => {
    if (!isOpen || !initialFocus) return;
    const panel = panelRef.current;
    if (!panel) return;
    const focusable = panel.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    (focusable ?? panel).focus();
  }, [isOpen, initialFocus]);

  const onTriggerClick = useCallback(() => {
    if (isOpen) setOpen(false, false);
    else setOpen(true, false);
  }, [isOpen, setOpen]);

  const onTriggerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!isOpen) setOpen(true, false);
      }
    },
    [isOpen, setOpen],
  );

  const triggerProps: PopoverTriggerProps = {
    ref: setTriggerRef,
    id: `${panelId}-trigger`,
    "aria-haspopup": haspopupFor(role),
    "aria-expanded": isOpen,
    "aria-controls": panelId,
    onClick: onTriggerClick,
    onKeyDown: onTriggerKeyDown,
  };

  return (
    <>
      {trigger(triggerProps)}
      {isOpen && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={setPanelRef}
              id={panelId}
              role={role}
              aria-label={ariaLabel}
              aria-labelledby={ariaLabelledBy}
              tabIndex={-1}
              style={position}
              data-placement={resolvedPlacement}
              className={cx(
                "polvo-popover",
                "polvo-scroll",
                `polvo-popover--${resolvedPlacement}`,
                className,
              )}
            >
              {typeof children === "function" ? children({ close }) : children}
            </div>,
            document.body,
          )
        : null}
    </>
  );
});
