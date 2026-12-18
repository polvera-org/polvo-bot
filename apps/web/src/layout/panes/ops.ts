import { MAX_PANES, MAX_TABS } from "@polvo/shared";

import {
  cleanName,
  dropLeafFromTree,
  findLeaf,
  focusLeaf,
  isContentId,
  isGroup,
  leavesOf,
  nodeAt,
  pathOf,
  placesOf,
  randomIds,
  sameTab,
  sharesOf,
  tabOf,
  whereIs,
  withTab,
  type IdSource,
  type LayoutTab,
  type PaneDir,
  type PaneLeaf,
  type PaneNode,
  type Place,
  type TabLayout,
} from "./tree";

/**
 * What the owner does to tabs and panes, as pure functions over the layout document
 * (docs/plans/multiplexing-blueprint.md, section 2.3; the rules are the mockup script's
 * `insertBeside`, `removeLeaf`, `open`, `drop`, `ungroup` and `closeLeaf`). Every function returns
 * the same object when nothing changes, so the store does not write. A refusal is a value: the
 * layout comes back unchanged with the reason, and `words.ts` has the sentence.
 *
 * The pane an op acts on or creates ends up as its tab's `focus`: the caller navigates to it.
 */

/** Where a pane goes beside another. */
export type Zone = "left" | "right" | "top" | "bottom";
/** A drop on a pane: an edge moves the dragged pane there, the centre swaps the two. */
export type DropZone = Zone | "center";
/** `tab`: a tab of its own. `right` / `below`: beside the target pane. `here`: in the target pane. */
export type OpenMode = "tab" | "right" | "below" | "here";

/**
 * Why an op changed nothing. `cap`: 8 panes in the tab. `no-room`: a half would be too small to
 * read (`roomFor`). `group-in-group`: a group's tab dropped into a group. `nothing-to-evict`: over
 * 12 tabs with no plain tab that may close. `bad-content`: a content id the document cannot hold
 * (empty, over 1 024 characters, or with control characters). `already-in-group`: a pane moved
 * into a group that shows its content already (a content is open once per tab, #799).
 */
export type Refusal =
  "cap" | "no-room" | "group-in-group" | "nothing-to-evict" | "bad-content" | "already-in-group";

export interface OpResult {
  layout: TabLayout;
  refused: Refusal | null;
}

export interface OpOptions {
  /** New pane and tab ids. Default: `crypto.randomUUID()`. */
  ids?: IdSource;
  /**
   * The readable-size guard for this device (`roomOn(stage)` in `geometry.ts`): whether `leafId`
   * of `tab` may split in direction `dir`. Without it only the 8-pane cap applies (a phone never
   * splits; tests).
   */
  roomFor?: (tab: LayoutTab, leafId: string, dir: PaneDir) => boolean;
}

/** A dragged thing: a plain tab (`{ tabId }`) or one pane (`{ tabId, leafId }`). */
export interface DragSource {
  tabId: string;
  leafId?: string;
}

const ok = (layout: TabLayout): OpResult => ({ layout, refused: null });
const refuse = (layout: TabLayout, refused: Refusal): OpResult => ({ layout, refused });

const dirOf = (zone: Zone): PaneDir => (zone === "left" || zone === "right" ? "row" : "col");

/* ---- one tab's tree ---- */

/** The tree with the node at `path` replaced by `fn(node)`. */
function mapAt(
  root: PaneNode,
  path: readonly number[],
  fn: (node: PaneNode) => PaneNode,
): PaneNode {
  if (path.length === 0) return fn(root);
  if (root.t !== "split") return root;
  const [i, ...rest] = path as [number, ...number[]];
  const kid = root.kids[i];
  if (!kid) return root;
  const next = mapAt(kid, rest, fn);
  if (next === kid) return root;
  const kids = [...root.kids];
  kids[i] = next;
  return { ...root, kids };
}

/** Halves a share in ten-thousandths: the pane keeps the larger half. */
function halves(share: number): [number, number] {
  const units = Math.round(share * 10_000);
  const keep = Math.max(1, Math.ceil(units / 2));
  // Never 0, which `sharesOf` reads as an unknown size. A share too small to halve (one unit) is
  // refused as `no-room` by the ops (`canHalve`); called directly, the split borrows a unit.
  return [keep / 10_000, Math.max(1, units - keep) / 10_000];
}

