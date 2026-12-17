import {
  MAX_CONTENT_ID,
  MAX_GROUP_NAME,
  MAX_PANES,
  MAX_TABS,
  TAB_LAYOUT_VERSION,
  tabLayoutSchema,
  type LayoutTab,
  type PaneDir,
  type PaneLeaf,
  type PaneNode,
  type PaneSplit,
  type TabLayout,
} from "@polvo/shared";

/**
 * The layout document as data (docs/plans/multiplexing-blueprint.md, sections 2.2 and 2.3): reading
 * the tree, repairing a stored document, and moving the v1 tab list over. No React and no DOM:
 * every function here is plain data in, plain data out.
 */

export type { LayoutTab, PaneDir, PaneLeaf, PaneNode, PaneSplit, TabLayout };

/** A pane, by its tab and its leaf. */
export interface Place {
  tabId: string;
  leafId: string;
}

/** New ids for leaves and tabs. Tests pass their own; the app uses `randomIds`. */
export interface IdSource {
  /** A pane id: 8 to 36 characters of [A-Za-z0-9_-], unique in the document. */
  leaf: () => string;
  /** A tab id: a lowercase uuid. */
  tab: () => string;
}

export const randomIds: IdSource = {
  leaf: () => crypto.randomUUID(),
  tab: () => crypto.randomUUID(),
};

export const EMPTY_LAYOUT: TabLayout = Object.freeze({
  v: TAB_LAYOUT_VERSION,
  tabs: Object.freeze([]) as unknown as LayoutTab[],
});

/** Leaves in reading order: depth-first, the order of phone pairs and "pane 2 of 3". */
export function leavesOf(node: PaneNode): PaneLeaf[] {
  return node.t === "leaf" ? [node] : node.kids.flatMap(leavesOf);
}

export function findLeaf(root: PaneNode, id: string): PaneLeaf | null {
  if (root.t === "leaf") return root.id === id ? root : null;
  for (const kid of root.kids) {
    const hit = findLeaf(kid, id);
    if (hit) return hit;
  }
  return null;
}

/**
 * Where a content is open: the first of its places in document order. A content is open once per
 * tab, and several tabs (groups) may hold it (#799): `placesOf` lists them all.
 */
export function whereIs(
  layout: TabLayout,
  content: string,
): { tab: LayoutTab; leaf: PaneLeaf } | null {
  for (const tab of layout.tabs) {
    for (const leaf of leavesOf(tab.root)) if (leaf.c === content) return { tab, leaf };
  }
  return null;
}

/** Every place a content is open, in document order: at most one per tab. */
export function placesOf(layout: TabLayout, content: string): Place[] {
  const out: Place[] = [];
  for (const tab of layout.tabs) {
    const leaf = leavesOf(tab.root).find((l) => l.c === content);
    if (leaf) out.push({ tabId: tab.id, leafId: leaf.id });
  }
  return out;
}

/** More than one pane. */
export const isGroup = (tab: LayoutTab): boolean => tab.root.t === "split";

export const tabOf = (layout: TabLayout, tabId: string): LayoutTab | null =>
  layout.tabs.find((t) => t.id === tabId) ?? null;

/** The focus pane of a tab (always a leaf of it in a valid document). */
export const focusLeaf = (tab: LayoutTab): PaneLeaf | null => findLeaf(tab.root, tab.focus);

/** The path of child indexes from the root to a node holding `leafId`; null when absent. */
export function pathOf(root: PaneNode, leafId: string): number[] | null {
  if (root.t === "leaf") return root.id === leafId ? [] : null;
  for (let i = 0; i < root.kids.length; i++) {
    const rest = pathOf(root.kids[i]!, leafId);
    if (rest) return [i, ...rest];
  }
  return null;
}

/** The node at a path of child indexes, or null when the path leaves the tree. */
export function nodeAt(root: PaneNode, path: readonly number[]): PaneNode | null {
  let node: PaneNode = root;
  for (const i of path) {
    if (node.t !== "split") return null;
    const kid: PaneNode | undefined = node.kids[i];
    if (!kid) return null;
    node = kid;
  }
  return node;
}

