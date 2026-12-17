import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { MAX_PANES, MAX_TABS } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import {
  cleanName,
  dropLeafFromTree,
  EMPTY_LAYOUT,
  findLeaf,
  isContentId,
  isGroup,
  leavesOf,
  migrateV1,
  nodeAt,
  normaliseLayout,
  pathOf,
  sameNode,
  sameTab,
  sharesOf,
  whereIs,
  withTab,
} from "../src/layout/panes/tree";
import { counterIds, doc, expectValid, L, pid, plain, S, shape, T, tid } from "./panes-helpers";

/** The mockup's first screen: Ayan beside (tabs.ts over Vero). */
const refactor = (n = 1) =>
  T(n, S("row", [L("ayan"), S("col", [L("file"), L("vero")], [0.6, 0.4])], [0.5, 0.5]), {
    name: "Tabs refactor",
  });

describe("reading the tree", () => {
  it("leavesOf reads depth-first", () => {
    expect(leavesOf(refactor().root).map((l) => l.id)).toEqual([
      pid("ayan"),
      pid("file"),
      pid("vero"),
    ]);
    expect(leavesOf(L("a")).map((l) => l.id)).toEqual([pid("a")]);
  });

  it("findLeaf, pathOf and nodeAt find a pane, or say it is not there", () => {
    const root = refactor().root;
    expect(findLeaf(root, pid("vero"))?.c).toBe("c-vero");
    expect(findLeaf(root, pid("nope"))).toBeNull();
    expect(pathOf(root, pid("vero"))).toEqual([1, 1]);
    expect(pathOf(root, pid("ayan"))).toEqual([0]);
    expect(pathOf(L("a"), pid("a"))).toEqual([]);
    expect(pathOf(root, pid("nope"))).toBeNull();
    expect(nodeAt(root, [1, 1])).toBe(findLeaf(root, pid("vero")));
    expect(nodeAt(root, [])).toBe(root);
    expect(nodeAt(root, [2])).toBeNull();
    expect(nodeAt(root, [0, 0])).toBeNull();
  });

  it("whereIs names the one tab and pane holding a content", () => {
    const layout = doc(plain(2, "solo"), refactor());
    expect(whereIs(layout, "c-file")).toEqual({
      tab: layout.tabs[1],
      leaf: findLeaf(layout.tabs[1]!.root, pid("file")),
    });
    expect(whereIs(layout, "c-solo")?.tab.id).toBe(tid(2));
    expect(whereIs(layout, "c-none")).toBeNull();
  });

  it("isGroup is more than one pane", () => {
    expect(isGroup(refactor())).toBe(true);
    expect(isGroup(plain(1, "a"))).toBe(false);
  });

  it("withTab keeps the same layout when the tab is missing or unchanged", () => {
    const layout = doc(plain(1, "a"));
    expect(withTab(layout, tid(9), (t) => ({ ...t, at: 5 }))).toBe(layout);
    expect(withTab(layout, tid(1), (t) => t)).toBe(layout);
    const next = withTab(layout, tid(1), (t) => ({ ...t, at: 5 }));
    expect(next.tabs[0]!.at).toBe(5);
    expect(layout.tabs[0]!.at).toBe(1);
  });

  it("isContentId and cleanName follow the schema's bounds", () => {
    expect(isContentId("a")).toBe(true);
    expect(isContentId("")).toBe(false);
    expect(isContentId("x".repeat(1024))).toBe(true);
    expect(isContentId("x".repeat(1025))).toBe(false);
    expect(isContentId("a\nb")).toBe(false);
    expect(isContentId("\ud800")).toBe(false);
    expect(isContentId(3)).toBe(false);
    expect(cleanName("  Tabs  ")).toBe("Tabs");
    expect(cleanName("   ")).toBeNull();
    expect(cleanName(null)).toBeNull();
    expect(cleanName("a\tb")).toBeNull();
    expect(cleanName("x".repeat(50))).toBe("x".repeat(40));
    // 39 units, then an emoji of two units would go over: cut before it, never half of it
    expect(cleanName(`${"x".repeat(39)}😀`)).toBe("x".repeat(39));
    expect(cleanName(`${"x".repeat(38)} 😀`)).toBe(`${"x".repeat(38)}`);
  });
});

