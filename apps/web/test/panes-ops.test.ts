import { describe, expect, it } from "vitest";

import { roomOn } from "../src/layout/panes/geometry";
import {
  afterClose,
  closeAllTabs,
  closeLeaf,
  closeOtherTabs,
  closeTab,
  dropContent,
  dropLeaf,
  evict,
  insertBeside,
  keptZoom,
  moveTab,
  openContent,
  prune,
  removeLeaf,
  renameGroup,
  reorderTabs,
  resize,
  splitEmpty,
  swapLeaves,
  toggleZoom,
  touch,
  ungroup,
} from "../src/layout/panes/ops";
import { findLeaf, leavesOf, tabOf, whereIs, type TabLayout } from "../src/layout/panes/tree";
import { counterIds, doc, expectValid, L, pid, plain, S, shape, T, tid } from "./panes-helpers";

/** The mockup's first screen: Ayan beside (tabs.ts over Vero), named. */
const refactor = (n = 1) =>
  T(n, S("row", [L("ayan"), S("col", [L("file"), L("vero")], [0.6, 0.4])], [0.5, 0.5]), {
    name: "Tabs refactor",
  });

const pair = (n = 1) => T(n, S("row", [L("a"), L("b")]), { name: "Pair" });
const eight = (n = 1) =>
  T(
    n,
    S(
      "row",
      [0, 1, 2, 3].map((i) => S("col", [L(`t${i}`), L(`b${i}`)])),
    ),
    { name: "Everything at once" },
  );

const shapes = (layout: TabLayout) => layout.tabs.map((t) => shape(t.root));
const opts = () => ({ ids: counterIds() });

describe("insertBeside", () => {
  it("adds a sibling at half the pane's share when the parent runs the same way (the mockup's numbers)", () => {
    const next = insertBeside(pair(), pid("b"), "right", L("c"));
    expect(shape(next.root)).toBe("row[0.5,0.25,0.25](a b c)");
    const left = insertBeside(pair(), pid("b"), "left", L("c"));
    expect(shape(left.root)).toBe("row[0.5,0.25,0.25](a c b)");
  });

  it("nests a split of two halves across the parent's direction", () => {
    const next = insertBeside(pair(), pid("b"), "bottom", L("c"));
    expect(shape(next.root)).toBe("row[0.5,0.5](a col[0.5,0.5](b c))");
    const top = insertBeside(pair(), pid("a"), "top", L("c"));
    expect(shape(top.root)).toBe("row[0.5,0.5](col[0.5,0.5](c a) b)");
  });

  it("makes a plain tab a split", () => {
    expect(shape(insertBeside(plain(1, "a"), pid("a"), "right", L("b")).root)).toBe(
      "row[0.5,0.5](a b)",
    );
  });

  it("keeps sizes summing to 1 when a small share is halved", () => {
    const tab = T(1, S("row", [L("a"), L("b"), L("c")], [0.9997, 0.0001, 0.0002]));
    const next = insertBeside(tab, pid("b"), "right", L("d"));
    const sizes = (next.root as { sizes: number[] }).sizes;
    expect(Math.round(sizes.reduce((x, y) => x + y, 0) * 10_000)).toBe(10_000);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(0.0001);
    const odd = insertBeside(
      T(1, S("row", [L("a"), L("b")], [0.4999, 0.5001])),
      pid("b"),
      "right",
      L("c"),
    );
    expect(shape(odd.root)).toBe("row[0.4999,0.2501,0.25](a b c)");
  });

  it("is the same tab for a pane that is not in it", () => {
    const tab = pair();
    expect(insertBeside(tab, pid("zz"), "right", L("c"))).toBe(tab);
  });
});

describe("removeLeaf", () => {
  it("flattens a child split now in its parent's direction, scaling its sizes into the share", () => {
    const tab = T(
      1,
      S("row", [L("a"), S("col", [L("b"), S("row", [L("c"), L("d")], [0.6, 0.4])])], [0.5, 0.5]),
    );
    expect(shape(removeLeaf(tab, pid("b")).root)).toBe("row[0.5,0.3,0.2](a c d)");
  });

  it("moves focus to the pane that took the place, else the one before, and drops the name at one pane", () => {
    const tab = { ...refactor(), focus: pid("file") };
    expect(removeLeaf(tab, pid("file")).focus).toBe(pid("vero"));
    expect(removeLeaf({ ...tab, focus: pid("vero") }, pid("vero")).focus).toBe(pid("file"));
    expect(removeLeaf(tab, pid("ayan")).focus).toBe(pid("file"));
    expect(removeLeaf(tab, pid("ayan")).name).toBe("Tabs refactor");
    const one = removeLeaf(pair(), pid("a"));
    expect(one).toMatchObject({ root: L("b"), focus: pid("b"), name: null });
  });

  it("is the same tab for its last pane or a missing one", () => {
    const tab = plain(1, "a");
    expect(removeLeaf(tab, pid("a"))).toBe(tab);
    const p = pair();
    expect(removeLeaf(p, pid("zz"))).toBe(p);
  });
});

describe("swapLeaves", () => {
  it("swaps two panes; sizes stay with the places and focus follows its content", () => {
    const tab = { ...refactor(), focus: pid("ayan") };
    const next = swapLeaves(tab, pid("ayan"), pid("vero"));
    expect(shape(next.root)).toBe("row[0.5,0.5](vero col[0.6,0.4](file ayan))");
    expect(next.focus).toBe(pid("ayan"));
  });

  it("is the same tab for one pane or a missing one", () => {
    const tab = refactor();
    expect(swapLeaves(tab, pid("ayan"), pid("ayan"))).toBe(tab);
    expect(swapLeaves(tab, pid("ayan"), pid("zz"))).toBe(tab);
  });
});