/** The same tree: same shape, ids, contents and sizes. */
export function sameNode(a: PaneNode, b: PaneNode): boolean {
  if (a === b) return true;
  if (a.t === "leaf") return b.t === "leaf" && a.id === b.id && a.c === b.c;
  if (b.t === "leaf") return false;
  return (
    a.dir === b.dir &&
    a.kids.length === b.kids.length &&
    a.sizes.length === b.sizes.length &&
    a.sizes.every((s, i) => s === b.sizes[i]) &&
    a.kids.every((k, i) => sameNode(k, b.kids[i]!))
  );
}

/** The same tab in every field. */
export const sameTab = (a: LayoutTab, b: LayoutTab): boolean =>
  a === b ||
  (a.id === b.id &&
    a.at === b.at &&
    a.focus === b.focus &&
    a.name === b.name &&
    sameNode(a.root, b.root));

/** Replaces the tab `tabId` with `fn(tab)`. The same layout when the tab is missing or unchanged. */
export function withTab(
  layout: TabLayout,
  tabId: string,
  fn: (tab: LayoutTab) => LayoutTab,
): TabLayout {
  const at = layout.tabs.findIndex((t) => t.id === tabId);
  if (at < 0) return layout;
  const before = layout.tabs[at]!;
  const after = fn(before);
  if (after === before) return layout;
  const tabs = [...layout.tabs];
  tabs[at] = after;
  return { ...layout, tabs };
}

/* ---- sizes ---- */

/** Sizes are written in ten-thousandths, summing to exactly 10 000 of them. */
const UNITS = 10_000;

/**
 * Weights as shares that sum to 1 at 4 decimals, none under 0.0001. A weight that is not finite
 * or not above 0 counts as an even share. Shares already in that form come back as the same array
 * (so `normaliseLayout` of a normal document changes nothing).
 */
export function sharesOf(sizes: readonly number[]): number[] {
  const n = sizes.length;
  if (n === 0) return sizes as number[];
  if (isShares(sizes)) return sizes as number[];
  const weights = sizes.map((s) => (Number.isFinite(s) && s > 0 ? s : NaN));
  const known = weights.filter((w) => !Number.isNaN(w));
  const total = known.reduce((a, b) => a + b, 0);
  // An unknown weight takes the mean of the known ones (all unknown: all even).
  const fill = known.length > 0 && Number.isFinite(total) ? total / known.length : 1;
  const filled = weights.map((w) => (Number.isNaN(w) ? fill : w));
  const sum = filled.reduce((a, b) => a + b, 0);
  const units = filled.map((w) =>
    Math.max(1, Math.round(Number.isFinite(sum) && sum > 0 ? (w / sum) * UNITS : UNITS / n)),
  );
  // Rounding leaves a few units over or short: the largest share takes them.
  let largest = 0;
  units.forEach((u, i) => {
    if (u > units[largest]!) largest = i;
  });
  units[largest]! += UNITS - units.reduce((a, b) => a + b, 0);
  return units.map((u) => u / UNITS);
}

/** Whole ten-thousandths, each at least one, summing to 10 000. */
function isShares(sizes: readonly number[]): boolean {
  let units = 0;
  for (const s of sizes) {
    const u = Math.round(s * UNITS);
    if (!Number.isFinite(s) || u < 1 || Math.abs(s * UNITS - u) > 1e-6) return false;
    units += u;
  }
  return units === UNITS;
}

/* ---- repairing a stored document ---- */

/** As the shared schema: no control characters, no lone surrogate. */
const CLEAN = /^[^\p{Cc}\p{Cs}]*$/u;
const LEAF_ID = /^[A-Za-z0-9_-]{8,36}$/;
/**
 * How many nodes a repair reads in one tab before it gives the tab up. A valid tree has at most
 * 15 (8 leaves, 7 splits); a stored document is read further so it can be repaired, but a shared
 * subtree or a cycle (an object graph, not JSON) would otherwise be visited without end.
 */
const MAX_READ_NODES = 200;
/** How many tab entries a repair reads: four times what a document may hold. */
const MAX_READ_TABS = MAX_TABS * 4;

/** A content id the schema accepts. */
export const isContentId = (c: unknown): c is string =>
  typeof c === "string" && c.length >= 1 && c.length <= MAX_CONTENT_ID && CLEAN.test(c);

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

