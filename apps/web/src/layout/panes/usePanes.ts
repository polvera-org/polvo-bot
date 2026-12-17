import { resolveArrival, tabAddressOf } from "./address";
import { resize } from "./ops";
import { useLayoutStore } from "./store";
import { withTab, type TabLayout } from "./tree";

/**
 * The pane host's way into the layout store (step 9's `store.ts`): what the stage reads and the
 * pane actions write. The one file of the pane host that imports the store, so a change to its
 * interface is a change here.
 */

/** The layout of the active space. */
export function useStageLayout(): TabLayout {
  return useLayoutStore().layout;
}

/**
 * Whether going to `pathname` keeps the tab `stageTabId` on stage (a move between its panes, or a
 * content that fills its empty active pane): then no pane of it unmounts, and nothing is asked.
 */
export function staysOnTab(
  layout: TabLayout,
  pathname: string,
  stageTabId: string | null,
): boolean {
  if (stageTabId === null) return false;
  const arrival = resolveArrival(layout, pathname, stageTabId, 0);
  if (arrival.kind === "stage") return arrival.place.tabId === stageTabId;
  if (arrival.kind === "replace") return tabAddressOf(pathname)?.tabId === stageTabId;
  return false;
}

/** The pane actions of the stage that are not about moving the address (`useStage` adds those). */
export interface PaneActions {
  /** A border of the tab on stage moved: one write, on release. */
  resize: (path: readonly number[], index: number, share: number) => void;
}

/** The actions on the panes of the tab `stageTabId` (the tab on stage). */
export function usePaneActions(stageTabId: string | null): PaneActions {
  const { change } = useLayoutStore();
  return {
    resize: (path, index, share) => {
      if (stageTabId === null) return;
      change((l) => withTab(l, stageTabId, (t) => resize(t, path, index, share)));
    },
  };
}