/**
 * Whether `leafId` can give half its place to a new pane split `dir`-wise: a sibling split needs
 * the pane's share to hold two whole units (0.0002); a nested split always has room.
 */
function canHalve(tab: LayoutTab, leafId: string, dir: PaneDir): boolean {
  const path = pathOf(tab.root, leafId);
  if (!path || path.length === 0) return true;
  const parent = nodeAt(tab.root, path.slice(0, -1));
  if (parent?.t !== "split" || parent.dir !== dir) return true;
  return Math.round(sharesOf(parent.sizes)[path[path.length - 1]!]! * 10_000) >= 2;
}

/**
 * Puts `leaf` beside the pane `leafId`. When the pane's parent runs the same way (left and right
 * in a row, top and bottom in a column) the new pane is a sibling taking half of the pane's share;
 * otherwise the pane becomes a split of two halves. So two panes at 0.5 and 0.5, the second split
 * to the right, are a row of 0.5, 0.25, 0.25. The same tab when `leafId` is not in it. The caller
 * keeps the cap and the one-place rule; the tab's focus does not move.
 */
export function insertBeside(
  tab: LayoutTab,
  leafId: string,
  zone: Zone,
  leaf: PaneLeaf,
): LayoutTab {
  const path = pathOf(tab.root, leafId);
  if (!path) return tab;
  const dir = dirOf(zone);
  const before = zone === "left" || zone === "top";
  const wrap = (target: PaneNode): PaneNode => ({
    t: "split",
    dir,
    kids: before ? [leaf, target] : [target, leaf],
    sizes: [0.5, 0.5],
  });
  const parentPath = path.slice(0, -1);
  const parent = path.length > 0 ? nodeAt(tab.root, parentPath) : null;
  if (parent?.t !== "split" || parent.dir !== dir)
    return { ...tab, root: mapAt(tab.root, path, wrap) };
  const i = path[path.length - 1]!;
  const root = mapAt(tab.root, parentPath, (node) => {
    const split = node as typeof parent;
    const sizes = [...sharesOf(split.sizes)];
    const [keep, given] = halves(sizes[i]!);
    sizes[i] = keep;
    const at = before ? i : i + 1;
    sizes.splice(at, 0, given);
    const kids = [...split.kids];
    kids.splice(at, 0, leaf);
    return { ...split, kids, sizes: sharesOf(sizes) };
  });
  return { ...tab, root };
}

/**
 * The tab without the pane `leafId`: a split left with one child is replaced by it, and a child
 * split now in its parent's direction is flattened, its sizes scaled into the parent's share. Focus
 * on the removed pane goes to the pane that took its place in reading order, else the one before;
 * one pane left drops the name. The same tab for its last pane (close the tab instead) or a pane
 * that is not in it.
 */
export function removeLeaf(tab: LayoutTab, leafId: string): LayoutTab {
  const leaves = leavesOf(tab.root);
  const i = leaves.findIndex((l) => l.id === leafId);
  if (i < 0 || leaves.length === 1) return tab;
  const root = dropLeafFromTree(tab.root, leafId)!;
  const rest = leavesOf(root);
  const focus = tab.focus === leafId ? (rest[i] ?? rest[i - 1])!.id : tab.focus;
  return { ...tab, root, focus, name: rest.length === 1 ? null : tab.name };
}

/**
 * Swaps two panes of a tab, content and id together: the places and their sizes stay, so the focus
 * follows its content. The same tab when either is missing or they are one pane.
 */
export function swapLeaves(tab: LayoutTab, a: string, b: string): LayoutTab {
  const la = findLeaf(tab.root, a);
  const lb = findLeaf(tab.root, b);
  if (!la || !lb || la === lb) return tab;
  const swap = (n: PaneNode): PaneNode =>
    n.t === "leaf" ? (n.id === a ? lb : n.id === b ? la : n) : { ...n, kids: n.kids.map(swap) };
  return { ...tab, root: swap(tab.root) };
}