describe("resize", () => {
  it("moves the border after child `index` so it takes `share` of the split", () => {
    const tab = refactor();
    expect(shape(resize(tab, [], 0, 0.7).root)).toBe("row[0.7,0.3](ayan col[0.6,0.4](file vero))");
    expect(shape(resize(tab, [1], 0, 0.25).root)).toBe(
      "row[0.5,0.5](ayan col[0.25,0.75](file vero))",
    );
    const three = T(1, S("row", [L("a"), L("b"), L("c")], [0.5, 0.25, 0.25]));
    expect(shape(resize(three, [], 1, 0.1).root)).toBe("row[0.5,0.1,0.4](a b c)");
    expect(shape(resize(three, [], 0, 0.123456).root)).toBe("row[0.1235,0.6265,0.25](a b c)");
  });

  it("is the same tab when nothing can move", () => {
    const tab = refactor();
    for (const [path, index, share] of [
      [[0], 0, 0.5],
      [[5], 0, 0.5],
      [[], 1, 0.5],
      [[], -1, 0.5],
      [[], 0.5, 0.5],
      [[], 0, 0],
      [[], 0, 1],
      [[], 0, Number.NaN],
      [[], 0, 0.50001],
    ] as [number[], number, number][]) {
      expect(resize(tab, path, index, share)).toBe(tab);
    }
  });
});

describe("renameGroup", () => {
  it("names a group, trimmed and cut to 40; empty returns to the automatic name", () => {
    expect(renameGroup(pair(), "  Ship it  ").name).toBe("Ship it");
    expect(renameGroup(pair(), "x".repeat(60)).name).toBe("x".repeat(40));
    expect(renameGroup(pair(), "   ").name).toBeNull();
    expect(renameGroup(pair(), null).name).toBeNull();
  });

  it("is the same tab for a plain tab or the same name", () => {
    const tab = plain(1, "a");
    expect(renameGroup(tab, "Solo")).toBe(tab);
    const p = pair();
    expect(renameGroup(p, " Pair ")).toBe(p);
  });
});

describe("the strip", () => {
  const strip = () => doc(plain(1, "a"), plain(2, "b"), refactor(3), plain(4, "d"));

  it("touch sets focus and `at`, and nothing for a pane not in the tab", () => {
    const layout = strip();
    const next = touch(layout, tid(3), pid("vero"), 99);
    expect(tabOf(next, tid(3))).toMatchObject({ focus: pid("vero"), at: 99 });
    expect(touch(next, tid(3), pid("vero"), 99)).toBe(next);
    expect(touch(layout, tid(3), pid("a"), 99)).toBe(layout);
    expect(touch(layout, tid(9), pid("a"), 99)).toBe(layout);
  });

  it("closeTab, closeOtherTabs and closeAllTabs, the same layout when nothing closes", () => {
    const layout = strip();
    expect(closeTab(layout, tid(2)).tabs.map((t) => t.id)).toEqual([tid(1), tid(3), tid(4)]);
    expect(closeTab(layout, tid(9))).toBe(layout);
    expect(closeOtherTabs(layout, tid(3)).tabs.map((t) => t.id)).toEqual([tid(3)]);
    expect(closeOtherTabs(layout, tid(9))).toBe(layout);
    const one = doc(plain(1, "a"));
    expect(closeOtherTabs(one, tid(1))).toBe(one);
    expect(closeAllTabs(layout).tabs).toEqual([]);
    const none = doc();
    expect(closeAllTabs(none)).toBe(none);
  });

  it("moveTab clamps and keeps the same layout when nothing moves", () => {
    const layout = strip();
    expect(moveTab(layout, 0, 2).tabs.map((t) => t.id)).toEqual([tid(2), tid(3), tid(1), tid(4)]);
    expect(moveTab(layout, 3, -5).tabs.map((t) => t.id)).toEqual([tid(4), tid(1), tid(2), tid(3)]);
    expect(moveTab(layout, 1, 1)).toBe(layout);
    const none = doc();
    expect(moveTab(none, 0, 1)).toBe(none);
  });

  it("reorderTabs puts named tabs in order; hidden tabs keep their places", () => {
    const layout = strip();
    expect(reorderTabs(layout, [tid(4), tid(1), "nope", tid(4)]).tabs.map((t) => t.id)).toEqual([
      tid(4),
      tid(2),
      tid(3),
      tid(1),
    ]);
    expect(reorderTabs(layout, [tid(1), tid(2), tid(3), tid(4)])).toBe(layout);
  });

  it("afterClose is the tab to the right, else the left, else none", () => {
    const layout = strip();
    expect(afterClose(layout, tid(2))).toBe(tid(3));
    expect(afterClose(layout, tid(4))).toBe(tid(3));
    expect(afterClose(doc(plain(1, "a")), tid(1))).toBeNull();
    expect(afterClose(layout, tid(9))).toBeNull();
  });
});

describe("closeLeaf", () => {
  it("closes a pane of a group, flattening what is left", () => {
    const next = closeLeaf(doc(refactor()), tid(1), pid("file"));
    expect(shapes(next)).toEqual(["row[0.5,0.5](ayan vero)"]);
    expect(next.tabs[0]!.name).toBe("Tabs refactor");
  });

  it("down to one pane: a plain tab again, the name gone (the mockup's 'plain tab again')", () => {
    const next = closeLeaf(doc(pair()), tid(1), pid("a"));
    expect(next.tabs[0]).toMatchObject({ root: L("b"), focus: pid("b"), name: null });
    expectValid(next);
  });

  it("closes the tab for its last pane, and when the one pane left is empty", () => {
    expect(
      closeLeaf(doc(plain(1, "a"), plain(2, "b")), tid(1), pid("a")).tabs.map((t) => t.id),
    ).toEqual([tid(2)]);
    const withEmpty = doc(T(1, S("row", [L("a"), L("e", null)])));
    expect(closeLeaf(withEmpty, tid(1), pid("a")).tabs).toEqual([]);
  });

  it("is the same layout for a missing tab or pane", () => {
    const layout = doc(pair());
    expect(closeLeaf(layout, tid(9), pid("a"))).toBe(layout);
    expect(closeLeaf(layout, tid(1), pid("zz"))).toBe(layout);
  });
});

