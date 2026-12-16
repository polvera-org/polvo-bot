import { createContext, useContext } from "react";

/**
 * Where a pane screen (a chat, a folder file, a space file) is drawn. The pane host gives it; a
 * screen the router mounts on its own has none (`null`) and behaves as the only thing on the stage.
 * The multiplexing blueprint, section 2.6, "Screens as panes".
 */
export interface PaneInfo {
  tabId: string;
  leafId: string;
  /** This pane has the keyboard and the address. */
  active: boolean;
  /** The tab has more than one pane: the host draws a pane header. */
  grouped: boolean;
  /** On screen now (false for a pane hidden by zoom). */
  shown: boolean;
}

/** `null`: a routed screen, as today. */
export const PaneContext = createContext<PaneInfo | null>(null);

/** The pane this screen is drawn in, or `null` when the router mounted it alone. */
export function usePane(): PaneInfo | null {
  return useContext(PaneContext);
}

/**
 * The screen speaks for the window: it names the browser tab, fills the top bar's end and hears
 * window-level keys. True outside a pane, and for the active pane of a tab.
 */
export function usePaneActive(): boolean {
  const pane = usePane();
  return pane === null || pane.active;
}

/** The screen is on screen: true outside a pane, false for a pane hidden by zoom. */
export function usePaneShown(): boolean {
  const pane = usePane();
  return pane === null || pane.shown;
}