/**
 * Moves the border between child `index` and `index + 1` of the split at `path`, so that child
 * `index` takes `share` of the whole split (`SplitView`'s `onResize`). The two neighbours share what
 * they had; the others keep theirs. The same tab for a path that is not a split, an index with no
 * border after it, a share not strictly inside the two neighbours' total, or no change at 4 decimals.
 */
export function resize(
  tab: LayoutTab,
  path: readonly number[],
  index: number,
  share: number,
): LayoutTab {
  const node = nodeAt(tab.root, path);
  if (
    node?.t !== "split" ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= node.kids.length - 1
  ) {
    return tab;
  }
  const shares = sharesOf(node.sizes);
  const pair = shares[index]! + shares[index + 1]!;
  if (!Number.isFinite(share) || share <= 0 || share >= pair) return tab;
  const next = [...shares];
  next[index] = Math.round(share * 10_000) / 10_000;
  next[index + 1] = Math.round((pair - next[index]) * 10_000) / 10_000;
  const sizes = sharesOf(next);
  if (sizes.every((s, i) => s === node.sizes[i])) return tab;
  return { ...tab, root: mapAt(tab.root, path, () => ({ ...node, sizes })) };
}

/**
 * Names a group: trimmed, cut to 40 characters; empty or null returns it to the automatic name. A
 * plain tab has no name: the same tab.
 */
export function renameGroup(tab: LayoutTab, name: string | null): LayoutTab {
  if (!isGroup(tab)) return tab;
  const next = cleanName(name);
  return next === tab.name ? tab : { ...tab, name: next };
}

/* ---- the strip ---- */

/** Sets a tab's `focus` and `at` (it is on stage, that pane active). Nothing for a pane not in it. */
export function touch(layout: TabLayout, tabId: string, leafId: string, at: number): TabLayout {
  return withTab(layout, tabId, (tab) => {
    if (!findLeaf(tab.root, leafId)) return tab;
    return tab.focus === leafId && tab.at === at ? tab : { ...tab, focus: leafId, at };
  });
}

export function closeTab(layout: TabLayout, tabId: string): TabLayout {
  if (!tabOf(layout, tabId)) return layout;
  return { ...layout, tabs: layout.tabs.filter((t) => t.id !== tabId) };
}

/** Keeps only `tabId`'s tab. Nothing when it is not open. */
export function closeOtherTabs(layout: TabLayout, tabId: string): TabLayout {
  const tab = tabOf(layout, tabId);
  if (!tab || layout.tabs.length === 1) return layout;
  return { ...layout, tabs: [tab] };
}

export function closeAllTabs(layout: TabLayout): TabLayout {
  return layout.tabs.length === 0 ? layout : { ...layout, tabs: [] };
}

/** Moves the tab at `from` to place `to` (both clamped). */
export function moveTab(layout: TabLayout, from: number, to: number): TabLayout {
  const last = layout.tabs.length - 1;
  const a = Math.min(Math.max(from, 0), last);
  const b = Math.min(Math.max(to, 0), last);
  if (a === b || layout.tabs.length === 0) return layout;
  const tabs = [...layout.tabs];
  tabs.splice(b, 0, tabs.splice(a, 1)[0]!);
  return { ...layout, tabs };
}

/**
 * Puts the tabs named in `ids` in that order. A tab the strip leaves out (hidden) keeps its place
 * and the named ones fill the rest; an id that is not a tab is ignored.
 */
export function reorderTabs(layout: TabLayout, ids: readonly string[]): TabLayout {
  const byId = new Map(layout.tabs.map((t) => [t.id, t]));
  const shown = ids.filter((id, i) => byId.has(id) && ids.indexOf(id) === i);
  const shownSet = new Set(shown);
  const queue = [...shown];
  const tabs = layout.tabs.map((t) => (shownSet.has(t.id) ? byId.get(queue.shift()!)! : t));
  return tabs.every((t, i) => t === layout.tabs[i]) ? layout : { ...layout, tabs };
}

