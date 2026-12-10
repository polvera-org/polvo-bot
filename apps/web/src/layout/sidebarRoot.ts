import { createContext, useContext } from "react";

/**
 * The list a place's sidebar on screen already shows (`PlaceSidebar.root` in `sidebars.tsx`), or
 * null where no place sidebar is beside the page: a phone, a tablet screen that took the whole
 * width, the agents' sidebar. `PageScaffold` draws no back arrow that would lead to it. Its own
 * file, with no imports from the app, so the scaffold can read it without a cycle.
 */
export const SidebarRoot = createContext<string | null>(null);

export const useSidebarRoot = (): string | null => useContext(SidebarRoot);