describe("prune", () => {
  it("closes the pane of each gone content, the tab too when it was the last", () => {
    const layout = doc(plain(1, "a"), refactor(2), plain(3, "c"));
    const next = prune(layout, ["c-a", "c-vero", "c-gone"]);
    expect(next.tabs.map((t) => t.id)).toEqual([tid(2), tid(3)]);
    expect(shapes(next)[0]).toBe("row[0.5,0.5](ayan file)");
    expect(prune(layout, ["c-gone"])).toBe(layout);
    expect(prune(layout, [])).toBe(layout);
  });
});

describe("evict", () => {
  const twelve = (first = plain(1, "a", 50)) =>
    doc(first, ...Array.from({ length: 11 }, (_, i) => plain(i + 2, `p${i}x`, 100 + i)));

  it("over 12, closes the plain tab seen longest ago, never `keep`, never a group", () => {
    const over = { ...twelve(), tabs: [...twelve().tabs, plain(20, "new", 1)] };
    const r = evict(over, tid(20));
    expect(r.refused).toBeNull();
    expect(r.layout.tabs).toHaveLength(12);
    expect(r.layout.tabs.map((t) => t.id)).not.toContain(tid(1));
    expect(r.layout.tabs.map((t) => t.id)).toContain(tid(20));
    const groupOldest = {
      ...twelve(pair(1)),
      tabs: [...twelve(pair(1)).tabs, plain(20, "new", 200)],
    };
    expect(evict(groupOldest, tid(20)).layout.tabs.map((t) => t.id)).toContain(tid(1));
  });

  it("is the same layout at 12 or under, and refuses with nothing it may close", () => {
    const layout = twelve();
    expect(evict(layout, tid(1))).toEqual({ layout, refused: null });
    expect(evict(layout, tid(1)).layout).toBe(layout);
    const groups = doc(
      ...Array.from({ length: 12 }, (_, i) => T(i + 1, S("row", [L(`g${i}a`), L(`g${i}b`)]))),
      plain(20, "x"),
    );
    const r = evict(groups, tid(20));
    expect(r).toEqual({ layout: groups, refused: "nothing-to-evict" });
    expect(r.layout).toBe(groups);
  });
});

describe("splitEmpty", () => {
  it("adds an empty pane right or below and focuses it", () => {
    const r = splitEmpty(doc(refactor()), tid(1), pid("ayan"), "row", opts());
    expect(r.refused).toBeNull();
    expect(shapes(r.layout)).toEqual(["row[0.25,0.25,0.5](ayan n00001∅ col[0.6,0.4](file vero))"]);
    expect(r.layout.tabs[0]!.focus).toBe("p_n00001");
    const below = splitEmpty(doc(plain(1, "a")), tid(1), pid("a"), "col", opts());
    expect(shapes(below.layout)).toEqual(["col[0.5,0.5](a n00001∅)"]);
    expectValid(r.layout);
  });

  it("refuses at 8 panes, and where the guard finds no room", () => {
    const full = doc(eight());
    expect(splitEmpty(full, tid(1), pid("t0"), "row", opts())).toEqual({
      layout: full,
      refused: "cap",
    });
    const layout = doc(refactor());
    const small = { ...opts(), roomFor: roomOn({ w: 900, h: 400 }) };
    expect(splitEmpty(layout, tid(1), pid("ayan"), "row", small)).toEqual({
      layout,
      refused: "no-room",
    });
    expect(splitEmpty(layout, tid(1), pid("ayan"), "col", small).refused).toBeNull();
  });

  it("changes nothing for a missing tab or pane", () => {
    const layout = doc(pair());
    expect(splitEmpty(layout, tid(9), pid("a"), "row").layout).toBe(layout);
    expect(splitEmpty(layout, tid(1), pid("zz"), "row").layout).toBe(layout);
  });

  it("refuses to split a pane too small to halve, and never writes a size of 0", () => {
    const layout = doc(T(1, S("row", [L("a"), L("b")], [0.9999, 0.0001])));
    expect(splitEmpty(layout, tid(1), pid("b"), "row", opts())).toEqual({
      layout,
      refused: "no-room",
    });
    expect(
      openContent(layout, "c-new", "right", 1, {
        ...opts(),
        target: { tabId: tid(1), leafId: pid("b") },
      }),
    ).toEqual({
      layout,
      refused: "no-room",
    });
    // across the row it nests, which always has room
    expect(splitEmpty(layout, tid(1), pid("b"), "col", opts()).refused).toBeNull();
    // called directly, the new pane borrows a unit from the largest share
    const direct = insertBeside(layout.tabs[0]!, pid("b"), "right", L("c"));
    expect(shape(direct.root)).toBe("row[0.9998,0.0001,0.0001](a b c)");
    expectValid(doc(direct));
  });

  it("throws rather than give a pane an id the document holds", () => {
    const ids = { leaf: () => pid("a"), tab: () => tid(1) };
    expect(() => splitEmpty(doc(pair()), tid(1), pid("a"), "row", { ids })).toThrow(/already uses/);
  });

  it("never reuses an id the document holds", () => {
    let n = 0;
    const ids = { leaf: () => (n++ < 3 ? pid("a") : pid("new")), tab: () => tid(5) };
    const r = splitEmpty(doc(pair()), tid(1), pid("a"), "row", { ids });
    expect(r.layout.tabs[0]!.focus).toBe(pid("new"));
    expectValid(r.layout);
  });
});

