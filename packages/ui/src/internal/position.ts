import { useCallback, useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";

export type AnchorPlacement = "bottom-start" | "bottom-end" | "top-start" | "top-end";

export interface Rect {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ComputePositionInput {
  anchor: Rect;
  floating: { width: number; height: number };
  viewport: { width: number; height: number };
  placement: AnchorPlacement;
  /** Distance between anchor and floating element, and minimum distance to the viewport edge. */
  gap: number;
}

export interface ComputedPosition {
  top: number;
  left: number;
  /** Placement after flipping (may differ from the requested one). */
  placement: AnchorPlacement;
  /** Room available on the chosen side; cap the floating element's height to it. */
  maxHeight: number;
}

/**
 * Place a floating element next to its anchor and keep it inside the viewport:
 * flip to the opposite side when the preferred side is too short and the other has more room,
 * then shift along both axes so no edge leaves the viewport.
 */
export function computePosition({
  anchor,
  floating,
  viewport,
  placement,
  gap,
}: ComputePositionInput): ComputedPosition {
  const spaceBelow = viewport.height - anchor.bottom - gap * 2;
  const spaceAbove = anchor.top - gap * 2;
  const wantsBottom = placement.startsWith("bottom");
  const fitsPreferred = (wantsBottom ? spaceBelow : spaceAbove) >= floating.height;
  const otherIsRoomier = wantsBottom ? spaceAbove > spaceBelow : spaceBelow > spaceAbove;
  const flip = !fitsPreferred && otherIsRoomier;
  const bottom = flip ? !wantsBottom : wantsBottom;

  const align = placement.endsWith("start") ? "start" : "end";
  const resolved: AnchorPlacement = `${bottom ? "bottom" : "top"}-${align}`;
  const maxHeight = Math.max(0, bottom ? spaceBelow : spaceAbove);
  const height = Math.min(floating.height, maxHeight);

  const rawTop = bottom ? anchor.bottom + gap : anchor.top - gap - height;
  const rawLeft = align === "start" ? anchor.left : anchor.right - floating.width;

  const maxLeft = Math.max(gap, viewport.width - floating.width - gap);
  const maxTop = Math.max(gap, viewport.height - height - gap);

  return {
    top: Math.min(Math.max(rawTop, gap), maxTop),
    left: Math.min(Math.max(rawLeft, gap), maxLeft),
    placement: resolved,
    maxHeight,
  };
}

/** Read a spacing token so positioning stays in the token system. */
function spaceToken(name: string, fallback: number): number {
  if (typeof window === "undefined") return fallback;
  const value = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue(name),
  );
  return Number.isFinite(value) ? value : fallback;
}

/**
 * Custom property set on the floating element with the room left on its side of the anchor.
 * CSS caps the height with it, e.g. `max-height: min(320px, var(--polvo-available-height, 50vh))`.
 */
export const AVAILABLE_HEIGHT = "--polvo-available-height";

type FloatingStyle = CSSProperties & { [AVAILABLE_HEIGHT]?: string };

export interface AnchoredPositionOptions {
  placement: AnchorPlacement;
  /** Make the floating element at least as wide as the anchor (selects, comboboxes). */
  matchWidth?: boolean;
}

export interface AnchoredPosition {
  style: FloatingStyle | undefined;
  placement: AnchorPlacement;
}

/**
 * Keep a portaled, `position: fixed` element anchored while `open`.
 * Re-measures on resize, on any scroll (capture), and when the floating element changes size.
 */
export function useAnchoredPosition(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  floatingRef: RefObject<HTMLElement | null>,
  { placement, matchWidth = false }: AnchoredPositionOptions,
): AnchoredPosition {
  const [state, setState] = useState<AnchoredPosition>({ style: undefined, placement });

  const update = useCallback(() => {
    const anchorEl = anchorRef.current;
    const floatingEl = floatingRef.current;
    if (!anchorEl || !floatingEl || typeof window === "undefined") return;
    const anchor = anchorEl.getBoundingClientRect();
    const rendered = floatingEl.getBoundingClientRect();
    const height = rendered.height;
    const width = matchWidth ? Math.max(rendered.width, anchor.width) : rendered.width;
    const result = computePosition({
      anchor,
      floating: { width, height },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      placement,
      gap: spaceToken("--polvo-space-1", 4),
    });
    setState((prev) => {
      const s = prev.style;
      if (
        s &&
        prev.placement === result.placement &&
        s.top === result.top &&
        s.left === result.left &&
        s[AVAILABLE_HEIGHT] === `${result.maxHeight}px` &&
        (!matchWidth || s.minWidth === anchor.width)
      ) {
        return prev;
      }
      return {
        placement: result.placement,
        style: {
          position: "fixed",
          top: result.top,
          left: result.left,
          [AVAILABLE_HEIGHT]: `${result.maxHeight}px`,
          ...(matchWidth ? { minWidth: anchor.width } : {}),
        },
      };
    });
  }, [anchorRef, floatingRef, placement, matchWidth]);

  useLayoutEffect(() => {
    if (!open) return;
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => update());
    if (floatingRef.current) observer?.observe(floatingRef.current);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      observer?.disconnect();
    };
  }, [open, update, floatingRef]);

  // A closed element has no position; the last one is recomputed before paint on reopen.
  return open ? state : { style: undefined, placement };
}