describe("sameNode and sameTab", () => {
  it("compare by value: shape, ids, contents, sizes and the tab's fields", () => {
    const a = refactor();
    const copy = JSON.parse(JSON.stringify(a)) as typeof a;
    expect(sameTab(a, copy)).toBe(true);
    expect(sameNode(a.root, copy.root)).toBe(true);
    expect(sameTab(a, { ...copy, focus: pid("vero") })).toBe(false);
    expect(sameTab(a, { ...copy, name: null })).toBe(false);
    expect(sameTab(a, { ...copy, at: 2 })).toBe(false);
    expect(
      sameNode(
        a.root,
        S("row", [L("ayan"), S("col", [L("file"), L("vero")], [0.5, 0.5])], [0.5, 0.5]),
      ),
    ).toBe(false);
    expect(
      sameNode(
        a.root,
        S("col", [L("ayan"), S("row", [L("file"), L("vero")], [0.6, 0.4])], [0.5, 0.5]),
      ),
    ).toBe(false);
    expect(sameNode(L("a"), L("a", "other"))).toBe(false);
    expect(sameNode(L("a"), a.root)).toBe(false);
    expect(sameNode(a.root, L("a"))).toBe(false);
    expect(sameNode(S("row", [L("a"), L("b")]), S("row", [L("a"), L("b"), L("c")]))).toBe(false);
  });
});

describe("sharesOf", () => {
  it("makes weights sum to 1 at 4 decimals", () => {
    expect(sharesOf([1, 1])).toEqual([0.5, 0.5]);
    expect(sharesOf([1, 1, 1])).toEqual([0.3334, 0.3333, 0.3333]);
    expect(sharesOf([1.3, 1])).toEqual([0.5652, 0.4348]);
    const s = sharesOf([1, 2, 3, 4, 5, 6, 7]);
    expect(Math.round(s.reduce((a, b) => a + b, 0) * 10_000)).toBe(10_000);
  });

  it("returns the same array for sizes already in that form", () => {
    const sizes = [0.6, 0.4];
    expect(sharesOf(sizes)).toBe(sizes);
    const thirds = [0.3334, 0.3333, 0.3333];
    expect(sharesOf(thirds)).toBe(thirds);
  });

  it("guards the schema's extremes: no share under 0.0001, no NaN", () => {
    expect(sharesOf([1e6, 1e-6])).toEqual([0.9999, 0.0001]);
    expect(sharesOf([1e-6, 1e-6, 1e6])).toEqual([0.0001, 0.0001, 0.9998]);
    expect(sharesOf([Number.NaN, 1])).toEqual([0.5, 0.5]);
    expect(sharesOf([-1, 0, Infinity])).toEqual([0.3334, 0.3333, 0.3333]);
    expect(sharesOf([1, 3, Number.NaN])).toEqual([0.1667, 0.5, 0.3333]);
    expect(sharesOf([Number.MAX_VALUE, Number.MAX_VALUE])).toEqual([0.5, 0.5]);
  });
});

describe("dropLeafFromTree", () => {
  it("collapses a split left with one kid and flattens it into a parent of its direction", () => {
    // row(a, col(b, row(c, d))): dropping b leaves row(c, d) in the place of the col, flattened
    const root = S("row", [L("a"), S("col", [L("b"), S("row", [L("c"), L("d")])])], [0.5, 0.5]);
    expect(shape(dropLeafFromTree(root, pid("b"))!)).toBe("row[0.5,0.25,0.25](a c d)");
  });

  it("is null for the last leaf and the same root for a missing one", () => {
    expect(dropLeafFromTree(L("a"), pid("a"))).toBeNull();
    const root = S("row", [L("a"), L("b")]);
    expect(dropLeafFromTree(root, pid("z"))).toBe(root);
  });
});