describe("openContent", () => {
  const stage = { tabId: tid(2), leafId: pid("ayan") };
  const strip = () => doc(plain(1, "solo"), refactor(2));

  it("tab: a new plain tab at the end, focused, with `at`", () => {
    const r = openContent(strip(), "c-new", "tab", 77, opts());
    expect(r.refused).toBeNull();
    expect(r.layout.tabs.at(-1)).toMatchObject({
      id: tid(1001),
      at: 77,
      name: null,
      root: { c: "c-new" },
    });
    expectValid(r.layout);
  });

  it("tab: an open content is focused where it is, not opened twice", () => {
    const layout = strip();
    const r = openContent(layout, "c-vero", "tab", 77, opts());
    expect(r.layout.tabs).toHaveLength(2);
    expect(tabOf(r.layout, tid(2))).toMatchObject({ focus: pid("vero"), at: 77 });
  });

  it("tab: the 13th closes the plain tab seen longest ago, or is refused when none may close", () => {
    const full = doc(...Array.from({ length: 12 }, (_, i) => plain(i + 1, `p${i}x`, 100 + i)));
    const r = openContent(full, "c-new", "tab", 500, opts());
    expect(r.layout.tabs).toHaveLength(12);
    expect(r.layout.tabs.map((t) => t.id)).not.toContain(tid(1));
    expect(whereIs(r.layout, "c-new")).not.toBeNull();
    const groups = doc(
      ...Array.from({ length: 12 }, (_, i) => T(i + 1, S("row", [L(`g${i}a`), L(`g${i}b`)]))),
    );
    expect(openContent(groups, "c-new", "tab", 500, opts())).toEqual({
      layout: groups,
      refused: "nothing-to-evict",
    });
  });

  it("right and below: a new pane beside the target, focused; the tab gets `at`", () => {
    const right = openContent(strip(), "c-new", "right", 5, { ...opts(), target: stage });
    expect(shapes(right.layout)[1]).toBe("row[0.25,0.25,0.5](ayan n00001 col[0.6,0.4](file vero))");
    expect(tabOf(right.layout, tid(2))).toMatchObject({ focus: "p_n00001", at: 5 });
    const below = openContent(strip(), "c-new", "below", 5, { ...opts(), target: stage });
    expect(shapes(below.layout)[1]).toBe(
      "row[0.5,0.5](col[0.5,0.5](ayan n00001) col[0.6,0.4](file vero))",
    );
    expectValid(right.layout);
    expectValid(below.layout);
  });

  it("right: a content open in another tab moves here (one place only); its plain tab closes", () => {
    const r = openContent(strip(), "c-solo", "right", 5, { ...opts(), target: stage });
    expect(r.layout.tabs.map((t) => t.id)).toEqual([tid(2)]);
    expect(shapes(r.layout)[0]).toBe("row[0.25,0.25,0.5](ayan n00001 col[0.6,0.4](file vero))");
    expect(whereIs(r.layout, "c-solo")?.leaf.id).toBe("p_n00001");
  });

  it("right: a content already in this tab is focused, nothing moves", () => {
    const r = openContent(strip(), "c-vero", "right", 5, { ...opts(), target: stage });
    expect(shapes(r.layout)).toEqual(shapes(strip()));
    expect(tabOf(r.layout, tid(2))).toMatchObject({ focus: pid("vero"), at: 5 });
  });

  it("right and below on an empty target pane fill it", () => {
    const layout = doc(T(1, S("row", [L("a"), L("e", null)]), { focus: "e" }));
    const r = openContent(layout, "c-new", "below", 9, {
      ...opts(),
      target: { tabId: tid(1), leafId: pid("e") },
    });
    expect(shapes(r.layout)).toEqual(["row[0.5,0.5](a e)"]);
    expect(r.layout.tabs[0]).toMatchObject({ focus: pid("e"), at: 9 });
  });

  it("here: fills or replaces the target pane; an open content moves from where it was", () => {
    const layout = doc(plain(1, "solo"), T(2, S("row", [L("a"), L("e", null)])));
    const target = { tabId: tid(2), leafId: pid("e") };
    const r = openContent(layout, "c-solo", "here", 3, { ...opts(), target });
    expect(r.layout.tabs.map((t) => t.id)).toEqual([tid(2)]);
    expect(findLeaf(r.layout.tabs[0]!.root, pid("e"))?.c).toBe("c-solo");
    expect(r.layout.tabs[0]).toMatchObject({ focus: pid("e"), at: 3 });
    const replaced = openContent(doc(pair()), "c-z", "here", 3, {
      target: { tabId: tid(1), leafId: pid("a") },
    });
    expect(shapes(replaced.layout)).toEqual(["row[0.5,0.5](a b)"]);
    expect(whereIs(replaced.layout, "c-a")).toBeNull();
    expect(whereIs(replaced.layout, "c-z")?.leaf.id).toBe(pid("a"));
  });

  it("here: a content already in this tab is focused where it is", () => {
    const layout = doc(T(1, S("row", [L("a"), L("e", null)]), { focus: "e" }));
    const r = openContent(layout, "c-a", "here", 3, {
      target: { tabId: tid(1), leafId: pid("e") },
    });
    expect(shapes(r.layout)).toEqual(["row[0.5,0.5](a e∅)"]);
    expect(r.layout.tabs[0]!.focus).toBe(pid("a"));
  });

  it("right refuses at 8 panes and with no room, before moving anything", () => {
    const layout = doc(plain(1, "solo"), eight(2));
    const target = { tabId: tid(2), leafId: pid("t0") };
    expect(openContent(layout, "c-solo", "right", 3, { ...opts(), target })).toEqual({
      layout,
      refused: "cap",
    });
    const two = doc(plain(1, "solo"), refactor(2));
    const tight = { ...opts(), target: stage, roomFor: roomOn({ w: 900, h: 400 }) };
    expect(openContent(two, "c-solo", "right", 3, tight)).toEqual({
      layout: two,
      refused: "no-room",
    });
  });

  it("without a target, or with one that is gone, every mode opens as a tab", () => {
    for (const mode of ["right", "below", "here"] as const) {
      const r = openContent(strip(), "c-new", mode, 1, opts());
      expect(r.layout.tabs).toHaveLength(3);
      const gone = openContent(strip(), "c-new", mode, 1, {
        ...opts(),
        target: { tabId: tid(9), leafId: pid("a") },
      });
      expect(gone.layout.tabs).toHaveLength(3);
    }
  });

  it("refuses a content id the document cannot hold", () => {
    const layout = strip();
    for (const bad of ["", "x".repeat(1025), "a\nb"]) {
      expect(openContent(layout, bad, "tab", 1)).toEqual({ layout, refused: "bad-content" });
    }
  });

  it("returns the same layout when the open content is focused already, with the same `at`", () => {
    const layout = doc(plain(1, "solo"));
    expect(openContent(layout, "c-solo", "tab", 1).layout).toBe(layout);
  });
});