/** The tab that takes over when `tabId` closes: the one to its right, else its left, else none. */
export function afterClose(layout: TabLayout, tabId: string): string | null {
  const at = layout.tabs.findIndex((t) => t.id === tabId);
  if (at < 0) return null;
  return layout.tabs[at + 1]?.id ?? layout.tabs[at - 1]?.id ?? null;
}

/**
 * Closes a pane. The last pane closes the tab; one pane left makes it a plain tab (no name), and
 * closes it too when that pane is empty. Focus on the closed pane goes to the pane that took its
 * place, else the one before.
 */
export function closeLeaf(layout: TabLayout, tabId: string, leafId: string): TabLayout {
  const tab = tabOf(layout, tabId);
  if (!tab || !findLeaf(tab.root, leafId)) return layout;
  if (!isGroup(tab)) return closeTab(layout, tabId);
  const next = removeLeaf(tab, leafId);
  if (!isGroup(next) && focusLeaf(next)?.c == null) return closeTab(layout, tabId);
  return withTab(layout, tabId, () => next);
}

/**
 * Closes every pane of each gone content (a chat that answers 404, a folder no longer listed), in
 * each tab that holds it.
 */
export function prune(layout: TabLayout, goneContents: Iterable<string>): TabLayout {
  let out = layout;
  for (const content of new Set(goneContents)) {
    for (const at of placesOf(out, content)) out = closeLeaf(out, at.tabId, at.leafId);
  }
  return out;
}

/** Whether `tab` shows `content` in a pane other than `exceptLeafId`. */
const shows = (tab: LayoutTab, content: string | null, exceptLeafId: string): boolean =>
  content !== null && leavesOf(tab.root).some((l) => l.c === content && l.id !== exceptLeafId);

/**
 * Whether moving pane `sl` of `st` onto pane `tl` of another tab `tt` would leave a tab showing
 * one content twice: the moved content already in `tt` (`tl` too, on an edge, as it stays), or on
 * a centre trade, in `tt` beside `tl` or `tl`'s in `st` beside `sl`.
 */
const twiceAfterMove = (
  st: LayoutTab,
  tt: LayoutTab,
  sl: PaneLeaf,
  tl: PaneLeaf,
  zone: DropZone,
): boolean =>
  st !== tt &&
  (zone === "center" ? shows(tt, sl.c, tl.id) || shows(st, tl.c, sl.id) : shows(tt, sl.c, sl.id));

/**
 * Over 12 tabs: closes the plain tab seen longest ago, again until 12. Never a group, never a tab
 * in `keep`. With nothing it may close, refuses and changes nothing.
 */
export function evict(layout: TabLayout, keep: string | readonly string[]): OpResult {
  if (layout.tabs.length <= MAX_TABS) return ok(layout);
  const kept = new Set(typeof keep === "string" ? [keep] : keep);
  const tabs = [...layout.tabs];
  while (tabs.length > MAX_TABS) {
    let oldest = -1;
    tabs.forEach((t, i) => {
      if (!isGroup(t) && !kept.has(t.id) && (oldest < 0 || t.at < tabs[oldest]!.at)) oldest = i;
    });
    if (oldest < 0) return refuse(layout, "nothing-to-evict");
    tabs.splice(oldest, 1);
  }
  return ok({ ...layout, tabs });
}

/* ---- splitting, opening, dropping ---- */

/** An id the document does not use yet. */
function fresh(layout: TabLayout, make: () => string): string {
  const used = new Set(layout.tabs.flatMap((t) => [t.id, ...leavesOf(t.root).map((l) => l.id)]));
  for (let tries = 0; tries < 100; tries++) {
    const id = make();
    if (!used.has(id)) return id;
  }
  // Only a broken id source gets here; a duplicate id would break the document.
  throw new Error("The id source keeps returning ids the layout already uses.");
}

/** Why `leafId` of `tab` may not split `dir`-wise, or null. */
function splitRefusal(
  tab: LayoutTab,
  leafId: string,
  dir: PaneDir,
  opts: OpOptions,
): Refusal | null {
  if (leavesOf(tab.root).length >= MAX_PANES) return "cap";
  if (!canHalve(tab, leafId, dir)) return "no-room";
  if (opts.roomFor && !opts.roomFor(tab, leafId, dir)) return "no-room";
  return null;
}

