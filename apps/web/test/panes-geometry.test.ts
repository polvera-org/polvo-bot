import { describe, expect, it } from "vitest";

import {
  layoutRects,
  neighbour,
  pairsOf,
  roomOn,
  roomToSplit,
  SPLIT_MIN_H,
  SPLIT_MIN_W,
  type PaneRect,
} from "../src/layout/panes/geometry";
import { L, pid, S, T } from "./panes-helpers";

/** The mockup's first screen: Ayan beside (tabs.ts over Vero). */
const refactor = S("row", [L("ayan"), S("col", [L("file"), L("vero")], [0.6, 0.4])], [0.5, 0.5]);

const near = (rects: PaneRect[]) =>
  rects.map((r) => ({
    ...r,
    x: +r.x.toFixed(6),
    y: +r.y.toFixed(6),
    w: +r.w.toFixed(6),
    h: +r.h.toFixed(6),
  }));

describe("layoutRects", () => {
  it("places each pane in the unit square, in reading order", () => {
    expect(near(layoutRects(refactor))).toEqual([
      { id: pid("ayan"), x: 0, y: 0, w: 0.5, h: 1 },
      { id: pid("file"), x: 0.5, y: 0, w: 0.5, h: 0.6 },
      { id: pid("vero"), x: 0.5, y: 0.6, w: 0.5, h: 0.4 },
    ]);
  });

  it("is the whole square for a plain tab", () => {
    expect(layoutRects(L("a"))).toEqual([{ id: pid("a"), x: 0, y: 0, w: 1, h: 1 }]);
  });

  it("draws sizes as SplitView does: shares of their sum, a bad one weighing 1 / n", () => {
    expect(near(layoutRects(S("row", [L("a"), L("b")], [3, 1])))).toEqual([
      { id: pid("a"), x: 0, y: 0, w: 0.75, h: 1 },
      { id: pid("b"), x: 0.75, y: 0, w: 0.25, h: 1 },
    ]);
    expect(near(layoutRects(S("col", [L("a"), L("b")], [Number.NaN, -1])))).toEqual([
      { id: pid("a"), x: 0, y: 0, w: 1, h: 0.5 },
      { id: pid("b"), x: 0, y: 0.5, w: 1, h: 0.5 },
    ]);
    expect(near(layoutRects(S("row", [L("a"), L("b"), L("c")], [1, 0, 2])))).toEqual([
      { id: pid("a"), x: 0, y: 0, w: 0.3, h: 1 },
      { id: pid("b"), x: 0.3, y: 0, w: 0.1, h: 1 },
      { id: pid("c"), x: 0.4, y: 0, w: 0.6, h: 1 },
    ]);
  });

  it("ends the last pane exactly at the edge and covers the square without gaps", () => {
    const rects = layoutRects(S("row", [L("a"), L("b"), L("c")], [0.3334, 0.3333, 0.3333]));
    const last = rects.at(-1)!;
    expect(last.x + last.w).toBe(1);
    const eight = S(
      "row",
      [0, 1, 2, 3].map((i) => S("col", [L(`t${i}`), L(`b${i}`)])),
    );
    const area = layoutRects(eight).reduce((a, r) => a + r.w * r.h, 0);
    expect(area).toBeCloseTo(1, 12);
    // weights too large to add up still draw
    const huge = layoutRects(S("row", [L("a"), L("b")], [Number.MAX_VALUE, Number.MAX_VALUE]));
    expect(huge.map((r) => r.w)).toEqual([0.5, 0.5]);
  });
});