describe("normaliseLayout", () => {
  it("returns a valid, normal document as the same object", () => {
    const layout = doc(
      plain(1, "a"),
      refactor(2),
      T(3, S("col", [L("x", null), L("y")]), { focus: "x" }),
    );
    expectValid(layout);
    expect(normaliseLayout(layout)).toBe(layout);
    // and a parsed copy (as from storage) comes back equal, and stays put on a second pass
    const copy: unknown = JSON.parse(JSON.stringify(layout));
    const once = normaliseLayout(copy);
    expect(once).toEqual(layout);
    expect(normaliseLayout(once)).toBe(once);
  });

  it("reads anything it cannot use as the empty layout", () => {
    for (const raw of [
      null,
      undefined,
      1,
      "x",
      [],
      {},
      { v: 1, tabs: [] },
      { v: 2 },
      { v: 2, tabs: {} },
    ]) {
      expect(normaliseLayout(raw)).toBe(EMPTY_LAYOUT);
    }
    const throwing = {
      v: 2,
      get tabs(): never {
        throw new Error("no");
      },
    };
    expect(normaliseLayout(throwing)).toBe(EMPTY_LAYOUT);
  });

  it("makes sizes sum to 1 and evens out bad ones (the schema allows 1e-6 to 1e6)", () => {
    const out = normaliseLayout(doc(T(1, S("row", [L("a"), L("b")], [1e6, 1e-6]))));
    expect(out.tabs[0]!.root).toMatchObject({ sizes: [0.9999, 0.0001] });
    const weights = normaliseLayout(doc(T(1, S("row", [L("a"), L("b"), L("c")], [2, 1, 1]))));
    expect(weights.tabs[0]!.root).toMatchObject({ sizes: [0.5, 0.25, 0.25] });
    const bad = normaliseLayout({
      v: 2,
      tabs: [
        {
          ...T(1, S("row", [L("a"), L("b")])),
          root: { t: "split", dir: "row", kids: [L("a"), L("b")], sizes: [0, "x"] },
        },
      ],
    });
    expect(bad.tabs[0]!.root).toMatchObject({ sizes: [0.5, 0.5] });
    const missing = normaliseLayout({
      v: 2,
      tabs: [
        {
          ...T(1, L("a")),
          root: { t: "split", dir: "col", kids: [L("a"), L("b"), L("c")], sizes: [2] },
        },
      ],
    });
    expect(missing.tabs[0]!.root).toMatchObject({ sizes: [0.3334, 0.3333, 0.3333] });
    expectValid(out);
  });

  it("collapses a split of one kid and flattens a kid split of the same direction", () => {
    const raw = doc(
      T(1, {
        t: "split",
        dir: "row",
        sizes: [0.5, 0.5],
        kids: [L("a"), { t: "split", dir: "row", sizes: [0.5, 0.5], kids: [L("b"), L("c")] }],
      }),
      T(2, { t: "split", dir: "col", sizes: [1], kids: [S("row", [L("d"), L("e")])] } as never),
    );
    const out = normaliseLayout(raw);
    expect(shape(out.tabs[0]!.root)).toBe("row[0.5,0.25,0.25](a b c)");
    expect(shape(out.tabs[1]!.root)).toBe("row[0.5,0.5](d e)");
    expectValid(out);
  });

  it("drops the later duplicate of a content in one tab, of a pane id and of a tab id", () => {
    const out = normaliseLayout(
      doc(
        plain(1, "a"),
        T(2, S("row", [L("b"), L("b2", "c-b"), L("c")])),
        T(1, L("other")),
        T(3, S("row", [L("d"), { t: "leaf", id: pid("b"), c: "c-new" }])),
      ),
    );
    expect(out.tabs.map((t) => shape(t.root))).toEqual([
      "a",
      // b and c keep the ratio they had as thirds
      "row[0.5001,0.4999](b c)",
      "d",
    ]);
    expectValid(out);
  });

  it("keeps a content open in another tab too: once per tab (#799)", () => {
    const raw = doc(plain(1, "a"), T(2, S("row", [L("b"), L("a2", "c-a")])));
    const out = normaliseLayout(raw);
    expect(out).toBe(raw);
    expectValid(out);
    // A second plain tab of a content adds nothing: the later one is dropped.
    const plainTwice = normaliseLayout(doc(plain(1, "a"), raw.tabs[1]!, T(3, L("a3", "c-a"))));
    expect(plainTwice.tabs.map((t) => t.id)).toEqual([tid(1), tid(2)]);
  });

  it("refocuses to the first pane, drops a plain tab's name and trims a group's", () => {
    const out = normaliseLayout(
      doc(
        { ...plain(1, "a"), name: "Solo", focus: pid("zz") },
        { ...T(2, S("row", [L("b"), L("c")])), focus: pid("zz"), name: "  Pair " },
        { ...T(3, S("row", [L("d"), L("e")])), name: "   " },
      ),
    );
    expect(out.tabs[0]).toMatchObject({ name: null, focus: pid("a") });
    expect(out.tabs[1]).toMatchObject({ name: "Pair", focus: pid("b") });
    expect(out.tabs[2]).toMatchObject({ name: null });
    expectValid(out);
  });

  it("closes an empty plain tab, and a group that ends with one empty pane", () => {
    const out = normaliseLayout(
      doc(
        T(1, L("a", null)),
        T(2, S("row", [L("b", null), { t: "leaf", id: "bad", c: "x" }])),
        plain(3, "c"),
      ),
    );
    expect(out.tabs.map((t) => t.id)).toEqual([tid(3)]);
  });

  it("cuts a tree to 8 panes and the document to 12 tabs, the oldest plain tab first", () => {
    const ten = S(
      "row",
      Array.from({ length: 10 }, (_, i) => L(`k${i}`)),
    );
    const out = normaliseLayout(doc(T(1, ten)));
    expect(leavesOf(out.tabs[0]!.root)).toHaveLength(MAX_PANES);
    expect(leavesOf(out.tabs[0]!.root).at(-1)!.id).toBe(pid("k7"));
    // A content cut from an over-full tree may be kept by a later tab.
    const later = normaliseLayout(doc(T(1, ten), T(2, L("k9b", "c-k9"))));
    expect(later.tabs[1]!.root).toMatchObject({ c: "c-k9" });

    const many = Array.from({ length: 14 }, (_, i) => plain(i + 1, `t${i}x`, i === 0 ? 100 : i));
    const capped = normaliseLayout(doc(...many));
    expect(capped.tabs).toHaveLength(MAX_TABS);
    // tab 1 is the newest (at 100); tabs 2 and 3 (at 1 and 2) go
    expect(capped.tabs.map((t) => t.id)).not.toContain(tid(2));
    expect(capped.tabs.map((t) => t.id)).not.toContain(tid(3));
    expect(capped.tabs[0]!.id).toBe(tid(1));
    expectValid(capped);
  });

  it("drops unknown keys, bad ids and out-of-range `at`", () => {
    const out = normaliseLayout({
      v: 2,
      extra: true,
      tabs: [
        { ...plain(1, "a"), at: -5, more: 1 },
        { ...plain(2, "b"), id: "NOT-A-UUID" },
        { ...plain(3, "c"), id: "00000000-0000-0000-0000-000000000000" },
        { ...plain(4, "d"), id: "0b0e5f6e-3c1d-4a53-9a55-2f7f0f1f8a01".toUpperCase() },
        { ...plain(5, "e"), at: Number.NaN, root: { ...L("e"), x: 1 } },
      ],
    });
    expect(out).toEqual(doc({ ...plain(1, "a"), at: 0 }, { ...plain(5, "e"), at: 0 }));
  });

  it("cuts a nested tree of more than 8 leaves; a cut leaf's content may live in a later tab", () => {
    const twelve = S(
      "row",
      [0, 1, 2, 3].map((i) => S("col", [L(`n${i}a`), L(`n${i}b`), L(`n${i}c`)])),
    );
    const out = normaliseLayout(doc(T(1, twelve), T(2, L("again", "c-n3c"))));
    expect(leavesOf(out.tabs[0]!.root)).toHaveLength(MAX_PANES);
    expect(whereIs(out, "c-n3c")?.tab.id).toBe(tid(2));
    expectValid(out);
  });

  it("drops only a tab whose id the shared schema refuses, keeping the good ones", () => {
    for (const bad of [
      "11111111-1111-1111-1111-111111111111",
      "12345678-1234-0234-0234-123456789abc",
    ]) {
      const out = normaliseLayout(doc(plain(1, "a"), { ...plain(2, "b"), id: bad }, plain(3, "c")));
      expect(out.tabs.map((t) => t.id)).toEqual([tid(1), tid(3)]);
      expectValid(out);
    }
  });

  it("does not count a dropped tab's panes and contents against later tabs", () => {
    const bad = { ...T(2, S("row", [L("x"), L("y")])), id: "11111111-1111-1111-1111-111111111111" };
    const out = normaliseLayout(doc(bad, T(3, S("row", [L("x"), L("y")]))));
    expect(out.tabs.map((t) => [t.id, shape(t.root)])).toEqual([[tid(3), "row[0.5,0.5](x y)"]]);
  });

  it("gives up a tab whose tree is a shared subtree or a cycle, quickly", () => {
    let shared: unknown = L("s");
    for (let i = 0; i < 32; i++)
      shared = { t: "split", dir: i % 2 ? "row" : "col", kids: [shared, shared], sizes: [1, 1] };
    const cyclic: Record<string, unknown> = { t: "split", dir: "row", sizes: [1, 1] };
    cyclic.kids = [L("c"), cyclic];
    const started = Date.now();
    const out = normaliseLayout({
      v: 2,
      tabs: [{ ...plain(1, "x"), root: shared }, { ...plain(2, "y"), root: cyclic }, plain(3, "z")],
    });
    expect(Date.now() - started).toBeLessThan(500);
    expect(out.tabs.map((t) => t.id)).toEqual([tid(3)]);
  });

  it("reads only the first 48 of 20,000 tabs, quickly, keeping 12 valid ones", () => {
    const many = Array.from({ length: 20_000 }, (_, i) => plain(i + 1, `t${i}x`, i));
    // every other tab refused by the schema: what it read is taken back out
    const mixed = many.map((t, i) =>
      i % 2 ? { ...t, id: "11111111-1111-1111-1111-111111111111" } : t,
    );
    for (const tabs of [many, mixed]) {
      const started = Date.now();
      const out = normaliseLayout(doc(...tabs));
      expect(Date.now() - started).toBeLessThan(500);
      expect(out.tabs).toHaveLength(MAX_TABS);
      expectValid(out);
    }
    // the newest of the first 48 are kept; nothing past entry 48 is read
    expect(normaliseLayout(doc(...many)).tabs.map((t) => t.at)).toEqual(
      Array.from({ length: 12 }, (_, i) => 36 + i),
    );
  });

  it("takes back what a refused tab read, without copying the sets per tab", () => {
    const bad = { ...T(2, S("row", [L("x"), L("y")])), id: "11111111-1111-1111-1111-111111111111" };
    const out = normaliseLayout(
      doc(plain(1, "a"), bad, T(3, S("row", [L("x"), L("y")])), plain(4, "z")),
    );
    expect(out.tabs.map((t) => t.id)).toEqual([tid(1), tid(3), tid(4)]);
  });

  it("cuts a split of thousands of kids to 8 before reading them, quickly", () => {
    const kids = Array.from({ length: 6400 }, (_, i) => L(`w${i}x`));
    const started = Date.now();
    const out = normaliseLayout(
      doc(T(1, { t: "split", dir: "row", kids, sizes: kids.map(() => 1) })),
    );
    expect(Date.now() - started).toBeLessThan(500);
    expect(leavesOf(out.tabs[0]!.root).map((l) => l.id)).toEqual(kids.slice(0, 8).map((l) => l.id));
    expectValid(out);
  });

  it("reads a content id the schema refuses as an empty pane", () => {
    const out = normaliseLayout(
      doc(T(1, S("row", [L("a"), L("b", "x".repeat(1025)), L("c", "a\u0000b")]))),
    );
    expect(shape(out.tabs[0]!.root)).toBe("row[0.3334,0.3333,0.3333](a b∅ c∅)");
  });

  it("survives a tree nested far deeper than any valid one", () => {
    let node: unknown = L("deep");
    for (let i = 0; i < 5000; i++)
      node = { t: "split", dir: i % 2 ? "row" : "col", kids: [node], sizes: [1] };
    expect(normaliseLayout({ v: 2, tabs: [{ ...plain(1, "x"), root: node }] })).toEqual(
      EMPTY_LAYOUT,
    );
    let shallow: unknown = L("deep");
    for (let i = 0; i < 20; i++) shallow = { t: "split", dir: "row", kids: [shallow], sizes: [1] };
    const out = normaliseLayout({
      v: 2,
      tabs: [{ ...plain(1, "x"), root: shallow, focus: pid("deep") }],
    });
    expect(out.tabs[0]!.root).toEqual(L("deep"));
  });
});

