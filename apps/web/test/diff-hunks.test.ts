import { expect, it } from "vitest";
import { diffHunks } from "../src/lib/diff.js";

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
