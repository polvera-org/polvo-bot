import { useSyncExternalStore } from "react";

/**
 * The zoomed pane of each tab: per device and per visit, in memory only, never in the layout
 * document (multiplexing blueprint 2.4). A reload shows all panes. Whether a zoom still holds
 * (the pane is gone, the tab is plain again) is `keptZoom` in `ops.ts`, read where it is shown.
 */

let zoomed: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};
const read = () => zoomed;

/** The pane zoomed in `tabId`, or null. */
export const zoomOf = (tabId: string): string | null => zoomed.get(tabId) ?? null;

/** Zooms `leafId` in `tabId`, or shows all panes with null. */
export function setZoom(tabId: string, leafId: string | null): void {
  if ((zoomed.get(tabId) ?? null) === leafId) return;
  const next = new Map(zoomed);
  if (leafId === null) next.delete(tabId);
  else next.set(tabId, leafId);
  zoomed = next;
  listeners.forEach((l) => l());
}

/** Every zoom, for a test's clean slate. */
export function clearZooms(): void {
  if (zoomed.size === 0) return;
  zoomed = new Map();
  listeners.forEach((l) => l());
}

/** The zoomed pane of `tabId` (null: all shown), following changes. */
export function useZoom(tabId: string | null): string | null {
  const all = useSyncExternalStore(subscribe, read, read);
  return tabId === null ? null : (all.get(tabId) ?? null);
}