/** Adds an empty pane right of (`row`) or below (`col`) `leafId` and focuses it. */
export function splitEmpty(
  layout: TabLayout,
  tabId: string,
  leafId: string,
  dir: PaneDir,
  opts: OpOptions = {},
): OpResult {
  const tab = tabOf(layout, tabId);
  if (!tab || !findLeaf(tab.root, leafId)) return ok(layout);
  const refused = splitRefusal(tab, leafId, dir, opts);
  if (refused) return refuse(layout, refused);
  const leaf: PaneLeaf = { t: "leaf", id: fresh(layout, (opts.ids ?? randomIds).leaf), c: null };
  const zone = dir === "row" ? "right" : "bottom";
  return ok(
    withTab(layout, tabId, (t) => ({ ...insertBeside(t, leafId, zone, leaf), focus: leaf.id })),
  );
}

export interface OpenOptions extends OpOptions {
  /**
   * The pane acted on: for `right` and `below` the active pane, for `here` the pane to fill. Null
   * or missing (no tab on stage, a routed screen): every mode opens as `tab`.
   */
  target?: Place | null;
  /**
   * A content open in another tab stays there too, and opens in the target as well (the empty
   * pane's chat picker, #799). Never twice in one tab: already in the target's tab, it is focused.
   */
  keep?: boolean;
}

/**
 * Opens a content. A content already open is focused (`tab`, or already in the target's tab) or
 * moved here (`right`, `below`, `here`; its old pane closes as `closeLeaf` does), or with `keep`
 * opened here as well.
 * `right` and `below` on an empty target pane fill it. A new tab goes at the end, and the plain
 * tab seen longest ago closes when that makes 13. The tab it lands in gets `at`.
 */
export function openContent(
  layout: TabLayout,
  content: string,
  mode: OpenMode,
  at: number,
  opts: OpenOptions = {},
): OpResult {
  if (!isContentId(content)) return refuse(layout, "bad-content");
  const tab = opts.target ? tabOf(layout, opts.target.tabId) : null;
  const leaf = tab && opts.target ? findLeaf(tab.root, opts.target.leafId) : null;
  if (mode === "tab" || !tab || !leaf) return openAsTab(layout, content, at, opts);
  const zone: DropZone = mode === "here" ? "center" : mode === "right" ? "right" : "bottom";
  return placeInTab(layout, content, tab, leaf, zone, at, opts);
}

/**
 * Puts `content` in the tab `tab` at the pane `leaf`, the one place `openContent` and
 * `dropContent` share. Already in the tab: focused, nothing else changes. Else (unless `keep`) its
 * old pane closes. The centre, or any zone on an empty pane, fills the pane; an edge splits it
 * there, under the cap and room guards. A refused split leaves the layout as it was, the old pane
 * included.
 */
function placeInTab(
  layout: TabLayout,
  content: string,
  tab: LayoutTab,
  leaf: PaneLeaf,
  zone: DropZone,
  at: number,
  opts: OpenOptions,
): OpResult {
  const here = leavesOf(tab.root).find((l) => l.c === content);
  if (here) return ok(touch(layout, tab.id, here.id, at));
  const found = whereIs(layout, content);
  const away = found && !opts.keep ? closeLeaf(layout, found.tab.id, found.leaf.id) : layout;
  if (zone === "center" || leaf.c === null) {
    const filled: PaneLeaf = { ...leaf, c: content };
    const fill = (t: LayoutTab) => ({
      ...t,
      root: mapAt(t.root, pathOf(t.root, leaf.id)!, () => filled),
      focus: leaf.id,
      at,
    });
    return ok(withTab(away, tab.id, fill));
  }
  const refused = splitRefusal(tab, leaf.id, dirOf(zone), opts);
  if (refused) return refuse(layout, refused);
  const added: PaneLeaf = {
    t: "leaf",
    id: fresh(layout, (opts.ids ?? randomIds).leaf),
    c: content,
  };
  return ok(
    withTab(away, tab.id, (t) => ({
      ...insertBeside(t, leaf.id, zone, added),
      focus: added.id,
      at,
    })),
  );
}

