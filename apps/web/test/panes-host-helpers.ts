import { TAB_LAYOUT_VERSION } from "@polvo/shared";

import type { LayoutTab, PaneLeaf, PaneNode, PaneSplit, TabLayout } from "../src/layout/panes/tree";

/** Small builders for layouts with groups, for the pane host's tests. */

/** A pane with a readable id: `leaf("a", c)` is `p_a00000a` (8 characters, as the schema asks). */
export const leaf = (name: string, c: string | null): PaneLeaf => ({
  t: "leaf",
  id: paneId(name),
  c,
});

export const paneId = (name: string) => `p_${name.padEnd(6, "0")}`;

export const row = (kids: PaneNode[], sizes = kids.map(() => 1 / kids.length)): PaneSplit => ({
  t: "split",
  dir: "row",
  kids,
  sizes: sizes.map((s) => Math.round(s * 10_000) / 10_000),
});

export const col = (kids: PaneNode[], sizes = kids.map(() => 1 / kids.length)): PaneSplit => ({
  ...row(kids, sizes),
  dir: "col",
});

const hex = (n: number) => n.toString(16).padStart(12, "0");

/** A tab of `root`, focused on the pane named `focus` (default the first). */
export function tabOf(
  n: number,
  root: PaneNode,
  opts: { focus?: string; name?: string | null; at?: number } = {},
): LayoutTab {
  const first = (node: PaneNode): PaneLeaf => (node.t === "leaf" ? node : first(node.kids[0]!));
  return {
    id: `0b0e5f6e-3c1d-4a53-9a55-${hex(n)}`,
    at: opts.at ?? n,
    root,
    focus: opts.focus === undefined ? first(root).id : paneId(opts.focus),
    name: opts.name ?? null,
  };
}

export const layoutOf = (...tabs: LayoutTab[]): TabLayout => ({ v: TAB_LAYOUT_VERSION, tabs });
