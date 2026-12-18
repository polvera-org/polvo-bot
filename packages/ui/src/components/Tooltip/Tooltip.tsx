import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefCallback,
} from "react";
import { createPortal } from "react-dom";

import { cx } from "../../internal/cx.js";
import { useAnchoredPosition, type AnchorPlacement } from "../../internal/position.js";

/** Props handed to the trigger render function. Spread them onto your trigger element. */
export interface TooltipTriggerProps {
  ref: RefCallback<HTMLElement>;
  "aria-describedby": string | undefined;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onFocus: () => void;
  onBlur: () => void;
  /** Closes the hint. Call it from the trigger's own `contextmenu` handler: a menu opens there. */
  onContextMenu: () => void;
}

export interface TooltipProps {
  /** Render the trigger from the provided props. It must be focusable to work from the keyboard. */
  trigger: (props: TooltipTriggerProps) => ReactElement;
  /** The words. Short; no controls inside. */
  content: ReactNode;
  placement?: AnchorPlacement;
  className?: string;
}

/**
 * A small hint that shows on hover and on keyboard focus, and goes on blur, pointer leave or
 * Escape. The trigger is described by it (`aria-describedby`), so give the trigger its own name.
 */
export function Tooltip({ trigger, content, placement = "bottom-start", className }: TooltipProps) {
  const id = `${useId()}-tip`;
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const open = hover || focus;
  const triggerRef = useRef<HTMLElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const { style, placement: resolved } = useAnchoredPosition(open, triggerRef, tipRef, {
    placement,
  });

  const setTriggerRef = useCallback<RefCallback<HTMLElement>>((node) => {
    triggerRef.current = node;
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setHover(false);
      setFocus(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const onMouseEnter = useCallback(() => setHover(true), []);
  const onMouseLeave = useCallback(() => setHover(false), []);
  const onFocus = useCallback(() => setFocus(true), []);
  const onBlur = useCallback(() => setFocus(false), []);
  const onContextMenu = useCallback(() => {
    setHover(false);
    setFocus(false);
  }, []);

  const triggerProps: TooltipTriggerProps = {
    ref: setTriggerRef,
    "aria-describedby": open ? id : undefined,
    onMouseEnter,
    onMouseLeave,
    onFocus,
    onBlur,
    onContextMenu,
  };

  return (
    <>
      {/* eslint-disable-next-line react-hooks/refs -- triggerProps.ref is a callback ref, handed on, not read */}
      {trigger(triggerProps)}
      {open && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={tipRef}
              id={id}
              role="tooltip"
              style={style}
              data-placement={resolved}
              className={cx("polvo-tooltip", className)}
            >
              {content}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