/**
 * Drops a content from a sidebar (an agent's chat, a file) on the pane `target`. The centre fills
 * an empty pane and replaces a filled pane of a group; an edge splits the pane there. The centre
 * of the only pane of a plain tab does nothing (the same layout object comes back): there is
 * nothing to replace without losing the tab's content. The refusals and the keep rule are those
 * of `openContent`; a target that is gone opens the content as a tab of its own. Dropping on the
 * empty stage (no pane) is the caller's `openContent(..., "tab")`.
 */
export function dropContent(
  layout: TabLayout,
  content: string,
  target: Place,
  zone: DropZone,
  at: number,
  opts: OpenOptions = {},
): OpResult {
  if (!isContentId(content)) return refuse(layout, "bad-content");
  const tab = tabOf(layout, target.tabId);
  const leaf = tab ? findLeaf(tab.root, target.leafId) : null;
  if (!tab || !leaf) return openAsTab(layout, content, at, opts);
  if (zone === "center" && !isGroup(tab) && leaf.c !== null) return ok(layout);
  return placeInTab(layout, content, tab, leaf, zone, at, opts);
}

function openAsTab(layout: TabLayout, content: string, at: number, opts: OpOptions): OpResult {
  const found = whereIs(layout, content);
  if (found) return ok(touch(layout, found.tab.id, found.leaf.id, at));
  const ids = opts.ids ?? randomIds;
  const leaf: PaneLeaf = { t: "leaf", id: fresh(layout, ids.leaf), c: content };
  const tab: LayoutTab = { id: fresh(layout, ids.tab), at, root: leaf, focus: leaf.id, name: null };
  const next = evict({ ...layout, tabs: [...layout.tabs, tab] }, tab.id);
  return next.refused ? refuse(layout, next.refused) : next;
}

/** Closes a tab that ended as one empty pane (a plain tab is never empty). */
function settle(layout: TabLayout, tabId: string): TabLayout {
  const tab = tabOf(layout, tabId);
  return tab && !isGroup(tab) && focusLeaf(tab)?.c == null ? closeTab(layout, tabId) : layout;
}

/** Puts `by` where `leafId` is, in one tab. */
const put = (tab: LayoutTab, leafId: string, by: PaneLeaf): LayoutTab => ({
  ...tab,
  root: mapAt(tab.root, pathOf(tab.root, leafId)!, () => by),
});

/** The centre of a drop: the two panes trade places, each keeping its content and id. */
function swapAcross(layout: TabLayout, from: Place, to: Place): TabLayout {
  const st = tabOf(layout, from.tabId)!;
  const tt = tabOf(layout, to.tabId)!;
  const sl = findLeaf(st.root, from.leafId)!;
  const tl = findLeaf(tt.root, to.leafId)!;
  if (st === tt)
    return withTab(layout, tt.id, (t) => ({ ...swapLeaves(t, sl.id, tl.id), focus: sl.id }));
  let out = withTab(layout, st.id, (t) => ({
    ...put(t, sl.id, tl),
    focus: t.focus === sl.id ? tl.id : t.focus,
  }));
  out = withTab(out, tt.id, (t) => ({ ...put(t, tl.id, sl), focus: sl.id }));
  // A pane emptied by the trade in a group closes (the content moved into the empty pane).
  if (tl.c === null && isGroup(tabOf(out, st.id)!)) out = closeLeaf(out, st.id, tl.id);
  return settle(settle(out, st.id), tt.id);
}

/**
 * A drop of a dragged plain tab or pane on the pane `target`. An edge moves the dragged pane there
 * (it takes half of the target's place, as `insertBeside`); the centre swaps the two. A group's tab
 * cannot go into a group (`group-in-group`). The moved pane keeps its id and becomes its new tab's
 * focus; the tab it left closes the pane as `closeLeaf` does. A move inside one tab keeps the name.
 * A pane dropped on itself changes nothing (the same layout). A pane dropped on an edge that puts
 * it back on the spot it holds changes only the focus: the same layout when it was focused
 * already, else a new one with the focus on it.
 */