describe("dropLeaf", () => {
  it("an edge moves a pane beside the target, keeping its id; the tab it left closes the pane", () => {
    const layout = doc(refactor(1), pair(2));
    const r = dropLeaf(
      layout,
      { tabId: tid(1), leafId: pid("vero") },
      { tabId: tid(2), leafId: pid("b") },
      "bottom",
    );
    expect(shapes(r.layout)).toEqual([
      "row[0.5,0.5](ayan file)",
      "row[0.5,0.5](a col[0.5,0.5](b vero))",
    ]);
    expect(tabOf(r.layout, tid(2))!.focus).toBe(pid("vero"));
    expectValid(r.layout);
  });

  it("a plain tab dropped on an edge joins the group and its tab closes", () => {
    const layout = doc(plain(1, "solo"), pair(2));
    const r = dropLeaf(layout, { tabId: tid(1) }, { tabId: tid(2), leafId: pid("a") }, "left");
    expect(shapes(r.layout)).toEqual(["row[0.25,0.25,0.5](solo a b)"]);
    // two plain tabs make a group
    const two = dropLeaf(
      doc(plain(1, "x"), plain(2, "y")),
      { tabId: tid(1) },
      { tabId: tid(2), leafId: pid("y") },
      "right",
    );
    expect(shapes(two.layout)).toEqual(["row[0.5,0.5](y x)"]);
    expectValid(two.layout);
  });

  it("a group's tab cannot go into a group", () => {
    const layout = doc(pair(1), refactor(2));
    expect(
      dropLeaf(layout, { tabId: tid(1) }, { tabId: tid(2), leafId: pid("ayan") }, "left"),
    ).toEqual({
      layout,
      refused: "group-in-group",
    });
  });

  it("a move inside one tab keeps the name, even through one pane", () => {
    const layout = doc(pair(1));
    const r = dropLeaf(
      layout,
      { tabId: tid(1), leafId: pid("a") },
      { tabId: tid(1), leafId: pid("b") },
      "bottom",
    );
    expect(shapes(r.layout)).toEqual(["col[0.5,0.5](b a)"]);
    expect(r.layout.tabs[0]).toMatchObject({ name: "Pair", focus: pid("a") });
    expectValid(r.layout);
  });

  it("the centre swaps two panes of one tab", () => {
    const layout = doc(refactor(1));
    const r = dropLeaf(
      layout,
      { tabId: tid(1), leafId: pid("ayan") },
      { tabId: tid(1), leafId: pid("vero") },
      "center",
    );
    expect(shapes(r.layout)).toEqual(["row[0.5,0.5](vero col[0.6,0.4](file ayan))"]);
    expect(r.layout.tabs[0]!.focus).toBe(pid("ayan"));
  });

  it("the centre across tabs trades the panes; a plain tab dropped there takes the target's content", () => {
    const layout = doc(plain(1, "solo"), refactor(2));
    const r = dropLeaf(layout, { tabId: tid(1) }, { tabId: tid(2), leafId: pid("file") }, "center");
    expect(shapes(r.layout)).toEqual(["file", "row[0.5,0.5](ayan col[0.6,0.4](solo vero))"]);
    expect(tabOf(r.layout, tid(2))!.focus).toBe(pid("solo"));
    expect(tabOf(r.layout, tid(1))!.focus).toBe(pid("file"));
    expectValid(r.layout);
  });

  it("the centre onto an empty pane moves the content in and closes the hole it left", () => {
    const layout = doc(refactor(1), T(2, S("row", [L("a"), L("e", null)])));
    const r = dropLeaf(
      layout,
      { tabId: tid(1), leafId: pid("file") },
      { tabId: tid(2), leafId: pid("e") },
      "center",
    );
    expect(shapes(r.layout)).toEqual(["row[0.5,0.5](ayan vero)", "row[0.5,0.5](a file)"]);
    expectValid(r.layout);
    // a plain tab onto an empty pane: its tab closes
    const plainIn = dropLeaf(
      doc(plain(1, "solo"), T(2, S("row", [L("a"), L("e", null)]))),
      { tabId: tid(1) },
      { tabId: tid(2), leafId: pid("e") },
      "center",
    );
    expect(shapes(plainIn.layout)).toEqual(["row[0.5,0.5](a solo)"]);
    // an empty pane onto a plain tab: the content goes into the group, the plain tab closes
    const emptyOut = dropLeaf(
      doc(T(1, S("row", [L("a"), L("e", null)])), plain(2, "solo")),
      { tabId: tid(1), leafId: pid("e") },
      { tabId: tid(2), leafId: pid("solo") },
      "center",
    );
    expect(shapes(emptyOut.layout)).toEqual(["row[0.5,0.5](a solo)"]);
    expectValid(emptyOut.layout);
  });

  it("refuses at 8 panes for a pane from another tab, and with no room", () => {
    const layout = doc(plain(1, "solo"), eight(2));
    expect(
      dropLeaf(layout, { tabId: tid(1) }, { tabId: tid(2), leafId: pid("t0") }, "right"),
    ).toEqual({ layout, refused: "cap" });
    // inside the full tab a move is fine: the count does not change
    const inside = dropLeaf(
      layout,
      { tabId: tid(2), leafId: pid("b3") },
      { tabId: tid(2), leafId: pid("t0") },
      "left",
    );
    expect(inside.refused).toBeNull();
    expectValid(inside.layout);
    const two = doc(plain(1, "solo"), refactor(2));
    const tight = { roomFor: roomOn({ w: 900, h: 400 }) };
    expect(
      dropLeaf(two, { tabId: tid(1) }, { tabId: tid(2), leafId: pid("ayan") }, "right", tight)
        .refused,
    ).toBe("no-room");
    // measured without the moved pane: in a row of two, moving one beside the other always fits on a wide stage
    const wide = { roomFor: roomOn({ w: 1280, h: 800 }) };
    expect(
      dropLeaf(
        doc(pair()),
        { tabId: tid(1), leafId: pid("a") },
        { tabId: tid(1), leafId: pid("b") },
        "right",
        wide,
      ).refused,
    ).toBeNull();
    expect(
      dropLeaf(
        doc(pair()),
        { tabId: tid(1), leafId: pid("a") },
        { tabId: tid(1), leafId: pid("b") },
        "right",
        { roomFor: roomOn({ w: 400, h: 800 }) },
      ).refused,
    ).toBe("no-room");
  });

  it("a pane put back on the spot it holds, not focused: only the focus moves (a new object)", () => {
    const layout = doc({ ...pair(1), focus: pid("a") });
    const r = dropLeaf(
      layout,
      { tabId: tid(1), leafId: pid("b") },
      { tabId: tid(1), leafId: pid("a") },
      "right",
    );
    expect(r.layout).not.toBe(layout);
    expect(shapes(r.layout)).toEqual(shapes(layout));
    expect(r.layout.tabs[0]!.focus).toBe(pid("b"));
  });

  it("refuses an edge drop inside a tab onto a pane too small to halve", () => {
    const layout = doc(
      T(1, S("row", [L("a"), L("b"), L("c"), L("d")], [0.9997, 0.0001, 0.0001, 0.0001])),
    );
    const r = dropLeaf(
      layout,
      { tabId: tid(1), leafId: pid("d") },
      { tabId: tid(1), leafId: pid("b") },
      "right",
    );
    expect(r).toEqual({ layout, refused: "no-room" });
  });

  it("changes nothing for a pane dropped where it already is", () => {
    const layout = doc({ ...pair(1), focus: pid("b") });
    const r = dropLeaf(
      layout,
      { tabId: tid(1), leafId: pid("b") },
      { tabId: tid(1), leafId: pid("a") },
      "right",
    );
    expect(r).toEqual({ layout, refused: null });
    expect(r.layout).toBe(layout);
  });

  it("changes nothing for a pane dropped on itself or on something gone", () => {
    const layout = doc(pair(1), plain(2, "solo"));
    expect(
      dropLeaf(
        layout,
        { tabId: tid(1), leafId: pid("a") },
        { tabId: tid(1), leafId: pid("a") },
        "left",
      ).layout,
    ).toBe(layout);
    expect(
      dropLeaf(layout, { tabId: tid(2) }, { tabId: tid(2), leafId: pid("solo") }, "center").layout,
    ).toBe(layout);
    expect(
      dropLeaf(layout, { tabId: tid(9) }, { tabId: tid(1), leafId: pid("a") }, "left").layout,
    ).toBe(layout);
    expect(
      dropLeaf(layout, { tabId: tid(2) }, { tabId: tid(1), leafId: pid("zz") }, "left").layout,
    ).toBe(layout);
    expect(
      dropLeaf(
        layout,
        { tabId: tid(1), leafId: pid("zz") },
        { tabId: tid(2), leafId: pid("solo") },
        "left",
      ).layout,
    ).toBe(layout);
  });
});

