import { createContext, useContext } from "react";

/**
 * What a phone's navigation drawer offers the screens: open it, and say whether it is open (for
 * `aria-expanded`). Null off the phone, where the strip is always on screen. Its own file, with no
 * imports from the app, so the page scaffold can read it without a cycle (like `sidebarRoot.ts`).
 */
export interface NavDrawerControl {
  open: () => void;
  /** True while the drawer is open. */
  isOpen: boolean;
  /** The drawer's `id`, for `aria-controls`. */
  id: string;
}

export const NavDrawerContext = createContext<NavDrawerControl | null>(null);

export const useNavDrawer = (): NavDrawerControl | null => useContext(NavDrawerContext);
