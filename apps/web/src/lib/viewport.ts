import { useSyncExternalStore } from "react";

/**
 * The three widths the app is designed for (docs/design/ux.md, "Layouts"). The same numbers are in
 * `layout/layout.css`; change both together.
 *
 * - phone: under 768px. One pane at a time.
 * - tablet: 768–1099px. Chat list + stage.
 * - desktop: 1100px and up. The same, with more air.
 */
export type Viewport = "phone" | "tablet" | "desktop";

export const PHONE_QUERY = "(max-width: 767px)";
export const TABLET_QUERY = "(min-width: 768px) and (max-width: 1099px)";

const canMatch = () => typeof window !== "undefined" && typeof window.matchMedia === "function";

export function readViewport(): Viewport {
  if (!canMatch()) return "desktop";
  if (window.matchMedia(PHONE_QUERY).matches) return "phone";
  if (window.matchMedia(TABLET_QUERY).matches) return "tablet";
  return "desktop";
}

function subscribe(onChange: () => void): () => void {
  if (!canMatch()) return () => undefined;
  const lists = [window.matchMedia(PHONE_QUERY), window.matchMedia(TABLET_QUERY)];
  for (const list of lists) list.addEventListener("change", onChange);
  return () => {
    for (const list of lists) list.removeEventListener("change", onChange);
  };
}

/** Which of the three layouts is showing. Layout itself is CSS; use this only to pick a control. */
export function useViewport(): Viewport {
  return useSyncExternalStore(subscribe, readViewport, () => "desktop");
}

export const useIsPhone = (): boolean => useViewport() === "phone";

/** Splitting panes is for desktop only: a tablet shows the phone's pairs (blueprint 2.13). */
export const useIsDesktop = (): boolean => useViewport() === "desktop";