describe("ungroup", () => {
  it("puts one plain tab per non-empty pane in the group's place; the focus pane's tab keeps the id", () => {
    const group = { ...T(2, S("row", [L("a"), L("e", null), L("b")])), focus: pid("b"), at: 40 };
    const layout = doc(plain(1, "x"), group, plain(3, "y"));
    const r = ungroup(layout, tid(2), counterIds());
    expect(r.refused).toBeNull();
    expect(r.layout.tabs.map((t) => [t.id, shape(t.root), t.at, t.name])).toEqual([
      [tid(1), "x", 1, null],
      [tid(1001), "a", 40, null],
      [tid(2), "b", 40, null],
      [tid(3), "y", 3, null],
    ]);
    expectValid(r.layout);
  });

  it("an empty focus pane: the first tab keeps the id; all empty: the group closes", () => {
    const r = ungroup(doc(T(1, S("row", [L("e", null), L("a"), L("b")]))), tid(1), counterIds());
    expect(r.layout.tabs.map((t) => t.id)).toEqual([tid(1), tid(1001)]);
    const empty = ungroup(doc(T(1, S("row", [L("e", null), L("f", null)]))), tid(1));
    expect(empty.layout.tabs).toEqual([]);
  });

  it("is the same layout for a plain tab or a missing one", () => {
    const layout = doc(plain(1, "x"));
    expect(ungroup(layout, tid(1)).layout).toBe(layout);
    expect(ungroup(layout, tid(9)).layout).toBe(layout);
  });

  it("over 12 tabs closes the oldest plain tabs, never the new ones; refuses when it cannot", () => {
    const others = Array.from({ length: 11 }, (_, i) => plain(i + 2, `p${i}x`, 100 + i));
    const layout = doc(T(1, S("row", [L("a"), L("b"), L("c")]), { at: 1 }), ...others);
    const r = ungroup(layout, tid(1), counterIds());
    expect(r.layout.tabs).toHaveLength(12);
    expect(r.layout.tabs.slice(0, 3).map((t) => shape(t.root))).toEqual(["a", "b", "c"]);
    expect(r.layout.tabs.map((t) => t.id)).not.toContain(tid(2));
    const groups = Array.from({ length: 11 }, (_, i) =>
      T(i + 2, S("row", [L(`g${i}a`), L(`g${i}b`)])),
    );
    const stuck = doc(T(1, S("row", [L("a"), L("b")])), ...groups);
    expect(ungroup(stuck, tid(1))).toEqual({ layout: stuck, refused: "nothing-to-evict" });
  });
});

describe("zoom", () => {
  it("toggleZoom zooms a pane of a group (default the focus) and shows all when zoomed", () => {
    const tab = { ...refactor(), focus: pid("file") };
    expect(toggleZoom(tab, null)).toBe(pid("file"));
    expect(toggleZoom(tab, null, pid("vero"))).toBe(pid("vero"));
    expect(toggleZoom(tab, pid("file"))).toBeNull();
    expect(toggleZoom(plain(1, "a"), null)).toBeNull();
    expect(toggleZoom(tab, null, pid("zz"))).toBeNull();
  });

  it("keptZoom drops a zoom whose pane closed or whose tab became plain", () => {
    expect(keptZoom(refactor(), pid("vero"))).toBe(pid("vero"));
    expect(keptZoom(refactor(), pid("zz"))).toBeNull();
    expect(keptZoom(plain(1, "a"), pid("a"))).toBeNull();
    expect(keptZoom(null, pid("a"))).toBeNull();
    expect(keptZoom(refactor(), null)).toBeNull();
  });
});