const hasOnlyKeys = (x: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));

/** A typed group name trimmed and cut to 40 characters, or null when nothing is left. */
export function cleanName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  let out = "";
  for (const ch of name.trim()) {
    if (out.length + ch.length > MAX_GROUP_NAME) break;
    out += ch;
  }
  out = out.trim();
  return out.length > 0 && CLEAN.test(out) ? out : null;
}

/** What a repair has seen so far across the whole document, and the nodes left to read in a tab. */
interface Seen {
  leafIds: Set<string>;
  /** The contents of the tab being read: a content is open once per tab (#799). */
  contents: Set<string>;
  nodesLeft: number;
  /** Pane ids the tab being read added: taken back out if the tab is dropped. */
  added: string[];
}

function readLeaf(raw: Record<string, unknown>, seen: Seen): PaneLeaf | null {
  const { id, c } = raw;
  if (typeof id !== "string" || !LEAF_ID.test(id) || seen.leafIds.has(id)) return null;
  seen.leafIds.add(id);
  seen.added.push(id);
  if (c === null || !isContentId(c)) {
    return c === null && hasOnlyKeys(raw, ["t", "id", "c"])
      ? (raw as unknown as PaneLeaf)
      : { t: "leaf", id, c: null };
  }
  // The later duplicate of a content in one tab is dropped: once per tab.
  if (seen.contents.has(c)) return null;
  seen.contents.add(c);
  return hasOnlyKeys(raw, ["t", "id", "c"]) ? (raw as unknown as PaneLeaf) : { t: "leaf", id, c };
}

/**
 * A node repaired, or null when nothing of it is left. A split keeps its kids that survive, takes
 * the place of its only kid, and flattens a kid split of its own direction into itself, that
 * kid's sizes scaled into its share.
 */
function readNode(raw: unknown, seen: Seen): PaneNode | null {
  if (--seen.nodesLeft < 0 || !isRecord(raw)) return null;
  if (raw.t === "leaf") return readLeaf(raw, seen);
  if (raw.t !== "split" || (raw.dir !== "row" && raw.dir !== "col") || !Array.isArray(raw.kids)) {
    return null;
  }
  const dir = raw.dir;
  const rawKids: unknown[] = raw.kids;
  const rawSizes: unknown[] = Array.isArray(raw.sizes) ? raw.sizes : [];
  // More kids than a tab holds panes: the later ones are cut before any is read.
  const readKids = rawKids.length > MAX_PANES ? rawKids.slice(0, MAX_PANES) : rawKids;
  const weightsIn = sharesOf(
    readKids.map((_, i) => (typeof rawSizes[i] === "number" ? rawSizes[i] : NaN)),
  );
  const { kids, weights } = readKidsOf(readKids, weightsIn, dir, seen);
  if (kids.length === 0) return null;
  // The only kid takes the split's place; one that runs the parent's way is flattened there.
  if (kids.length === 1) return kids[0]!;
  const sizes = sharesOf(weights);
  const unchanged =
    hasOnlyKeys(raw, ["t", "dir", "kids", "sizes"]) &&
    kids.length === rawKids.length &&
    kids.every((k, i) => k === rawKids[i]) &&
    sizes.length === rawSizes.length &&
    sizes.every((s, i) => s === rawSizes[i]);
  return unchanged ? (raw as unknown as PaneSplit) : { t: "split", dir, kids, sizes };
}

/** A split's kids read in order, the ones that survive with their weights, same-way splits flattened. */
function readKidsOf(
  raw: readonly unknown[],
  weightsIn: readonly number[],
  dir: PaneDir,
  seen: Seen,
): { kids: PaneNode[]; weights: number[] } {
  const kids: PaneNode[] = [];
  const weights: number[] = [];
  raw.forEach((rawKid, i) => {
    const kid = readNode(rawKid, seen);
    if (!kid) return;
    if (kid.t === "split" && kid.dir === dir) {
      const inner = sharesOf(kid.sizes);
      kid.kids.forEach((k, j) => {
        kids.push(k);
        weights.push(inner[j]! * weightsIn[i]!);
      });
    } else {
      kids.push(kid);
      weights.push(weightsIn[i]!);
    }
  });
  return { kids, weights };
}

