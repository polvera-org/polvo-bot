import { describe, expect, it } from "vitest";

import { parsePrLabel, prLabel } from "../src/label-text.js";

describe("prLabel", () => {
  it("clips a long title to max characters, ellipsis included", () => {
    const label = prLabel("o/r", 1, "x".repeat(50), 10);
    expect(label).toBe("o/r#1: xxxxxxxxx…");
  });

  it("round-trips through parsePrLabel", () => {
    expect(parsePrLabel(prLabel("o/r", 12, "t"))).toEqual({ repo: "o/r", number: 12 });
  });
});
