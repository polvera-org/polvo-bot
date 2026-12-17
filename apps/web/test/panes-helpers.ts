import { tabLayoutSchema } from "@polvo/shared";

import {
  sharesOf,
  type IdSource,
  type LayoutTab,
  type PaneDir,
  type PaneLeaf,
  type PaneNode,
  type TabLayout,
} from "../src/layout/panes/tree";

/** Builders for layout documents in tests. Pane ids are `p_<name>` padded to 8 characters. */

export const pid = (name: string) => `p_${name}`.padEnd(8, "0");
export const tid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** A chat content id (a uuid, as a thread id is). */
export const chat = (n: number) => `5b1c2d3e-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const L = (name: string, c: string | null = `c-${name}`): PaneLeaf => ({
  t: "leaf",
  id: pid(name),
  c,
});

export const S = (dir: PaneDir, kids: PaneNode[], sizes?: number[]): PaneNode => ({
  t: "split",
  dir,
  kids,
  sizes: sizes ?? sharesOf(kids.map(() => 1)),
});

export function T(
  n: number,
  root: PaneNode,
  opts: { focus?: string; name?: string | null; at?: number } = {},
): LayoutTab {
  const first = root.t === "leaf" ? root : firstLeaf(root);
  return {
    id: tid(n),
    at: opts.at ?? n,
    root,
    focus: opts.focus ? pid(opts.focus) : first.id,
    name: opts.name ?? null,
  };
}

function firstLeaf(n: PaneNode): PaneLeaf {
  return n.t === "leaf" ? n : firstLeaf(n.kids[0]!);
}

export const doc = (...tabs: LayoutTab[]): TabLayout => ({ v: 2, tabs });

/** A plain tab of one content. */
export const plain = (n: number, name: string, at = n) => T(n, L(name), { at });

/** Ids from counters: `p_n0001`…, tab uuids from 1000 on. */
export function counterIds(): IdSource {
  let leaf = 0;
  let tab = 1000;
  return {
    leaf: () => `p_n${String(++leaf).padStart(5, "0")}`,
    tab: () => tid(++tab),
  };
}

/** Fails with the schema's own words when a document breaks an invariant. */
export function expectValid(layout: TabLayout): void {
  const r = tabLayoutSchema.safeParse(layout);
  if (!r.success)
    throw new Error(`invalid layout: ${JSON.stringify(r.error.issues)}\n${JSON.stringify(layout)}`);
}

/** A tree written short: leaf ids by name, splits as `row(…)` / `col(…)` with sizes. */
export function shape(n: PaneNode): string {
  if (n.t === "leaf") return n.id.replace(/^p_/, "").replace(/0+$/, "") + (n.c === null ? "∅" : "");
  return `${n.dir}[${n.sizes.join(",")}](${n.kids.map(shape).join(" ")})`;
}

/** A seeded pseudo-random source (mulberry32), so property runs repeat. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