export function dropLeaf(
  layout: TabLayout,
  source: DragSource,
  target: Place,
  zone: DropZone,
  opts: OpOptions = {},
): OpResult {
  const st = tabOf(layout, source.tabId);
  const tt = tabOf(layout, target.tabId);
  if (!st || !tt) return ok(layout);
  if (source.leafId === undefined && isGroup(st)) return refuse(layout, "group-in-group");
  const sl = source.leafId === undefined ? leavesOf(st.root)[0]! : findLeaf(st.root, source.leafId);
  const tl = findLeaf(tt.root, target.leafId);
  if (!sl || !tl || sl.id === tl.id) return ok(layout);
  if (twiceAfterMove(st, tt, sl, tl, zone)) return refuse(layout, "already-in-group");
  if (zone === "center") return ok(swapAcross(layout, { tabId: st.id, leafId: sl.id }, target));
  const dir = dirOf(zone);
  if (st === tt) {
    // Measured on the tab without the moved pane: taking it away can make room.
    const without = removeLeaf(tt, sl.id);
    if (!canHalve(without, tl.id, dir) || (opts.roomFor && !opts.roomFor(without, tl.id, dir))) {
      return refuse(layout, "no-room");
    }
    const moved = { ...insertBeside(without, tl.id, zone, sl), focus: sl.id, name: tt.name };
    // The tab comes out equal to what it was (the pane put back on the spot it held, already
    // focused): keep the same object. A drop that only moves the focus is a change.
    return ok(sameTab(moved, tt) ? layout : withTab(layout, tt.id, () => moved));
  }
  const refused = splitRefusal(tt, tl.id, dir, opts);
  if (refused) return refuse(layout, refused);
  const out = closeLeaf(layout, st.id, sl.id);
  return ok(withTab(out, tt.id, (t) => ({ ...insertBeside(t, tl.id, zone, sl), focus: sl.id })));
}

/**
 * A group as plain tabs: one per pane holding a content, in reading order, in the group's place.
 * The tab of the focus pane (else the first) keeps the group's id; each keeps its pane and the
 * group's `at`. Over 12 tabs, plain tabs seen longest ago close (never these); with nothing to
 * close it refuses. A group of empty panes just closes; a plain tab is left as it is.
 */
export function ungroup(layout: TabLayout, tabId: string, ids: IdSource = randomIds): OpResult {
  const at = layout.tabs.findIndex((t) => t.id === tabId);
  const group = layout.tabs[at];
  if (!group || !isGroup(group)) return ok(layout);
  const filled = leavesOf(group.root).filter((l) => l.c !== null);
  if (filled.length === 0) return ok(closeTab(layout, tabId));
  const keeper = filled.find((l) => l.id === group.focus) ?? filled[0]!;
  const tabs: LayoutTab[] = [];
  for (const leaf of filled) {
    const id =
      leaf === keeper ? group.id : fresh({ ...layout, tabs: [...layout.tabs, ...tabs] }, ids.tab);
    tabs.push({ id, at: group.at, root: leaf, focus: leaf.id, name: null });
  }
  const next = [...layout.tabs];
  next.splice(at, 1, ...tabs);
  const out = evict(
    { ...layout, tabs: next },
    tabs.map((t) => t.id),
  );
  return out.refused ? refuse(layout, out.refused) : out;
}

/* ---- zoom (per device, never in the document) ---- */

/** The zoomed pane after a change: kept only while it is a pane of a group. */
export function keptZoom(tab: LayoutTab | null, zoomed: string | null): string | null {
  return tab && zoomed !== null && isGroup(tab) && findLeaf(tab.root, zoomed) ? zoomed : null;
}

/** Alt+F: zooms `leafId` (default the focus pane) of a group, or shows all when it is zoomed. */
export function toggleZoom(
  tab: LayoutTab,
  zoomed: string | null,
  leafId: string = tab.focus,
): string | null {
  if (keptZoom(tab, zoomed) !== null) return null;
  return keptZoom(tab, leafId);
}
