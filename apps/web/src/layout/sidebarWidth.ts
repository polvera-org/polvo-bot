import { useCallback, useState, useSyncExternalStore } from "react";

import type { Viewport } from "../lib/viewport";

/**
 * The sidebar's width on tablet and desktop, which the owner can drag (`SidebarHandle`). Kept per
 * device in localStorage: a phone has no sidebar beside the page, and a laptop and a big screen
 * want different widths. With nothing stored the frame's own widths apply (`layout.css`), so a
 * reset is "forget the choice", not "store the default".
 */

/**
 * The compact end: an agent's face and the start of its name still fit beside the time and the
 * chat count (at 240 a name came down to its first letter).
 */
export const SIDEBAR_MIN = 264;
/** The wide end, on a window big enough for it. */
export const SIDEBAR_MAX = 480;
/** On a narrower window the sidebar takes at most this share of it, so the page keeps its room. */
const MAX_SHARE = 0.4;
const STEP = 16;
const BIG_STEP = 64;

export const SIDEBAR_WIDTH_KEY = "polvo.sidebar.width";

/** The frame's widths when the owner has not picked one (the same numbers are in layout.css). */
export function defaultWidth(viewport: Exclude<Viewport, "phone">): number {
  return viewport === "tablet" ? 304 : 320;
}

/** The widest the sidebar may be in a window this wide: never under the compact width. */
export function maxWidthFor(windowWidth: number): number {
  return Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.floor(windowWidth * MAX_SHARE)));
}

/** A width inside the limits for this window, in whole pixels. */
export function clampWidth(width: number, windowWidth: number): number {
  return Math.min(maxWidthFor(windowWidth), Math.max(SIDEBAR_MIN, Math.round(width)));
}

/**
 * The width after a key on the handle: arrows step 16 px (64 with Shift), Home and End go to the
 * ends. Null for any other key, so the handle lets it through.
 */
export function widthAfterKey(
  width: number,
  key: string,
  shift: boolean,
  windowWidth: number,
): number | null {
  const step = shift ? BIG_STEP : STEP;
  switch (key) {
    case "ArrowLeft":
      return clampWidth(width - step, windowWidth);
    case "ArrowRight":
      return clampWidth(width + step, windowWidth);
    case "Home":
      return SIDEBAR_MIN;
    case "End":
      return maxWidthFor(windowWidth);
    default:
      return null;
  }
}

/** The stored width, inside the fixed limits; null when none was picked or it is unreadable. */
export function readStoredWidth(): number | null {
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (raw === null || raw.trim() === "") return null;
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(n)));
  } catch {
    return null;
  }
}

/** Keep a width on this device, or forget it (`null`). Best effort, like the theme. */
export function storeWidth(width: number | null): void {
  try {
    if (width === null) localStorage.removeItem(SIDEBAR_WIDTH_KEY);
    else localStorage.setItem(SIDEBAR_WIDTH_KEY, String(Math.round(width)));
  } catch {
    /* storage unavailable */
  }
}

const windowWidth = () => (typeof window === "undefined" ? 1280 : window.innerWidth);

function subscribeToResize(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

export interface SidebarWidth {
  /** The width the sidebar shows at, or null for the frame's own (nothing picked). */
  picked: number | null;
  /** The width it shows at now, picked or not: what the handle reports. */
  shown: number;
  /** The widest it may be in this window. */
  max: number;
  /** Show this width while dragging; `keep` stores it too. */
  set: (width: number, keep: boolean) => void;
  /** Keep what is shown (the end of a drag). */
  keep: () => void;
  /** Back to the frame's width. */
  reset: () => void;
}

/**
 * The sidebar's width for the shell. The picked width is held in state from the first render, so a
 * drag does not write to storage on every move; it is clamped to the window as the window changes.
 */
export function useSidebarWidth(viewport: Exclude<Viewport, "phone">): SidebarWidth {
  const [stored, setStored] = useState<number | null>(readStoredWidth);
  const win = useSyncExternalStore(subscribeToResize, windowWidth, () => 1280);
  const picked = stored === null ? null : clampWidth(stored, win);
  const set = useCallback(
    (width: number, keep: boolean) => {
      const next = clampWidth(width, win);
      setStored(next);
      if (keep) storeWidth(next);
    },
    [win],
  );
  const keep = useCallback(() => storeWidth(stored), [stored]);
  const reset = useCallback(() => {
    setStored(null);
    storeWidth(null);
  }, []);
  return {
    picked,
    shown: picked ?? defaultWidth(viewport),
    max: maxWidthFor(win),
    set,
    keep,
    reset,
  };
}
