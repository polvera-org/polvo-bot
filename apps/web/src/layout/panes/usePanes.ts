import { useToast } from "@polvo/ui";
import { useLocation, useNavigate } from "react-router";

import { resolveArrival, tabAddressOf, tabsUrl, urlOfContent, urlOfTab } from "./address";
import { layoutRects, neighbour, roomOn, type Dir } from "./geometry";
import {
  openContent,
  resize,
  splitEmpty,
  touch,
  type OpenMode,
  type OpOptions,
  type OpResult,
} from "./ops";
import { stageSize } from "./stageSize";
import { useLayoutStore } from "./store";
import { findLeaf, tabOf, withTab, type PaneDir, type TabLayout } from "./tree";
import { refusalWords } from "./words";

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
  /**
   * Opens a content (multiplexing blueprint 2.3, `openContent`): `tab` in a tab of its own (pushed
   * onto the history), `right` or `below` beside the active pane, `here` in the pane `hereLeafId`
   * (else the active one); an empty active pane is filled. Already open: focused, or moved here.
   * A refusal (8 panes, no room, 12 tabs) says why in a toast and changes nothing.
   */
  open: (content: string, mode: OpenMode, hereLeafId?: string) => void;
  /**
   * An empty pane right of (`row`) or below (`col`) `leafId`, else the active pane, which becomes
   * the active one. Refused at 8 panes, or when a half would be under 240 x 150 px here.
   */
  split: (dir: PaneDir, leafId?: string) => void;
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
  const { toast } = useToast();

  /** Applies `op` to the stored layout; a refusal is said and changes nothing. */
  const apply = (op: (l: TabLayout) => OpResult, dir: PaneDir = "row"): TabLayout | null => {
    let out = null as OpResult | null;
    change((l) => {
      out = op(l);
      return out.layout;
    });
    if (!out) return null;
    if (out.refused) {
      toast({ id: "panes-refused", title: refusalWords(out.refused, dir), variant: "info" });
      return null;
    }
    return out.layout;
  };
  /** The readable-size guard on this stage, once it is measured. */
  const room = (): OpOptions => {
    const size = stageSize();
    return size ? { roomFor: roomOn(size) } : {};
  };
  const go = (url: string, replace: boolean) => {
    if (url !== pathname) void navigate(url, { replace });
  };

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
    open: (content, mode, hereLeafId) => {
      const leafId = hereLeafId ?? activeLeafId;
      const target = stageTabId !== null && leafId !== null ? { tabId: stageTabId, leafId } : null;
      const dir = mode === "below" ? "col" : "row";
      const next = apply(
        (l) => openContent(l, content, mode, Date.now(), { ...room(), target }),
        dir,
      );
      if (next) go(urlOfContent(content), mode !== "tab" && target !== null);
    },
    split: (dir, leafId) => {
      const from = leafId ?? activeLeafId;
      if (stageTabId === null || from === null) return;
      const next = apply((l) => splitEmpty(l, stageTabId, from, dir, room()), dir);
      const tab = next && tabOf(next, stageTabId);
      if (tab) go(urlOfTab(tab), true);
    },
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
