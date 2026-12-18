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

export const STRIP_W = 56;
/** The stage never gets less than this beside the sidebars (the strip is `STRIP_W`). */
export const STAGE_MIN = 360;

export const FILES_MIN = 220;
export const FILES_MAX = 480;
export const FILES_DEFAULT = 280;
export const FILES_WIDTH_KEY = "polvo.files.width";

/** One sidebar's limits, its storage key and the frame's widths when nothing is picked. */
export interface SidebarSpec {
  key: string;
  min: number;
  max: number;
  defaultDesktop: number;
  defaultTablet: number;
}

/** The agents sidebar, on the left. */
export const LEFT_SIDEBAR: SidebarSpec = {
  key: SIDEBAR_WIDTH_KEY,
  min: SIDEBAR_MIN,
  max: SIDEBAR_MAX,
  defaultDesktop: 320,
  defaultTablet: 304,
};

/** The files sidebar, on the right (desktop only). */
export const RIGHT_FILES_SIDEBAR: SidebarSpec = {
  key: FILES_WIDTH_KEY,
  min: FILES_MIN,
  max: FILES_MAX,
  defaultDesktop: FILES_DEFAULT,
  defaultTablet: FILES_DEFAULT,
};

/** The frame's widths when the owner has not picked one (the same numbers are in layout.css). */
export function defaultWidth(
  viewport: Exclude<Viewport, "phone">,
  spec: SidebarSpec = LEFT_SIDEBAR,
): number {
  return viewport === "tablet" ? spec.defaultTablet : spec.defaultDesktop;
}

/**
 * The widest a sidebar may be in a window this wide: never under its compact width, and the strip,
 * the stage's own minimum and the sidebar on the other side (`otherWidth`) keep their room.
 */
export function maxWidthFor(
  windowWidth: number,
  spec: SidebarSpec = LEFT_SIDEBAR,
  otherWidth = 0,
): number {
  return Math.max(
    spec.min,
    Math.min(
      spec.max,
      Math.floor(windowWidth * MAX_SHARE),
      windowWidth - STRIP_W - STAGE_MIN - otherWidth,
    ),
  );
}

/** A width inside the limits for this window, in whole pixels. */
export function clampWidth(
  width: number,
  windowWidth: number,
  spec: SidebarSpec = LEFT_SIDEBAR,
  otherWidth = 0,
): number {
  return Math.min(
    maxWidthFor(windowWidth, spec, otherWidth),
    Math.max(spec.min, Math.round(width)),
  );
}

/**
 * The width after a key on the handle: arrows step 16 px (64 with Shift), Home and End go to the
 * ends. On the left sidebar ArrowRight widens; on the right one (`side: "right"`) ArrowLeft does,
 * as the handle sits on its left edge. Null for any other key, so the handle lets it through.
 */
export function widthAfterKey(
  width: number,
  key: string,
  shift: boolean,
  windowWidth: number,
  opts: { spec?: SidebarSpec; otherWidth?: number; side?: "left" | "right" } = {},
): number | null {
  const { spec = LEFT_SIDEBAR, otherWidth = 0, side = "left" } = opts;
  const step = shift ? BIG_STEP : STEP;
  const widen = side === "right" ? "ArrowLeft" : "ArrowRight";
  const narrow = side === "right" ? "ArrowRight" : "ArrowLeft";
  switch (key) {
    case narrow:
      return clampWidth(width - step, windowWidth, spec, otherWidth);
    case widen:
      return clampWidth(width + step, windowWidth, spec, otherWidth);
    case "Home":
      return spec.min;
    case "End":
      return maxWidthFor(windowWidth, spec, otherWidth);
    default:
      return null;
  }
}

/** The stored width, inside the fixed limits; null when none was picked or it is unreadable. */
export function readStoredWidth(spec: SidebarSpec = LEFT_SIDEBAR): number | null {
  try {
    const raw = localStorage.getItem(spec.key);
    if (raw === null || raw.trim() === "") return null;
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    return Math.min(spec.max, Math.max(spec.min, Math.round(n)));
  } catch {
    return null;
  }
}

/** Keep a width on this device, or forget it (`null`). Best effort, like the theme. */
export function storeWidth(width: number | null, spec: SidebarSpec = LEFT_SIDEBAR): void {
  try {
    if (width === null) localStorage.removeItem(spec.key);
    else localStorage.setItem(spec.key, String(Math.round(width)));
  } catch {
    /* storage unavailable */
  }
}

export interface ResolvedWidths {
  leftShown: number;
  /** The widest the left sidebar may be now (what its handle reports). */
  leftMax: number;
  /** 0 while the files sidebar is not docked. */
  rightShown: number;
  rightMax: number;
}

/**
 * Both sidebars' widths for this window. When they do not fit, the right one (files) yields to the
 * left (agents) first, down to its minimum; only then does the left one yield. Stored widths are
 * not touched: a wider window gives them back.
 */
