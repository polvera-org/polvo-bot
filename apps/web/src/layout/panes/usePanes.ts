import { useLocation, useNavigate } from "react-router";

import { resolveArrival, tabAddressOf, tabsUrl, urlOfContent } from "./address";
import { layoutRects, neighbour, type Dir } from "./geometry";
import { resize, touch } from "./ops";
import { useLayoutStore } from "./store";
import { findLeaf, tabOf, withTab, type TabLayout } from "./tree";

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
  /**
   * Makes a pane of the tab on stage the active one: the address becomes its content (or
   * `/tabs/<id>` for an empty pane), with replace, so Back never walks through panes.
   */
  focusPane: (leafId: string) => void;
  /** Focuses the pane beside the active one in `dir` (the nearest on that side). */
  focusNeighbour: (dir: Dir) => void;
  /** A border of the tab on stage moved: one write, on release. */
  resize: (path: readonly number[], index: number, share: number) => void;
}

/** The actions on the panes of the tab `stageTabId` (the tab on stage). */
export function usePaneActions(
  stageTabId: string | null,
  activeLeafId: string | null,
): PaneActions {
  const { layout, change } = useLayoutStore();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const focusPane = (leafId: string) => {
    const tab = stageTabId === null ? null : tabOf(layout, stageTabId);
    const leaf = tab && findLeaf(tab.root, leafId);
    if (!tab || !leaf) return;
    change((l) => touch(l, tab.id, leaf.id, Date.now()));
    const url = leaf.c === null ? tabsUrl(tab.id) : urlOfContent(leaf.c);
    if (url !== pathname) void navigate(url, { replace: true });
  };

  return {
    focusPane,
    focusNeighbour: (dir) => {
      const tab = stageTabId === null ? null : tabOf(layout, stageTabId);
      if (!tab || activeLeafId === null) return;
      const next = neighbour(layoutRects(tab.root), activeLeafId, dir);
      if (next !== null) focusPane(next);
    },
    resize: (path, index, share) => {
      if (stageTabId === null) return;
      change((l) => withTab(l, stageTabId, (t) => resize(t, path, index, share)));
    },
  };
}