describe("migrateV1", () => {
  it("turns each v1 tab into a plain tab, in order, keeping `at`", () => {
    const out = migrateV1(
      [
        { id: "chat-1", at: 30 },
        { id: "file:7c9d0e1f-0000-4000-8000-00000000b001:README.md", at: 10 },
        { id: "chat-1", at: 40 },
        { id: "", at: 5 },
      ],
      counterIds(),
    );
    expect(out.tabs.map((t) => [leavesOf(t.root)[0]!.c, t.at, t.name])).toEqual([
      ["chat-1", 30, null],
      ["file:7c9d0e1f-0000-4000-8000-00000000b001:README.md", 10, null],
    ]);
    expect(out.tabs[0]!.focus).toBe(leavesOf(out.tabs[0]!.root)[0]!.id);
    expectValid(out);
  });

  it("is the empty layout for no tabs", () => {
    expect(migrateV1([], counterIds()).tabs).toEqual([]);
  });

  it("uses random ids by default", () => {
    const out = migrateV1([{ id: "a", at: 1 }]);
    expectValid(out);
  });
});

describe("the pure layout modules stay pure", () => {
  // The model of section 2.3. The folder also holds the stage's React files (paneContext.ts,
  // TabStage.tsx), which this rule does not cover.
  const PURE = ["tree.ts", "ops.ts", "geometry.ts", "address.ts", "words.ts"];

  it("imports no React, no router and no DOM-bound module", () => {
    const dir = join(import.meta.dirname, "../src/layout/panes");
    expect(readdirSync(dir)).toEqual(expect.arrayContaining(PURE));
    for (const file of PURE) {
      // comments say "the document" and mean the layout
      const src = readFileSync(join(dir, file), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      const imports = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]!);
      for (const spec of imports) {
        expect(spec, `${file} imports ${spec}`).toMatch(
          /^(@polvo\/shared|\.\/(tree|ops|geometry|address|words)|\.\.\/\.\.\/routes\/folders\/(urls|spaceUrls|chatFileUrls))$/,
        );
      }
      expect(src, file).not.toMatch(/\b(window|document|localStorage|navigator)\s*\./);
    }
  });
});