describe("neighbour", () => {
  const rects = layoutRects(refactor);

  it("moves to the pane on that side, the nearest straight across first", () => {
    expect(neighbour(rects, pid("ayan"), "right")).toBe(pid("file"));
    expect(neighbour(rects, pid("vero"), "left")).toBe(pid("ayan"));
    expect(neighbour(rects, pid("file"), "left")).toBe(pid("ayan"));
    expect(neighbour(rects, pid("file"), "down")).toBe(pid("vero"));
    expect(neighbour(rects, pid("vero"), "up")).toBe(pid("file"));
  });

  it("is null at an edge, for a plain tab and for a pane not in the list", () => {
    expect(neighbour(rects, pid("ayan"), "left")).toBeNull();
    expect(neighbour(rects, pid("ayan"), "up")).toBeNull();
    expect(neighbour(rects, pid("file"), "right")).toBeNull();
    expect(neighbour(layoutRects(L("a")), pid("a"), "right")).toBeNull();
    expect(neighbour(rects, pid("nope"), "right")).toBeNull();
  });

  it("picks the overlapping pane at the same height in a 2 x 2 grid of uneven columns", () => {
    const grid = layoutRects(
      S("row", [S("col", [L("a"), L("b")]), S("col", [L("c"), L("d")], [0.3, 0.7])]),
    );
    expect(neighbour(grid, pid("a"), "right")).toBe(pid("c"));
    expect(neighbour(grid, pid("b"), "right")).toBe(pid("d"));
    expect(neighbour(grid, pid("d"), "left")).toBe(pid("b"));
    expect(neighbour(grid, pid("c"), "left")).toBe(pid("a"));
  });

  it("walks the eight-pane group of the mockup", () => {
    const eight = layoutRects(
      S(
        "row",
        [0, 1, 2, 3].map((i) => S("col", [L(`t${i}`), L(`b${i}`)])),
      ),
    );
    expect(neighbour(eight, pid("t0"), "right")).toBe(pid("t1"));
    expect(neighbour(eight, pid("b2"), "right")).toBe(pid("b3"));
    expect(neighbour(eight, pid("b2"), "up")).toBe(pid("t2"));
    expect(neighbour(eight, pid("t3"), "right")).toBeNull();
  });

  it("prefers a pane straight across to a nearer one off to the side", () => {
    const from = { id: "from", x: 0, y: 0, w: 0.5, h: 0.5 };
    const across = { id: "across", x: 0.9, y: 0.4, w: 0.1, h: 0.6 };
    const side = { id: "side", x: 0.6, y: 0.52, w: 0.3, h: 0.1 };
    expect(neighbour([from, across, side], "from", "right")).toBe("across");
    // with nothing straight across, a pane mostly that way still counts; one mostly below does not
    expect(neighbour([from, side], "from", "right")).toBe("side");
    const below = { id: "below", x: 0.3, y: 0.8, w: 0.1, h: 0.1 };
    expect(neighbour([from, below], "from", "right")).toBeNull();
  });
});

describe("roomToSplit", () => {
  const stage = { w: 1280, h: 800 };

  it("needs 240 px for each half of a split right and 150 px below", () => {
    expect(SPLIT_MIN_W).toBe(240);
    expect(SPLIT_MIN_H).toBe(150);
    const at = (w: number, h: number) => ({ id: "x", x: 0, y: 0, w, h });
    expect(roomToSplit(at(480 / 1280, 1), stage, "row")).toBe(true);
    expect(roomToSplit(at(479 / 1280, 1), stage, "row")).toBe(false);
    expect(roomToSplit(at(1, 300 / 800), stage, "col")).toBe(true);
    expect(roomToSplit(at(1, 299 / 800), stage, "col")).toBe(false);
    // the other direction does not matter
    expect(roomToSplit(at(0.01, 1), stage, "col")).toBe(true);
    expect(roomToSplit(at(1, 1), { w: Number.NaN, h: 800 }, "row")).toBe(false);
  });

  it("roomOn checks a pane of a tab on a stage", () => {
    const tab = T(1, refactor);
    const room = roomOn({ w: 900, h: 400 });
    // ayan is 450 px wide: halves of 225 are too small; 400 px high: halves of 200 fit
    expect(room(tab, pid("ayan"), "row")).toBe(false);
    expect(room(tab, pid("ayan"), "col")).toBe(true);
    // vero is 160 px high
    expect(room(tab, pid("vero"), "col")).toBe(false);
    expect(room(tab, pid("nope"), "row")).toBe(false);
    expect(roomOn({ w: 1280, h: 800 })(tab, pid("ayan"), "row")).toBe(true);
  });
});

describe("pairsOf", () => {
  it("pairs the leaves in reading order, the odd one out alone", () => {
    expect(pairsOf(refactor).map((p) => p.map((l) => l.id))).toEqual([
      [pid("ayan"), pid("file")],
      [pid("vero")],
    ]);
    expect(pairsOf(L("a")).map((p) => p.length)).toEqual([1]);
    const four = S("row", [L("a"), L("b"), L("c"), L("d")]);
    expect(pairsOf(four).map((p) => p.length)).toEqual([2, 2]);
  });
});
