import { MAX_PANES, MAX_TABS, tabLayoutSchema } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import { resolveArrival, tabsUrl, urlOfContent } from "../src/layout/panes/address";
import { layoutRects, neighbour, roomOn } from "../src/layout/panes/geometry";
import {
  closeAllTabs,
  closeLeaf,
  closeOtherTabs,
  closeTab,
  dropContent,
  dropLeaf,
  evict,
  moveTab,
  openContent,
  prune,
  renameGroup,
  reorderTabs,
  resize,
  splitEmpty,
  swapLeaves,
  touch,
  ungroup,
  type DropZone,
  type OpenMode,
  type OpResult,
} from "../src/layout/panes/ops";
import {
  EMPTY_LAYOUT,
  leavesOf,
  normaliseLayout,
  pathOf,
  withTab,
  type IdSource,
  type PaneNode,
  type TabLayout,
} from "../src/layout/panes/tree";
import { chat, rng } from "./panes-helpers";

/**
 * Random sequences of every op (seeded, so a failure repeats with its seed), checking after each
 * step that the document is one the server accepts (section 2.2: at most 12 tabs and 8 panes per
 * tab, focus a leaf, a content once per tab, ids unique, names and sizes in bounds), that the
 * client's own form holds (sizes sum to 1 at 4 decimals; `normaliseLayout` leaves it as it is),
 * that a refusal changes nothing, and that an op changing nothing returns the same object.
 */

const WS = "7c9d0e1f-0000-4000-8000-00000000b001";
const CONTENTS = [
  ...Array.from({ length: 12 }, (_, i) => chat(i + 1)),
  ...Array.from({ length: 6 }, (_, i) => `file:${WS}:src/f${i}.ts`),
  "space:shared/notes.md",
  "space:shared/INDEX.md",
];
/** Ids the document cannot hold: refused as `bad-content`. */
const BAD_CONTENTS = ["", "x".repeat(1025), "a\u0000b"];
const ZONES: DropZone[] = ["left", "right", "top", "bottom", "center"];
const MODES: OpenMode[] = ["tab", "right", "below", "here"];
const STAGES = [undefined, { w: 1280, h: 800 }, { w: 2560, h: 1440 }, { w: 700, h: 500 }];

function counterIds(): IdSource {
  let n = 0;
  return {
    leaf: () => `p_${String(++n).padStart(6, "0")}`,
    tab: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  };
}

interface World {
  pick: <T>(xs: readonly T[]) => T;
  int: (n: number) => number;
  ids: IdSource;
  at: () => number;
  /** `keep` on an open (#799), from a stream of its own so the other draws stay as they were. */
  keep: () => boolean;
}

function anyPlace(w: World, layout: TabLayout) {
  if (layout.tabs.length === 0) return null;
  const tab = w.pick(layout.tabs);
  return { tab, leafId: w.pick(leavesOf(tab.root)).id };
}

/** Every split's path in a tree. */
function splitPaths(node: PaneNode, path: number[] = []): number[][] {
  if (node.t === "leaf") return [];
  return [path, ...node.kids.flatMap((k, i) => splitPaths(k, [...path, i]))];
}

type Step = (w: World, layout: TabLayout) => { name: string; out: TabLayout | OpResult };