describe("leaves stay unique", () => {
  it("every op keeps one leaf per content (spot check; the property test runs sequences)", () => {
    const r = openContent(doc(plain(1, "solo"), refactor(2)), "c-solo", "below", 1, {
      ...opts(),
      target: { tabId: tid(2), leafId: pid("vero") },
    });
    const contents = r.layout.tabs.flatMap((t) => leavesOf(t.root).map((l) => l.c));
    expect(new Set(contents).size).toBe(contents.length);
  });
});

describe("a content open in several groups, once in each (#799)", () => {
  // c-a is open in both groups.
  const twice = () =>
    doc(
      T(1, S("row", [L("a"), L("b")])),
      T(2, S("row", [L("c"), L("a2", "c-a")])),
      plain(3, "solo"),
    );

  it("the fixture is a valid document", () => expectValid(twice()));

  it("prune closes every place of a gone content", () => {
    const out = prune(twice(), ["c-a"]);
    expect(out.tabs.map((t) => shape(t.root))).toEqual(["b", "c", "solo"]);
    expectValid(out);
  });

  it("a pane dropped into a group that already shows its content is refused", () => {
    const layout = twice();
    const edge = dropLeaf(
      layout,
      { tabId: tid(2), leafId: pid("a2") },
      { tabId: tid(1), leafId: pid("b") },
      "right",
    );
    expect(edge).toEqual({ layout, refused: "already-in-group" });
    // The centre trades: either side would end with the content twice.
    const swap = dropLeaf(
      layout,
      { tabId: tid(2), leafId: pid("c") },
      { tabId: tid(1), leafId: pid("b") },
      "center",
    );
    expect(swap.refused).toBeNull();
    expectValid(swap.layout);
    const into = dropLeaf(
      layout,
      { tabId: tid(2), leafId: pid("c") },
      { tabId: tid(1), leafId: pid("a") },
      "center",
    );
    expect(into).toEqual({ layout, refused: "already-in-group" });
    const twin = dropLeaf(
      layout,
      { tabId: tid(2), leafId: pid("a2") },
      { tabId: tid(1), leafId: pid("b") },
      "center",
    );
    expect(twin).toEqual({ layout, refused: "already-in-group" });
    // An edge keeps the target pane: dropping a2 beside a would show c-a twice.
    const beside = dropLeaf(
      layout,
      { tabId: tid(2), leafId: pid("a2") },
      { tabId: tid(1), leafId: pid("a") },
      "left",
    );
    expect(beside).toEqual({ layout, refused: "already-in-group" });
    const back = dropLeaf(
      layout,
      { tabId: tid(1), leafId: pid("b") },
      { tabId: tid(2), leafId: pid("a2") },
      "center",
    );
    expect(back).toEqual({ layout, refused: "already-in-group" });
  });
});

describe("openContent with keep: the place elsewhere stays (#799's picker)", () => {
  const layout = () =>
    doc(
      T(1, S("row", [L("a"), L("e", null)]), { focus: "e" }),
      T(2, S("row", [L("b"), L("c")])),
      plain(3, "solo"),
    );

  it("fills the pane and leaves the content's other group and plain tab as they are", () => {
    const fromGroup = openContent(layout(), "c-b", "here", 50, {
      target: { tabId: tid(1), leafId: pid("e") },
      keep: true,
    });
    expect(fromGroup.refused).toBeNull();
    expect(fromGroup.layout.tabs.map((t) => shape(t.root))).toEqual([
      "row[0.5,0.5](a e)",
      "row[0.5,0.5](b c)",
      "solo",
    ]);
    expect(findLeaf(tabOf(fromGroup.layout, tid(1))!.root, pid("e"))?.c).toBe("c-b");
    expect(tabOf(fromGroup.layout, tid(1))).toMatchObject({ focus: pid("e"), at: 50 });
    expectValid(fromGroup.layout);

    const fromPlain = openContent(layout(), "c-solo", "here", 50, {
      target: { tabId: tid(1), leafId: pid("e") },
      keep: true,
    });
    expect(fromPlain.layout.tabs).toHaveLength(3);
    expectValid(fromPlain.layout);
  });

  it("a content already in the target's group is focused there, never repeated", () => {
    const r = openContent(layout(), "c-a", "here", 50, {
      target: { tabId: tid(1), leafId: pid("e") },
      keep: true,
    });
    expect(findLeaf(tabOf(r.layout, tid(1))!.root, pid("e"))?.c).toBeNull();
    expect(tabOf(r.layout, tid(1))).toMatchObject({ focus: pid("a") });
  });

  it("without keep it still moves (other flows are unchanged)", () => {
    const r = openContent(layout(), "c-solo", "here", 50, {
      target: { tabId: tid(1), leafId: pid("e") },
    });
    expect(r.layout.tabs).toHaveLength(2);
  });
});

