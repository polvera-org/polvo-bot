import { useEffect } from "react";

/** The product's name, as it closes every browser tab title. */
export const APP_NAME = "Polvo";

/** "Skills · Polvo". With no screen name, the product's name alone. */
export function tabTitle(screen?: string | null): string {
  const name = screen?.trim();
  return name ? `${name} · ${APP_NAME}` : APP_NAME;
}

/** Name the browser tab after the screen. `undefined` leaves the title as it is. */
export function useTabTitle(screen: string | undefined): void {
  useEffect(() => {
    if (screen !== undefined) document.title = tabTitle(screen);
  }, [screen]);
}