const STEPS: [number, Step][] = [
  [
    6,
    (w, l) => {
      const p = anyPlace(w, l);
      const mode = w.pick(MODES);
      const stage = w.pick(STAGES);
      const target = p && w.int(5) > 0 ? { tabId: p.tab.id, leafId: p.leafId } : null;
      // keep (#799's picker): a content may then be open in several tabs, once in each.
      const keep = w.keep();
      return {
        name: `open ${mode}${keep ? " keep" : ""}`,
        out: openContent(
          l,
          w.int(40) === 0 ? w.pick(BAD_CONTENTS) : w.pick(CONTENTS),
          mode,
          w.at(),
          { ids: w.ids, target, roomFor: stage && roomOn(stage), keep },
        ),
      };
    },
  ],
  [
    3,
    (w, l) => {
      const p = anyPlace(w, l);
      const stage = w.pick(STAGES);
      if (!p) return { name: "split (none)", out: l };
      return {
        name: "split",
        out: splitEmpty(l, p.tab.id, p.leafId, w.pick(["row", "col"] as const), {
          ids: w.ids,
          roomFor: stage && roomOn(stage),
        }),
      };
    },
  ],
  [
    3,
    (w, l) => {
      const p = anyPlace(w, l);
      return { name: "close pane", out: p ? closeLeaf(l, p.tab.id, p.leafId) : l };
    },
  ],
  [1, (w, l) => ({ name: "close tab", out: l.tabs.length ? closeTab(l, w.pick(l.tabs).id) : l })],
  [
    1,
    (w, l) => ({
      name: "close others",
      out: w.int(4) === 0 && l.tabs.length ? closeOtherTabs(l, w.pick(l.tabs).id) : l,
    }),
  ],
  [1, (w, l) => ({ name: "close all", out: w.int(10) === 0 ? closeAllTabs(l) : l })],
  [
    4,
    (w, l) => {
      const a = anyPlace(w, l);
      const b = anyPlace(w, l);
      if (!a || !b) return { name: "drop (none)", out: l };
      const source = w.int(2) ? { tabId: a.tab.id } : { tabId: a.tab.id, leafId: a.leafId };
      const stage = w.pick(STAGES);
      return {
        name: `drop ${JSON.stringify(source)}`,
        out: dropLeaf(l, source, { tabId: b.tab.id, leafId: b.leafId }, w.pick(ZONES), {
          roomFor: stage && roomOn(stage),
        }),
      };
    },
  ],
  [
    2,
    (w, l) => {
      const p = anyPlace(w, l);
      if (!p) return { name: "swap (none)", out: l };
      const other = w.pick(leavesOf(p.tab.root)).id;
      return { name: "swap", out: withTab(l, p.tab.id, (t) => swapLeaves(t, p.leafId, other)) };
    },
  ],
  [
    2,
    (w, l) => {
      const p = anyPlace(w, l);
      if (!p) return { name: "neighbour", out: l };
      const to = neighbour(
        layoutRects(p.tab.root),
        p.leafId,
        w.pick(["left", "right", "up", "down"] as const),
      );
      return { name: "focus neighbour", out: to ? touch(l, p.tab.id, to, w.at()) : l };
    },
  ],
  [
    2,
    (w, l) => {
      const p = anyPlace(w, l);
      const paths = p ? splitPaths(p.tab.root) : [];
      if (!p || paths.length === 0) return { name: "resize (none)", out: l };
      const path = w.pick(paths);
      const share = w.pick([
        0,
        0.0001,
        0.1,
        0.3333,
        0.5,
        0.75,
        0.9999,
        1,
        Number.NaN,
        w.int(10_000) / 10_000,
      ]);
      return {
        name: "resize",
        out: withTab(l, p.tab.id, (t) => resize(t, path, w.int(8) - 1, share)),
      };
    },
  ],
  [
    1,
    (w, l) => {
      const p = anyPlace(w, l);
      const name = w.pick([null, "", "  Tabs refactor  ", "x".repeat(60), "Ayan 😀 Vero", "a\nb"]);
      return { name: "rename", out: p ? withTab(l, p.tab.id, (t) => renameGroup(t, name)) : l };
    },
  ],
  // Twelve tabs, each a group (an empty pane beside its focus): the next new tab has nothing to evict.
  [
    1,
    (w, l) => {
      let out = l;
      for (const c of CONTENTS) {
        if (out.tabs.length >= MAX_TABS) break;
        out = openContent(out, c, "tab", w.at(), { ids: w.ids }).layout;
      }
      out = out.tabs.reduce(
        (acc, t) => splitEmpty(acc, t.id, t.focus, "col", { ids: w.ids }).layout,
        out,
      );
      return { name: "crowd", out };
    },
  ],
  [
    1,
    (w, l) => ({ name: "ungroup", out: l.tabs.length ? ungroup(l, w.pick(l.tabs).id, w.ids) : l }),
  ],
  [1, (w, l) => ({ name: "prune", out: prune(l, [w.pick(CONTENTS), w.pick(CONTENTS)]) })],
  [1, (w, l) => ({ name: "move", out: moveTab(l, w.int(14) - 1, w.int(14) - 1) })],
  [
    1,
    (w, l) => {
      const ids = l.tabs.map((t) => t.id).filter(() => w.int(3) > 0);
      for (let i = ids.length - 1; i > 0; i--) {
        const j = w.int(i + 1);
        [ids[i], ids[j]] = [ids[j]!, ids[i]!];
      }
      return { name: "reorder", out: reorderTabs(l, ids) };
    },
  ],
  [1, (w, l) => ({ name: "evict", out: evict(l, l.tabs.length ? w.pick(l.tabs).id : "x") })],
  [
    3,
    (w, l) => {
      const p = anyPlace(w, l);
      const path = w.int(4) === 0 && p ? tabsUrl(p.tab.id) : urlOfContent(w.pick(CONTENTS));
      const a = resolveArrival(l, path, p && w.int(2) ? p.tab.id : null, w.at(), w.ids);
      return { name: `arrive ${path}`, out: a.kind === "stage" ? a.layout : l };
    },
  ],
];