export function resolveSidebarWidths(
  windowWidth: number,
  leftStored: number | null,
  rightStored: number | null,
  viewport: Exclude<Viewport, "phone">,
  filesDocked: boolean,
): ResolvedWidths {
  const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
  if (!filesDocked) {
    const leftMax = maxWidthFor(windowWidth, LEFT_SIDEBAR, 0);
    const leftShown = clamp(leftStored ?? defaultWidth(viewport), LEFT_SIDEBAR.min, leftMax);
    return { leftShown, leftMax, rightShown: 0, rightMax: 0 };
  }
  const leftCap = maxWidthFor(windowWidth, LEFT_SIDEBAR, RIGHT_FILES_SIDEBAR.min);
  const leftShown = clamp(leftStored ?? LEFT_SIDEBAR.defaultDesktop, LEFT_SIDEBAR.min, leftCap);
  const rightMax = maxWidthFor(windowWidth, RIGHT_FILES_SIDEBAR, leftShown);
  const rightShown = clamp(
    rightStored ?? RIGHT_FILES_SIDEBAR.defaultDesktop,
    RIGHT_FILES_SIDEBAR.min,
    rightMax,
  );
  const leftMax = maxWidthFor(windowWidth, LEFT_SIDEBAR, rightShown);
  return { leftShown, leftMax, rightShown, rightMax };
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
  /** Show this width and keep it on this device (a key, or the end of a drag). */
  set: (width: number) => void;
  /** Back to the frame's width. */
  reset: () => void;
}

/**
 * One sidebar's width for the shell, clamped to the window as the window changes. A drag does not
 * come through here on every move (`SidebarHandle` previews it on the frame itself); only its end
 * does, with the width it ended at. `otherWidth` is the sidebar on the other side, if any.
 */
export function useSidebarWidth(
  viewport: Exclude<Viewport, "phone">,
  spec: SidebarSpec = LEFT_SIDEBAR,
  otherWidth = 0,
): SidebarWidth {
  const [stored, setStored] = useState<number | null>(() => readStoredWidth(spec));
  const win = useSyncExternalStore(subscribeToResize, windowWidth, () => 1280);
  const picked = stored === null ? null : clampWidth(stored, win, spec, otherWidth);
  const set = useCallback(
    (width: number) => {
      const next = clampWidth(width, win, spec, otherWidth);
      setStored(next);
      storeWidth(next, spec);
    },
    [win, spec, otherWidth],
  );
  const reset = useCallback(() => {
    setStored(null);
    storeWidth(null, spec);
  }, [spec]);
  return {
    picked,
    shown: picked ?? defaultWidth(viewport, spec),
    max: maxWidthFor(win, spec, otherWidth),
    set,
    reset,
  };
}

/**
 * Both sidebars for the shell: one resize listener, widths resolved together
 * (`resolveSidebarWidths`). `picked` is the width a choice shows at (clamped, never written back),
 * null when nothing was picked.
 */
export function useSidebarWidths(
  viewport: Exclude<Viewport, "phone">,
  filesDocked: boolean,
): { left: SidebarWidth; right: SidebarWidth } {
  const [leftStored, setLeftStored] = useState<number | null>(() => readStoredWidth(LEFT_SIDEBAR));
  const [rightStored, setRightStored] = useState<number | null>(() =>
    readStoredWidth(RIGHT_FILES_SIDEBAR),
  );
  const win = useSyncExternalStore(subscribeToResize, windowWidth, () => 1280);
  const { leftShown, leftMax, rightShown, rightMax } = resolveSidebarWidths(
    win,
    leftStored,
    rightStored,
    viewport,
    filesDocked,
  );
  const setLeft = useCallback(
    (width: number) => {
      const next = clampWidth(width, win, LEFT_SIDEBAR, rightShown);
      setLeftStored(next);
      storeWidth(next, LEFT_SIDEBAR);
    },
    [win, rightShown],
  );
  const resetLeft = useCallback(() => {
    setLeftStored(null);
    storeWidth(null, LEFT_SIDEBAR);
  }, []);
  const setRight = useCallback(
    (width: number) => {
      const next = clampWidth(width, win, RIGHT_FILES_SIDEBAR, leftShown);
      setRightStored(next);
      storeWidth(next, RIGHT_FILES_SIDEBAR);
    },
    [win, leftShown],
  );
  const resetRight = useCallback(() => {
    setRightStored(null);
    storeWidth(null, RIGHT_FILES_SIDEBAR);
  }, []);
  return {
    left: {
      picked: leftStored === null ? null : leftShown,
      shown: leftShown,
      max: leftMax,
      set: setLeft,
      reset: resetLeft,
    },
    right: {
      picked: rightStored === null ? null : rightShown,
      shown: rightShown,
      max: rightMax,
      set: setRight,
      reset: resetRight,
    },
  };
}