/**
 * A tab's tree repaired and cut to `MAX_PANES` leaves (the later ones in reading order go). Null
 * when nothing is left or the tree is larger than a repair reads (`MAX_READ_NODES`). Reads into
 * `seen`; the caller keeps what it added only if it keeps the tab.
 */
function readRoot(raw: unknown, seen: Seen): PaneNode | null {
  seen.nodesLeft = MAX_READ_NODES;
  let root = readNode(raw, seen);
  if (!root || seen.nodesLeft < 0) return null;
  // At most 8 kids per split and 200 nodes: a few passes at most, each over a small tree.
  for (let leaves = leavesOf(root); leaves.length > MAX_PANES; leaves = leavesOf(root)) {
    const last = leaves[leaves.length - 1]!;
    seen.leafIds.delete(last.id);
    if (last.c !== null) seen.contents.delete(last.c);
    root = dropLeafFromTree(root, last.id)!;
  }
  return root;
}

/**
 * The tree without the leaf `id`: a split left with one kid is replaced by it, and a kid split now
 * in its parent's direction is flattened into the parent, its sizes scaled into its share. Null
 * when the tree was that one leaf; the same root when the leaf is not in it.
 */
export function dropLeafFromTree(root: PaneNode, id: string): PaneNode | null {
  if (root.t === "leaf") return root.id === id ? null : root;
  const i = root.kids.findIndex((k) => findLeaf(k, id) !== null);
  if (i < 0) return root;
  const kid = dropLeafFromTree(root.kids[i]!, id);
  const kids = [...root.kids];
  const weights = [...root.sizes];
  if (kid === null) {
    kids.splice(i, 1);
    weights.splice(i, 1);
  } else if (kid.t === "split" && kid.dir === root.dir) {
    const inner = sharesOf(kid.sizes);
    const share = weights[i]!;
    kids.splice(i, 1, ...kid.kids);
    weights.splice(i, 1, ...inner.map((s) => s * share));
  } else {
    kids[i] = kid;
  }
  if (kids.length === 1) return kids[0]!;
  return { t: "split", dir: root.dir, kids, sizes: sharesOf(weights) };
}

/**
 * A tab repaired, or null when it cannot be: its id is not one the schema takes (it is not
 * re-made: a tab's id names it in the address), its tree is empty or too large, or one empty pane
 * is all that is left. Each rebuilt tab is checked with the shared schema on its own, so one bad
 * tab is dropped and the others are kept. Its panes count as seen only if it is kept.
 */
function readTab(raw: unknown, seen: Seen): LayoutTab | null {
  if (!isRecord(raw)) return null;
  const { id, at, focus, name } = raw;
  if (typeof id !== "string") return null;
  seen.added = [];
  seen.contents = new Set();
  const rebuilt = rebuildTab(raw, id, seen);
  if (!rebuilt) {
    // Dropped: what it added is free for later tabs (no copy of the sets: linear in the tabs).
    for (const leafId of seen.added) seen.leafIds.delete(leafId);
    return null;
  }
  const unchanged =
    hasOnlyKeys(raw, ["id", "at", "root", "focus", "name"]) &&
    rebuilt.at === at &&
    rebuilt.root === raw.root &&
    rebuilt.focus === focus &&
    rebuilt.name === name;
  return unchanged ? (raw as unknown as LayoutTab) : rebuilt;
}

/** The tab rebuilt from `raw`, or null when nothing valid is left of it. Reads into `seen`. */
function rebuildTab(raw: Record<string, unknown>, id: string, seen: Seen): LayoutTab | null {
  const { at, focus, name } = raw;
  const root = readRoot(raw.root, seen);
  if (!root) return null;
  const leaves = leavesOf(root);
  // A tab of one pane is a plain tab: it has a content and no name (invariant 6).
  if (leaves.length === 1 && leaves[0]!.c === null) return null;
  const tab: LayoutTab = {
    id,
    at: typeof at === "number" && at >= 0 && at <= Number.MAX_SAFE_INTEGER ? at : 0,
    root,
    focus: leaves.some((l) => l.id === focus) ? (focus as string) : leaves[0]!.id,
    name: leaves.length === 1 ? null : cleanName(name),
  };
  return tabLayoutSchema.safeParse({ v: TAB_LAYOUT_VERSION, tabs: [tab] }).success ? tab : null;
}