/** The same steps, and sidebar drops (`dropContent`) among them. */
const DROP_STEPS: [number, Step][] = [
  ...STEPS,
  [
    4,
    (w, l) => {
      const p = anyPlace(w, l);
      const stage = w.pick(STAGES);
      const zone = w.pick(ZONES);
      const keep = w.keep();
      if (!p) return { name: "drop (none)", out: l };
      return {
        name: `drop ${zone}${keep ? " keep" : ""}`,
        out: dropContent(
          l,
          w.int(40) === 0 ? w.pick(BAD_CONTENTS) : w.pick(CONTENTS),
          { tabId: p.tab.id, leafId: p.leafId },
          zone,
          w.at(),
          { ids: w.ids, roomFor: stage && roomOn(stage), keep },
        ),
      };
    },
  ],
];

const sum = (table: [number, Step][]) => table.reduce((n, [weight]) => n + weight, 0);
const TOTAL = sum(STEPS);

function checkForm(layout: TabLayout, where: string): void {
  const parsed = tabLayoutSchema.safeParse(layout);
  if (!parsed.success)
    throw new Error(`${where}: ${JSON.stringify(parsed.error.issues)}\n${JSON.stringify(layout)}`);
  expect(layout.tabs.length, where).toBeLessThanOrEqual(MAX_TABS);
  for (const tab of layout.tabs) {
    const leaves = leavesOf(tab.root);
    expect(leaves.length, where).toBeLessThanOrEqual(MAX_PANES);
    expect(pathOf(tab.root, tab.focus), where).not.toBeNull();
    for (const p of splitPaths(tab.root)) {
      let node: PaneNode = tab.root;
      for (const i of p) node = (node as { kids: PaneNode[] }).kids[i]!;
      const units = (node as { sizes: number[] }).sizes.map((s) => Math.round(s * 10_000));
      expect(
        units.reduce((a, b) => a + b, 0),
        where,
      ).toBe(10_000);
      expect(Math.min(...units), where).toBeGreaterThanOrEqual(1);
    }
  }
  // A content is open once per tab (#799): several tabs may hold it.
  for (const t of layout.tabs) {
    const contents = leavesOf(t.root).flatMap((l) => (l.c === null ? [] : [l.c]));
    expect(new Set(contents).size, where).toBe(contents.length);
  }
  expect(normaliseLayout(layout), `${where}: not in normal form`).toBe(layout);
}

/** What the runs reached, so the test shows it went where the limits are. */
const reached = {
  drops: 0,
  droppedRefused: 0,
  refused: new Set<string>(),
  maxPanes: 0,
  maxTabs: 0,
  groups: 0,
  emptyPanes: 0,
};

