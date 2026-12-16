import { describe, expect, it } from "vitest";
import { canDiff, diffHunks, foldDiff, lineDiff, MAX_DIFF_CELLS, trimmedDiff, type DiffLine } from "../src/lib/diff.js";

it("refuses a diff whose table would pass the cell cap", () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");
  expect(canDiff("a\nb", "a\nB")).toBe(true);
  expect(canDiff(lines(500), lines(500))).toBe(true);
  expect(500 * 500).toBe(MAX_DIFF_CELLS);
  expect(canDiff(lines(501), lines(500))).toBe(false);
  expect(canDiff(lines(5000), "x")).toBe(true);
});

it("merges touching context and omits unchanged gaps", () => {
  const before = "a\nb\nc\nd\ne\nf\ng";
  const after = "a\nB\nc\nd\ne\nF\ng";
  expect(diffHunks(before, before)).toEqual([]);
  expect(diffHunks(before, after, 1).map((h) => h.map((l) => l.text))).toEqual([
    ["a", "b", "B", "c"],
    ["e", "f", "F", "g"],
  ]);
  expect(diffHunks(before, after, 2)).toHaveLength(1);
});

describe("foldDiff", () => {
  const doc = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`);
  const shape = (parts: ReturnType<typeof foldDiff>) =>
    parts.map((p) => (p.hidden ? `hide ${p.lines.length}` : p.lines.map((l) => (l.kind === "same" ? l.text : `${l.kind[0]} ${l.text}`)).join("|")));

  it("keeps five lines around a one-line change in a long document and hides the rest", () => {
    const before = doc(100);
    const after = [...before];
    after[50] = "line 50 changed";
    const parts = foldDiff(lineDiff(before.join("\n"), after.join("\n")));
    expect(shape(parts)).toEqual([
      "hide 45",
      ["line 45", "line 46", "line 47", "line 48", "line 49", "r line 50", "a line 50 changed", "line 51", "line 52", "line 53", "line 54", "line 55"].join("|"),
      "hide 44",
    ]);
    // Every line is in a part, in order: expanding a gap shows exactly what was hidden.
    expect(parts.flatMap((p) => p.lines)).toEqual(lineDiff(before.join("\n"), after.join("\n")));
  });

  it("shows a one-line addition and removal at the very ends with no gap before or after", () => {
    const before = doc(40);
    const added = foldDiff(lineDiff(before.join("\n"), ["top", ...before].join("\n")));
    expect(added.map((p) => [p.hidden, p.lines.length])).toEqual([[false, 6], [true, 35]]);
    const removed = foldDiff(lineDiff(before.join("\n"), before.slice(0, -1).join("\n")));
    expect(removed.map((p) => [p.hidden, p.lines.length])).toEqual([[true, 34], [false, 6]]);
  });

  it("merges nearby changes whose context overlaps or touches, and keeps far ones apart", () => {
    const before = doc(60);
    const near = [...before];
    near[20] = "x";
    near[28] = "y"; // 7 lines between: contexts overlap
    near[50] = "z";
    const parts = foldDiff(lineDiff(before.join("\n"), near.join("\n")));
    expect(parts.map((p) => (p.hidden ? `hide ${p.lines.length}` : "shown"))).toEqual(["hide 15", "shown", "hide 11", "shown", "hide 4"]);
    expect(parts[1]!.lines.filter((l) => l.kind === "added").map((l) => l.text)).toEqual(["x", "y"]);
  });

  it("shows a single line between two hunks rather than a control to show one line", () => {
    const before = doc(40);
    const after = [...before];
    after[10] = "x";
    after[22] = "y"; // exactly one same line (16) left between the two contexts
    const parts = foldDiff(lineDiff(before.join("\n"), after.join("\n")));
    expect(parts.map((p) => p.hidden)).toEqual([true, false, true]);
    expect(parts[1]!.lines.map((l) => l.text)).toContain("line 16");
  });

  it("hides a whole unchanged text, and hides nothing in a text that is all new", () => {
    expect(foldDiff(lineDiff("a\nb\nc", "a\nb\nc")).map((p) => p.hidden)).toEqual([true]);
    expect(foldDiff([{ kind: "added", text: "a" }, { kind: "added", text: "b" }]).map((p) => p.hidden)).toEqual([false]);
    expect(foldDiff([])).toEqual([]);
  });
});

describe("foldDiff on very large changes", () => {
  it("folds a range over 200k changed lines preceded by a one-line gap without overflowing the stack", () => {
    const lines: DiffLine[] = [
      ...Array.from({ length: 6 }, (_, i): DiffLine => ({ kind: "same", text: `keep ${i}` })),
      ...Array.from({ length: 200_001 }, (_, i): DiffLine => ({ kind: "added", text: `new ${i}` })),
    ];
    const parts = foldDiff(lines);
    expect(parts.map((p) => [p.hidden, p.lines.length])).toEqual([[false, 200_007]]);
  });

  it("folds a too-large edit and a pure insertion after six shared lines", () => {
    const top = Array.from({ length: 6 }, (_, i) => `keep ${i}`).join("\n");
    const many = (w: string) => Array.from({ length: 150_000 }, (_, i) => `${w} ${i}`).join("\n");
    const large = trimmedDiff(`${top}\n${many("old")}`, `${top}\n${many("new")}`);
    expect(large.tooLarge).toBe(true);
    expect(foldDiff(large.lines).map((p) => [p.hidden, p.lines.length])).toEqual([[false, 300_006]]);
    const inserted = trimmedDiff(top, `${top}\n${many("new")}`);
    expect(foldDiff(inserted.lines).map((p) => [p.hidden, p.lines.length])).toEqual([[false, 150_006]]);
  });
});
