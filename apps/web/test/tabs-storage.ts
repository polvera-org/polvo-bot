import { TAB_LAYOUT_VERSION } from "@polvo/shared";

import { leavesOf, type TabLayout } from "../src/layout/panes/tree";

/**
 * The open tabs as the browser keeps them (`polvo.tabs.v2.<spaceId>`, `layout/panes/store.ts`), for
 * tests that seed or read them: content ids in strip order, one plain tab each.
 */

export const v2Key = (spaceId: string) => `polvo.tabs.v2.${spaceId}`;
export const v1Key = (spaceId: string) => `polvo.tabs.v1.${spaceId}`;

/** The contents of the stored tabs, in strip order (the focus pane's of each). */
export function savedContents(spaceId: string, storage: Storage = localStorage): string[] {
  const raw = storage.getItem(v2Key(spaceId));
  if (!raw) return [];
  const { tabs } = JSON.parse(raw) as TabLayout;
  return tabs.map((t) => leavesOf(t.root).find((l) => l.id === t.focus)?.c ?? "");
}

/** The stored value, parsed. */
export function storedV2(
  spaceId: string,
  storage: Storage = localStorage,
): { v: number; rev: number | null; dirty: boolean; tabs: TabLayout["tabs"] } | null {
  const raw = storage.getItem(v2Key(spaceId));
  return raw ? (JSON.parse(raw) as ReturnType<typeof storedV2>) : null;
}

const hex = (n: number, width: number) => n.toString(16).padStart(width, "0");

/** A layout of plain tabs, one per content, `at` = their place. Ids are made from `seed`. */
export function plainLayout(contents: readonly string[], seed = 1): TabLayout {
  return {
    v: TAB_LAYOUT_VERSION,
    tabs: contents.map((c, i) => {
      const leaf = `leaf_${hex(seed, 4)}_${hex(i, 4)}`;
      return {
        id: `0b0e5f6e-3c1d-4a53-9a55-${hex(seed, 4)}${hex(i, 8)}`,
        at: i,
        root: { t: "leaf", id: leaf, c },
        focus: leaf,
        name: null,
      };
    }),
  };
}

/** Stores plain tabs for `contents` as the v2 cache. */
export function saveV2(
  spaceId: string,
  contents: readonly string[],
  opts: { rev?: number | null; dirty?: boolean; seed?: number; storage?: Storage } = {},
): void {
  const { tabs } = plainLayout(contents, opts.seed);
  (opts.storage ?? localStorage).setItem(
    v2Key(spaceId),
    JSON.stringify({ v: 2, rev: opts.rev ?? null, dirty: opts.dirty ?? false, tabs }),
  );
}

/** Stores the v1 list (what 0.5.4 kept) for `ids`, `at` = their place. */
export function saveV1(spaceId: string, ids: readonly string[], storage: Storage = localStorage) {
  storage.setItem(
    v1Key(spaceId),
    JSON.stringify({ v: 1, tabs: ids.map((id, at) => ({ id, at })) }),
  );
}

/** A `Storage` in memory: a second device's browser. */
export function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, String(v)),
  };
}

/** Stores `layout` as the v2 cache (groups and all). */
export function saveLayout(
  spaceId: string,
  layout: TabLayout,
  opts: { rev?: number | null; dirty?: boolean; storage?: Storage } = {},
): void {
  (opts.storage ?? localStorage).setItem(
    v2Key(spaceId),
    JSON.stringify({ v: 2, rev: opts.rev ?? null, dirty: opts.dirty ?? false, tabs: layout.tabs }),
  );
}

/** The stored layout, parsed (an empty one when nothing is stored). */
export function storedLayout(spaceId: string, storage: Storage = localStorage): TabLayout {
  return { v: TAB_LAYOUT_VERSION, tabs: storedV2(spaceId, storage)?.tabs ?? [] };
}