function run(seed: number, steps: number, table: [number, Step][] = STEPS): void {
  const random = rng(seed);
  const keepRandom = rng(seed + 1_000_000);
  let clock = 1_000;
  const w: World = {
    pick: (xs) => xs[Math.floor(random() * xs.length)]!,
    int: (n) => Math.floor(random() * n),
    ids: counterIds(),
    at: () => (clock += 1 + Math.floor(random() * 3)),
    keep: () => keepRandom() < 0.5,
  };
  let layout: TabLayout = EMPTY_LAYOUT;
  for (let i = 0; i < steps; i++) {
    let roll = w.int(sum(table));
    const step = table.find(([weight]) => (roll -= weight) < 0)![1];
    const before = layout;
    const snapshot = JSON.stringify(before);
    const { name, out } = step(w, before);
    const result: OpResult = "refused" in out ? out : { layout: out, refused: null };
    const where = `seed ${seed}, step ${i} (${name})`;
    // ops never change what they were given
    expect(JSON.stringify(before), `${where}: input mutated`).toBe(snapshot);
    if (result.refused)
      expect(result.layout, `${where}: a refusal changed the layout`).toBe(before);
    if (JSON.stringify(result.layout) === snapshot) {
      expect(result.layout, `${where}: an op that changed nothing made a new object`).toBe(before);
    }
    checkForm(result.layout, where);
    if (result.refused) reached.refused.add(result.refused);
    if (name.startsWith("drop")) {
      if (result.refused) reached.droppedRefused++;
      else if (result.layout !== before) reached.drops++;
    }
    reached.maxTabs = Math.max(reached.maxTabs, result.layout.tabs.length);
    for (const tab of result.layout.tabs) {
      const leaves = leavesOf(tab.root);
      reached.maxPanes = Math.max(reached.maxPanes, leaves.length);
      if (leaves.length > 1) reached.groups++;
      reached.emptyPanes += leaves.filter((l) => l.c === null).length;
    }
    layout = result.layout;
  }
}

describe("layout invariants over random op sequences", () => {
  it("hold after every step (150 sequences of 60 steps)", () => {
    for (let seed = 1; seed <= 150; seed++) run(seed, 60);
    expect([...reached.refused].sort()).toEqual([
      "already-in-group",
      "bad-content",
      "cap",
      "group-in-group",
      "no-room",
      "nothing-to-evict",
    ]);
    expect(reached.maxPanes).toBe(MAX_PANES);
    expect(reached.maxTabs).toBe(MAX_TABS);
    expect(reached.groups).toBeGreaterThan(0);
    expect(reached.emptyPanes).toBeGreaterThan(0);
  });

  it("hold after every step with sidebar drops among the ops", () => {
    reached.drops = 0;
    reached.droppedRefused = 0;
    for (let seed = 1; seed <= 150; seed++) run(seed, 60, DROP_STEPS);
    // the drops changed layouts and were refused too, so the checks above covered both
    expect(reached.drops).toBeGreaterThan(100);
    expect(reached.droppedRefused).toBeGreaterThan(10);
  });

  it("normaliseLayout repairs randomly broken documents into valid, normal ones", () => {
    const random = rng(7);
    const keepRandom = rng(8);
    const mutate = (x: unknown, depth = 0): unknown => {
      if (depth > 12 || random() < 0.05)
        return [null, 1, "x", [], {}, -1, 1e300, Number.NaN][Math.floor(random() * 8)];
      if (Array.isArray(x)) {
        const out = x.map((v) => mutate(v, depth + 1));
        if (random() < 0.1) out.push(mutate(x[0], depth + 1));
        if (random() < 0.1) out.splice(0, 1);
        return out;
      }
      if (x && typeof x === "object") {
        return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, mutate(v, depth + 1)]));
      }
      return x;
    };
    for (let seed = 1; seed <= 150; seed++) {
      let layout: TabLayout = EMPTY_LAYOUT;
      const w: World = {
        pick: (xs) => xs[Math.floor(random() * xs.length)]!,
        int: (n) => Math.floor(random() * n),
        ids: counterIds(),
        at: () => Math.floor(random() * 1e6),
        keep: () => keepRandom() < 0.5,
      };
      for (let i = 0; i < 40; i++) {
        let roll = w.int(TOTAL);
        const out = STEPS.find(([weight]) => (roll -= weight) < 0)![1](w, layout).out;
        layout = "refused" in out ? out.layout : out;
      }
      const broken = mutate(JSON.parse(JSON.stringify(layout)));
      const fixed = normaliseLayout(broken);
      checkForm(fixed, `repair seed ${seed}`);
      expect(normaliseLayout(JSON.parse(JSON.stringify(fixed)))).toEqual(fixed);
    }
  });
});