describe("dropContent", () => {
  const ayan = { tabId: tid(2), leafId: pid("ayan") };
  const solo = { tabId: tid(1), leafId: pid("solo") };
  const strip = () => doc(plain(1, "solo"), refactor(2));
  const tight = () => ({ ...opts(), roomFor: roomOn({ w: 900, h: 400 }) });

  it("splits the target on each edge, focusing the new pane and stamping the tab", () => {
    const left = dropContent(strip(), "c-new", ayan, "left", 5, opts());
    expect(shapes(left.layout)[1]).toBe("row[0.25,0.25,0.5](n00001 ayan col[0.6,0.4](file vero))");
    const right = dropContent(strip(), "c-new", ayan, "right", 5, opts());
    expect(shapes(right.layout)[1]).toBe("row[0.25,0.25,0.5](ayan n00001 col[0.6,0.4](file vero))");
    const top = dropContent(strip(), "c-new", ayan, "top", 5, opts());
    expect(shapes(top.layout)[1]).toBe(
      "row[0.5,0.5](col[0.5,0.5](n00001 ayan) col[0.6,0.4](file vero))",
    );
    const bottom = dropContent(strip(), "c-new", ayan, "bottom", 5, opts());
    expect(shapes(bottom.layout)[1]).toBe(
      "row[0.5,0.5](col[0.5,0.5](ayan n00001) col[0.6,0.4](file vero))",
    );
    for (const r of [left, right, top, bottom]) {
      expect(r.refused).toBeNull();
      expect(tabOf(r.layout, tid(2))).toMatchObject({ focus: "p_n00001", at: 5 });
      expectValid(r.layout);
    }
  });

  it("splits a plain tab's only pane into a two-pane group on an edge", () => {
    const r = dropContent(strip(), "c-new", solo, "left", 9, opts());
    expect(shapes(r.layout)[0]).toBe("row[0.5,0.5](n00001 solo)");
    expect(tabOf(r.layout, tid(1))).toMatchObject({ focus: "p_n00001", at: 9 });
    expectValid(r.layout);
  });

  it("centre of a pane of a group replaces its content", () => {
    const r = dropContent(strip(), "c-new", ayan, "center", 5, opts());
    expect(r.refused).toBeNull();
    expect(shapes(r.layout)[1]).toBe("row[0.5,0.5](ayan col[0.6,0.4](file vero))");
    expect(findLeaf(tabOf(r.layout, tid(2))!.root, pid("ayan"))!.c).toBe("c-new");
    expect(tabOf(r.layout, tid(2))).toMatchObject({ focus: pid("ayan"), at: 5 });
  });

  it("centre of a plain tab's filled pane is a no-op: the same object, even for a bad or open content", () => {
    const layout = strip();
    for (const content of ["c-new", "c-solo", "c-vero"]) {
      const r = dropContent(layout, content, solo, "center", 5, opts());
      expect(r.refused).toBeNull();
      expect(r.layout).toBe(layout);
    }
  });

  it("any zone on an empty pane fills it", () => {
    for (const zone of ["left", "right", "top", "bottom", "center"] as const) {
      const layout = doc(T(1, S("row", [L("a"), L("e", null)])));
      const r = dropContent(layout, "c-new", { tabId: tid(1), leafId: pid("e") }, zone, 3, opts());
      expect(shapes(r.layout)[0], zone).toBe("row[0.5,0.5](a e)");
      expect(findLeaf(tabOf(r.layout, tid(1))!.root, pid("e"))!.c, zone).toBe("c-new");
      expect(tabOf(r.layout, tid(1))).toMatchObject({ focus: pid("e"), at: 3 });
    }
  });

  it("a content already in the tab is focused: nothing is duplicated, replaced or closed", () => {
    const layout = strip();
    for (const zone of ["left", "bottom", "center"] as const) {
      const r = dropContent(layout, "c-vero", ayan, zone, 8, opts());
      expect(shapes(r.layout)).toEqual(shapes(layout));
      expect(tabOf(r.layout, tid(2))).toMatchObject({ focus: pid("vero"), at: 8 });
    }
  });

  it("moves a content open in another tab here unless keep; keep opens it in both", () => {
    const moved = dropContent(strip(), "c-solo", ayan, "right", 5, opts());
    expect(moved.layout.tabs.map((t) => t.id)).toEqual([tid(2)]);
    expect(whereIs(moved.layout, "c-solo")).toMatchObject({ tab: { id: tid(2) } });
    const kept = dropContent(strip(), "c-solo", ayan, "right", 5, { ...opts(), keep: true });
    expect(kept.layout.tabs).toHaveLength(2);
    expect(leavesOf(kept.layout.tabs[0]!.root).map((l) => l.c)).toEqual(["c-solo"]);
    expect(leavesOf(kept.layout.tabs[1]!.root).map((l) => l.c)).toContain("c-solo");
    expectValid(kept.layout);
  });

  it("refuses bad content, a full tab and a pane too small, and then closes nothing", () => {
    const layout = strip();
    expect(dropContent(layout, "", ayan, "right", 5, opts())).toEqual({
      layout,
      refused: "bad-content",
    });
    const full = doc(plain(1, "solo"), eight(2));
    const capped = dropContent(
      full,
      "c-solo",
      { tabId: tid(2), leafId: pid("t0") },
      "right",
      5,
      opts(),
    );
    expect(capped).toEqual({ layout: full, refused: "cap" });
    const roomy = doc(plain(1, "solo"), T(2, S("row", [L("a"), L("b")])));
    // 900 x 400 holds two columns, not a third
    const small = dropContent(
      roomy,
      "c-solo",
      { tabId: tid(2), leafId: pid("a") },
      "right",
      5,
      tight(),
    );
    expect(small).toEqual({ layout: roomy, refused: "no-room" });
    expect(small.layout.tabs).toHaveLength(2);
    // the centre has no split to refuse
    expect(
      dropContent(roomy, "c-solo", { tabId: tid(2), leafId: pid("a") }, "center", 5, tight())
        .refused,
    ).toBeNull();
  });

  it("the centre with a content already in another pane of the tab focuses that pane", () => {
    const r = dropContent(strip(), "c-file", ayan, "center", 5, opts());
    expect(shapes(r.layout)).toEqual(shapes(strip()));
    expect(tabOf(r.layout, tid(2))!.focus).toBe(pid("file"));
  });

  it("a target that is gone opens the content as a tab of its own", () => {
    const r = dropContent(
      strip(),
      "c-new",
      { tabId: tid(2), leafId: pid("nope") },
      "right",
      5,
      opts(),
    );
    expect(r.layout.tabs).toHaveLength(3);
    expect(r.layout.tabs.at(-1)).toMatchObject({ at: 5, root: { c: "c-new" } });
  });

  it("matches openContent for the modes it shares with it (here, right, below)", () => {
    const cases = [
      ["here", "center"],
      ["right", "right"],
      ["below", "bottom"],
    ] as const;
    for (const [mode, zone] of cases) {
      const viaOpen = openContent(strip(), "c-new", mode, 5, { ...opts(), target: ayan });
      const viaDrop = dropContent(strip(), "c-new", ayan, zone, 5, opts());
      expect(viaDrop, mode).toEqual(viaOpen);
    }
  });
});
