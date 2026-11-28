import { useEffect, useSyncExternalStore } from "react";
import { useLocation } from "react-router";

/** The product's name, as it closes every browser tab title. */
export const APP_NAME = "Polvo";

/** "Skills · Polvo". With no screen name, the product's name alone. */
export function tabTitle(screen?: string | null): string {
  const name = screen?.trim();
  return name ? `${name} · ${APP_NAME}` : APP_NAME;
}

/**
 * The name the screen on show gave itself, with the path it was on: what a live call tells its
 * agent about where the owner is (`layout/ScreenReport.tsx`). Only names the chrome shows.
 */
let shown: { path: string; name: string } | null = null;
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
const getShown = () => shown;

/**
 * Name the browser tab after the screen. `undefined` leaves the title as it is. `heading`: the
 * name the screen shows at its top when that differs from the tab's ("Call with Scout" for
 * "Call · Scout"); it is the one other code reads (`useShownScreenName`).
 */
export function useTabTitle(
  screen: string | undefined,
  heading: string | undefined = screen,
): void {
  const { pathname } = useLocation();
  useEffect(() => {
    if (screen !== undefined) document.title = tabTitle(screen);
  }, [screen]);
  useEffect(() => {
    const name = heading?.trim();
    if (!name || (shown?.path === pathname && shown.name === name)) return;
    shown = { path: pathname, name };
    listeners.forEach((l) => l());
  }, [heading, pathname]);
}

/** The name the screen at `pathname` shows, or null when it gave none (or another screen did). */
export function useShownScreenName(pathname: string): string | null {
  const now = useSyncExternalStore(subscribe, getShown, getShown);
  return now?.path === pathname ? now.name : null;
}
