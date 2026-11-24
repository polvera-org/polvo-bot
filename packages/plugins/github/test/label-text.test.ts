import { describe, expect, it } from "vitest";

import { parsePrLabel, prLabel } from "../src/label-text.js";

describe("prLabel", () => {
  it("clips a long title to max characters, ellipsis included", () => {
    const label = prLabel("o/r", 1, "x".repeat(50), 10);
    expect(label).toBe("o/r#1: xxxxxxxxx…");
  });

  it("keeps a title of exactly max characters unchanged", () => {
    expect(prLabel("o/r", 1, "x".repeat(10), 10)).toBe(`o/r#1: ${"x".repeat(10)}`);
  });

  it("never splits an emoji at the cut", () => {
    expect(prLabel("o/r", 1, "ab😀cd", 4)).toBe("o/r#1: ab😀…");
  });

  it("treats a max below 1 as 1", () => {
    expect(prLabel("o/r", 1, "abc", 0)).toBe("o/r#1: …");
  });

  it("round-trips through parsePrLabel", () => {
    expect(parsePrLabel(prLabel("o/r", 12, "t"))).toEqual({ repo: "o/r", number: 12 });
  });

  it("round-trips a title that contains '#'", () => {
    expect(parsePrLabel(prLabel("o/r", 3, "fix #2 again"))).toEqual({ repo: "o/r", number: 3 });
  });
});

describe("parsePrLabel", () => {
  it("parses a bare owner/repo#number", () => {
    expect(parsePrLabel("o/r#7")).toEqual({ repo: "o/r", number: 7 });
  });

  it("returns null for text that is not a PR label", () => {
    expect(parsePrLabel("nope")).toBeNull();
    expect(parsePrLabel("o/r#abc")).toBeNull();
    expect(parsePrLabel("o/r#12abc")).toBeNull();
    expect(parsePrLabel("r#12")).toBeNull();
  });
});
