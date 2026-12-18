import { createContext, useContext, useEffect } from "react";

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
  /**
   * On a phone or a tablet a group's panes are drawn in pairs (`PhoneStage`): no splitting, and a
   * pane that is the odd one out already has the whole stage. Absent on a desktop.
   */
  pairs?: { alone: boolean };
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

/**
 * How a pane tells its host it holds unsaved text: the description the leave question shows, or
 * `null` when there is none. The host holds the one guard on the page (blueprint 2.6, rule 5).
 */
export type PaneDirtyReport = (leafId: string, description: string | null) => void;

/** `null`: no pane host above (a screen mounted alone). */
export const PaneDirtyContext = createContext<PaneDirtyReport | null>(null);

/**
 * A pane screen's unsaved text: while `dirty`, the pane host asks before the address leaves the
 * tab on stage. Use it in place of `LeaveGuard` in a pane screen; without a pane host it does
 * nothing.
 */
export function usePaneDirty(dirty: boolean, description: string): void {
  const report = useContext(PaneDirtyContext);
  const leafId = usePane()?.leafId ?? null;
  useEffect(() => {
    if (!report || leafId === null) return;
    report(leafId, dirty ? description : null);
    return () => report(leafId, null);
  }, [report, leafId, dirty, description]);
}

/**
 * Opens a content beside the pane that holds this screen: a split to its right, or a plain tab on
 * a phone (which does not split, blueprint 2.13). The pane host gives it; `null` outside one, and
 * a control that offers it is not drawn then.
 */
export type OpenBeside = (content: string) => void;

export const OpenBesideContext = createContext<OpenBeside | null>(null);

/** How this pane opens a content beside itself, or `null` without a pane host. */
export function useOpenBeside(): OpenBeside | null {
  return useContext(OpenBesideContext);
}