/** Over `MAX_TABS`: the plain tab seen longest ago goes, then the last group. */
function capTabs(tabs: LayoutTab[]): LayoutTab[] {
  const out = [...tabs];
  while (out.length > MAX_TABS) {
    let oldest = -1;
    out.forEach((t, i) => {
      if (!isGroup(t) && (oldest < 0 || t.at < out[oldest]!.at)) oldest = i;
    });
    out.splice(oldest < 0 ? out.length - 1 : oldest, 1);
  }
  return out;
}

/**
 * A document as read from storage or from the server, made valid (section 2.2's invariants). Never
 * throws: it collapses and flattens splits, evens out bad sizes and makes every split's sizes sum
 * to 1, drops the later duplicate of a content id in one tab, a later plain tab of a content that
 * has one, and the later duplicate of a pane or tab id, refocuses to the first
 * pane, drops the name of a plain tab, closes empty plain tabs and cuts to 12 tabs of 8 panes (it
 * reads only the first 48 tab entries). It says nothing about what it dropped: a caller that must
 * tell the owner compares the tab ids and contents going in and coming out. A
 * document it cannot read at all is the empty layout. A document already valid and normal comes
 * back as the same object.
 */
export function normaliseLayout(raw: unknown): TabLayout {
  try {
    if (!isRecord(raw) || raw.v !== TAB_LAYOUT_VERSION || !Array.isArray(raw.tabs)) {
      return EMPTY_LAYOUT;
    }
    const seen: Seen = {
      leafIds: new Set(),
      contents: new Set(),
      nodesLeft: 0,
      added: [],
    };
    const tabIds = new Set<string>();
    /** The contents of the plain tabs kept: a content has one plain tab at most. */
    const plainOf = new Set<string>();
    const read: LayoutTab[] = [];
    // A stored document holds 12 tabs; room for repairs, but entries past `MAX_READ_TABS` are not read.
    for (const rawTab of (raw.tabs as unknown[]).slice(0, MAX_READ_TABS)) {
      const id = isRecord(rawTab) ? rawTab.id : null;
      if (typeof id === "string" && tabIds.has(id)) continue;
      const tab = readTab(rawTab, seen);
      if (!tab) continue;
      const solo = tab.root.t === "leaf" ? tab.root.c : null;
      if (solo !== null && plainOf.has(solo)) {
        for (const leafId of seen.added) seen.leafIds.delete(leafId);
        continue;
      }
      if (solo !== null) plainOf.add(solo);
      tabIds.add(tab.id);
      read.push(tab);
    }
    const tabs = capTabs(read);
    const unchanged =
      hasOnlyKeys(raw, ["v", "tabs"]) &&
      tabs.length === raw.tabs.length &&
      tabs.every((t, i) => t === (raw.tabs as unknown[])[i]);
    const out: TabLayout = unchanged
      ? (raw as unknown as TabLayout)
      : { v: TAB_LAYOUT_VERSION, tabs };
    // A last resort, never reached by tabs each valid with unique tab ids, panes and contents:
    // what the server would refuse is never kept.
    return tabLayoutSchema.safeParse(out).success ? out : EMPTY_LAYOUT;
  } catch {
    // A document too strange to read (a getter that throws): start empty.
    return EMPTY_LAYOUT;
  }
}

/**
 * The v1 list (`polvo.tabs.v1.<spaceId>`: content ids with when each was last on screen) as plain
 * tabs, in order, each keeping its `at`. A bad or duplicate entry is dropped by `normaliseLayout`.
 */
export function migrateV1(
  tabs: readonly { id: string; at: number }[],
  ids: IdSource = randomIds,
): TabLayout {
  return normaliseLayout({
    v: TAB_LAYOUT_VERSION,
    tabs: tabs.map((t) => {
      const leaf = ids.leaf();
      return {
        id: ids.tab(),
        at: t.at,
        root: { t: "leaf", id: leaf, c: t.id },
        focus: leaf,
        name: null,
      };
    }),
  });
}
