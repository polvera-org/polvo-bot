import { useToast } from "@polvo/ui";
import { useLocation, useNavigate } from "react-router";

import {
  paneAddress,
  resolveArrival,
  tabAddressOf,
  urlOfContent,
  urlOfPlace,
  urlOfTab,
} from "./address";
import { layoutRects, neighbour, roomOn, type Dir } from "./geometry";
import { ask } from "./guard";
import {
  closeLeaf,
  dropContent,
  dropLeaf,
  keptZoom,
  openContent,
  renameGroup,
  resize,
  splitEmpty,
  swapLeaves,
  toggleZoom,
  touch,
  ungroup,
  type DragSource,
  type DropZone,
  type OpenMode,
  type OpOptions,
  type OpResult,
} from "./ops";
import { stageSize } from "./stageSize";
import { layoutStore, useLayoutStore } from "./store";
import {
  findLeaf,
  isGroup,
  leavesOf,
  tabOf,
  whereIs,
  withTab,
  type LayoutTab,
  type PaneDir,
  type TabLayout,
} from "./tree";
import { plainAgain, refusalWords } from "./words";
import { setZoom, zoomOf } from "./zoom";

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
 * Whether going to `pathname` (with its `?pane=`, `paneAddress`) keeps the tab `stageTabId` on stage (a move between its panes, or a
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

/**
 * The actions on the panes of the tab on stage, and on groups (multiplexing blueprint 2.4). Each
 * applies one pure op from `ops.ts`, writes, then moves the address when the active pane changed
 * (with replace: Back never walks through panes). Those with no door yet (the keyboard map, the
 * menus, drag: steps 11 and 12) are here so those steps only call them.
 */
export interface PaneActions {
  /**
   * Makes a pane of the tab on stage the active one: the address becomes its content (or
   * `/tabs/<id>` for an empty pane). A zoom on another pane ends.
   */
  focusPane: (leafId: string) => void;
  /** Focuses the pane beside the active one in `dir` (the nearest on that side). */
  focusNeighbour: (dir: Dir) => void;
  /**
   * Opens a content (`openContent`): `tab` in a tab of its own (pushed onto the history), `right`
   * or `below` beside the active pane, `here` in the pane `hereLeafId` (else the active one); an
   * empty active pane is filled. Already open: focused, or moved here. A refusal (8 panes, no
   * room, 12 tabs) says why in a toast and changes nothing. `keep`: a content open in another tab
   * stays there too (the empty pane's chat picker, #799); never twice in one group. `ifEmpty`:
   * the pane is filled only if it is still empty when this runs (read then, not at render: a
   * picker's new chat comes back after its first message), else the content opens as a tab.
   * With no tab on stage (a routed screen such as Review), `right` and `below` act on the tab
   * last on stage (`lastTab`), beside its focus pane, and go there (pushed: a page was left).
   */
  open: (
    content: string,
    mode: OpenMode,
    hereLeafId?: string,
    opts?: { keep?: boolean; ifEmpty?: boolean },
  ) => void;
  /**
   * An empty pane right of (`row`) or below (`col`) `leafId`, else the active pane, which becomes
   * the active one. Refused at 8 panes, or when a half would be under 240 x 150 px here.
   */
  split: (dir: PaneDir, leafId?: string) => void;
  /**
   * Closes `leafId` (else the active pane), asking first when it holds unsaved text. A group left
   * with one pane is a plain tab again (its name dropped, a toast says so); a plain tab's pane, or
   * a group's last pane with a content, closes the tab the strip's way.
   */
  closePane: (leafId?: string) => void;
  /** Swaps the active pane with its neighbour in `dir`; the focus follows its content. */
  swapWithNeighbour: (dir: Dir) => void;
  /**
   * A sidebar item (an agent's chat, a file) let go on a pane of the tab on stage, or on the empty
   * stage (`targetLeafId` null: it opens as a tab of its own). An empty pane is filled, an edge
   * splits, the centre of a group's filled pane replaces it (asking first when that pane holds
   * unsaved text; not when the content is already in the tab, which only takes the focus), and the
   * centre of a plain tab's only pane does nothing (`dropContent`).
   */
  dropContent: (
    content: string,
    targetLeafId: string | null,
    zone: DropZone,
    opts?: { keep?: boolean },
  ) => void;
  /** A dragged plain tab or pane let go on a pane of the tab on stage (`dropLeaf`). */
  drop: (source: DragSource, targetLeafId: string, zone: DropZone) => void;
  /** A border of the tab on stage moved: one write, on release. */
  resize: (path: readonly number[], index: number, share: number) => void;
  /** Names a group; empty or null returns it to the automatic name. */
  rename: (tabId: string, name: string | null) => void;
  /**
   * A group as plain tabs, one per pane with a content, in its place. Asks first when a pane that
   * would leave the stage holds unsaved text; a refusal (12 tabs) says why.
   */
  ungroup: (tabId: string) => void;
  /** Zooms `leafId` (else the active pane) of a group, or shows all panes when one is zoomed. */
  toggleZoom: (leafId?: string) => void;
}

/** What the actions need from the app: the store, the address, and a way to speak. */
export interface PaneDeps {
  /** The stored layout now (read at call time, not at render). */
  read: () => TabLayout;
  change: (fn: (layout: TabLayout) => TabLayout) => void;
  navigate: (url: string, replace: boolean) => void;
  /** The address now: the path, with `?pane=` when it names one (`paneAddress`). */
  pathname: string;
  /** The tab on stage and its active pane, from the address. */
  stageTabId: string | null;
  activeLeafId: string | null;
  /** Closes a whole tab the way the strip does (`useStage().closeTab`). */
  closeTab: (tabId: string) => void;
  say: (words: string) => void;
  /**
   * Puts the keyboard in a pane once it is drawn: its message box, else its title (a closed pane
   * took the focused button with it; focus must not fall to the page).
   */
  focusIn: (leafId: string) => void;
}

/** The pane actions over `deps` (no React: the hook below binds them). */
export function paneActions(deps: PaneDeps): PaneActions {
  const { read, change, stageTabId, activeLeafId, say } = deps;
  const stageTab = (): LayoutTab | null => (stageTabId === null ? null : tabOf(read(), stageTabId));

  /** Applies `op` to the stored layout; a refusal is said and changes nothing. */
  const apply = (op: (l: TabLayout) => OpResult, dir: PaneDir = "row"): TabLayout | null => {
    let out = null as OpResult | null;
    change((l) => {
      out = op(l);
      return out.layout;
    });
    if (!out) return null;
    if (out.refused) {
      say(refusalWords(out.refused, dir));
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
    if (url !== deps.pathname) deps.navigate(url, replace);
  };
  /** After a change, the address follows the stage tab's focus pane. */
  const follow = (layout: TabLayout | null) => {
    const tab = layout && stageTabId !== null ? tabOf(layout, stageTabId) : null;
    if (tab && layout) go(urlOfTab(tab, layout), true);
  };
  /** A zoom that no longer holds (its pane gone, the tab plain again) ends. */
  const settleZoom = (tabId: string) => {
    if (keptZoom(tabOf(read(), tabId), zoomOf(tabId)) === null) setZoom(tabId, null);
  };

  const focusPane = (leafId: string) => {
    const tab = stageTab();
    const leaf = tab && findLeaf(tab.root, leafId);
    if (!tab || !leaf) return;
    const zoomed = zoomOf(tab.id);
    if (zoomed !== null && zoomed !== leafId) setZoom(tab.id, null);
    change((l) => touch(l, tab.id, leaf.id, Date.now()));
    go(urlOfPlace(read(), { tabId: tab.id, leafId: leaf.id }), true);
  };

  const closePane = (leafId?: string) => {
    const tab = stageTab();
    const id = leafId ?? activeLeafId;
    if (!tab || id === null || !findLeaf(tab.root, id)) return;
    // A plain tab's pane, or a group that would end as one empty pane: the tab closes, the
    // strip's way (the address moves first, and the guard on leaving asks).
    if (!isGroup(tab) || !tabOf(closeLeaf(read(), tab.id, id), tab.id)) {
      deps.closeTab(tab.id);
      return;
    }
    ask([id], activeLeafId, () => {
      const out = apply((l) => ({ layout: closeLeaf(l, tab.id, id), refused: null }));
      settleZoom(tab.id);
      const after = out && tabOf(out, tab.id);
      if (after && !isGroup(after)) say(plainAgain(tab.name));
      follow(out);
      if (after) deps.focusIn(after.focus);
    });
  };

  const open: PaneActions["open"] = (content, asked, hereLeafId, opts) => {
    const leafId = hereLeafId ?? activeLeafId;
    const now = stageTab();
    const taken = now && leafId !== null ? findLeaf(now.root, leafId)?.c !== null : true;
    const mode = opts?.ifEmpty && taken ? "tab" : asked;
    const target = openTarget(read(), mode, stageTabId, leafId);
    const dir = mode === "below" ? "col" : "row";
    const next = apply(
      (l) => openContent(l, content, mode, Date.now(), { ...room(), target, keep: opts?.keep }),
      dir,
    );
    if (!next) return;
    if (target !== null) settleZoom(target.tabId);
    // The pane it landed in: the target's tab focuses it; a tab of its own is its first place.
    const tab = mode !== "tab" && target !== null ? tabOf(next, target.tabId) : null;
    const found = tab ? null : whereIs(next, content);
    const url = tab
      ? urlOfTab(tab, next)
      : found
        ? urlOfPlace(next, { tabId: found.tab.id, leafId: found.leaf.id })
        : urlOfContent(content);
    go(url, mode !== "tab" && target !== null && stageTabId !== null);
  };

  return {
    focusPane,
    focusNeighbour: (dir) => {
      const tab = stageTab();
      if (!tab || activeLeafId === null) return;
      const next = neighbour(layoutRects(tab.root), activeLeafId, dir);
      if (next !== null) focusPane(next);
    },
    open,
    dropContent: (content, targetLeafId, zone, opts) => {
      const tab = stageTab();
      const leaf = tab && targetLeafId !== null ? findLeaf(tab.root, targetLeafId) : null;
      // The empty stage (or a pane that is gone): a tab of its own.
      if (!tab || !leaf) {
        open(content, "tab", undefined, opts);
        return;
      }
      const place = () => {
        const dir = zone === "top" || zone === "bottom" ? "col" : "row";
        const next = apply(
          (l) =>
            dropContent(
              l,
              content,
              { tabId: tab.id, leafId: leaf.id },
              zone,
              Date.now(),
              { ...room(), keep: opts?.keep },
            ),
          dir,
        );
        if (!next) return;
        // a split shows its new pane: a zoom on one pane ends
        if (zone !== "center") setZoom(tab.id, null);
        else settleZoom(tab.id);
        follow(next);
      };
      // The centre of a group's filled pane replaces it: unsaved text there is asked about first,
      // unless the content is already in this tab (then it only takes the focus).
      const replaces =
        zone === "center" &&
        isGroup(tab) &&
        leaf.c !== null &&
        !leavesOf(tab.root).some((l) => l.c === content);
      if (replaces) ask([leaf.id], activeLeafId, place);
      else place();
    },
    split: (dir, leafId) => {
      const from = leafId ?? activeLeafId;
      if (stageTabId === null || from === null) return;
      const next = apply((l) => splitEmpty(l, stageTabId, from, dir, room()), dir);
      if (next) setZoom(stageTabId, null);
      follow(next);
    },
    closePane,
    swapWithNeighbour: (dir) => {
      const tab = stageTab();
      if (!tab || activeLeafId === null) return;
      const other = neighbour(layoutRects(tab.root), activeLeafId, dir);
      if (other === null) return;
      change((l) => withTab(l, tab.id, (t) => swapLeaves(t, activeLeafId, other)));
    },
    drop: (source, targetLeafId, zone) => {
      if (stageTabId === null) return;
      const target = { tabId: stageTabId, leafId: targetLeafId };
      const dir = zone === "top" || zone === "bottom" ? "col" : "row";
      const next = apply((l) => dropLeaf(l, source, target, zone, room()), dir);
      if (next) settleZoom(stageTabId);
      follow(next);
    },
    resize: (path, index, share) => {
      if (stageTabId === null) return;
      change((l) => withTab(l, stageTabId, (t) => resize(t, path, index, share)));
    },
    rename: (tabId, name) => change((l) => withTab(l, tabId, (t) => renameGroup(t, name))),
    ungroup: (tabId) => {
      const tab = tabOf(read(), tabId);
      if (!tab || !isGroup(tab)) return;
      // The pane that stays on stage: the focus pane, else the first with a content. The others
      // go to tabs of their own, off stage, so their unsaved text would be lost.
      const filled = leavesOf(tab.root).filter((l) => l.c !== null);
      const keeper = filled.find((l) => l.id === tab.focus) ?? filled[0];
      const leaving =
        tabId === stageTabId
          ? leavesOf(tab.root)
              .filter((l) => l !== keeper)
              .map((l) => l.id)
          : [];
      ask(leaving, activeLeafId, () => {
        const next = apply((l) => ungroup(l, tabId));
        if (!next) return;
        setZoom(tabId, null);
        if (tabId === stageTabId) follow(next);
      });
    },
    toggleZoom: (leafId) => {
      const tab = stageTab();
      if (!tab) return;
      const next = toggleZoom(tab, zoomOf(tab.id), leafId ?? activeLeafId ?? tab.focus);
      setZoom(tab.id, next);
      if (next !== null) focusPane(next);
    },
  };
}

/**
 * The pane `open` acts on: `leafId` of the tab on stage; with no tab on stage, for `right` and
 * `below`, the focus pane of the tab seen last; else none (the content opens as a tab).
 */
function openTarget(
  layout: TabLayout,
  mode: OpenMode,
  stageTabId: string | null,
  leafId: string | null,
): { tabId: string; leafId: string } | null {
  if (stageTabId !== null) return leafId === null ? null : { tabId: stageTabId, leafId };
  const last = mode === "right" || mode === "below" ? lastTab(layout) : null;
  return last ? { tabId: last.id, leafId: last.focus } : null;
}

/** The tab seen last (the greatest `at`), or null with no tab. */
export function lastTab(layout: TabLayout): LayoutTab | null {
  return layout.tabs.reduce<LayoutTab | null>((a, t) => (a === null || t.at > a.at ? t : a), null);
}

/** What takes the keyboard in a pane: its message box (or another field), else its title. */
const FIELD = 'textarea, input:not([type="hidden"]), [contenteditable="true"]';

/** Focuses the pane `leafId` after the next frame (once the close and the address have landed). */
function focusPaneLater(leafId: string): void {
  requestAnimationFrame(() => {
    const pane = document.querySelector(`[data-leaf="${leafId}"]`);
    const target =
      pane?.querySelector<HTMLElement>(FIELD) ??
      pane?.querySelector<HTMLElement>(".pane__title") ??
      document.getElementById("shell-stage");
    target?.focus({ preventScroll: true });
  });
}

/** The pane actions for the tab on stage, bound to the store, the router and the toasts. */
export function usePaneActions(
  stageTabId: string | null,
  activeLeafId: string | null,
  closeTab: (tabId: string) => void,
): PaneActions {
  const { spaceId, layout, change } = useLayoutStore();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const { toast } = useToast();
  return paneActions({
    read: () => (spaceId ? layoutStore.read(spaceId).layout : layout),
    change,
    navigate: (url, replace) => void navigate(url, { replace }),
    pathname: paneAddress(pathname, search),
    stageTabId: spaceId === null ? null : stageTabId,
    activeLeafId,
    closeTab,
    say: (title) => toast({ id: "panes-said", title, variant: "info" }),
    focusIn: focusPaneLater,
  });
}
