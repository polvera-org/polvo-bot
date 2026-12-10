import { expect, it } from "vitest";
import { canDiff, diffHunks, MAX_DIFF_CELLS } from "../src/lib/diff.js";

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
