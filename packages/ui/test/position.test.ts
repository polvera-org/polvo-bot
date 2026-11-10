import { describe, expect, it } from "vitest";

import { computePosition, type Rect } from "../src/internal/position.js";

const viewport = { width: 1000, height: 800 };
const rect = (top: number, left: number, width: number, height: number): Rect => ({
  top,
  left,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

describe("computePosition", () => {
  it("places below, aligned to the anchor start, when it fits", () => {
    const r = computePosition({
      anchor: rect(100, 200, 120, 40),
      floating: { width: 300, height: 200 },
      viewport,
      placement: "bottom-start",
      gap: 4,
    });
    expect(r).toMatchObject({ top: 144, left: 200, placement: "bottom-start" });
  });

  it("flips above when there is no room below and more room above", () => {
    const r = computePosition({
      anchor: rect(700, 200, 120, 40),
      floating: { width: 300, height: 300 },
      viewport,
      placement: "bottom-start",
      gap: 4,
    });
    expect(r.placement).toBe("top-start");
    expect(r.top).toBe(700 - 4 - 300);
  });

  it("stays on the preferred side when the other side is smaller, capping height", () => {
    const r = computePosition({
      anchor: rect(300, 200, 120, 40),
      floating: { width: 300, height: 600 },
      viewport,
      placement: "bottom-start",
      gap: 4,
    });
    expect(r.placement).toBe("bottom-start");
    expect(r.maxHeight).toBe(800 - 340 - 8);
  });

  it("shifts horizontally to stay inside the viewport", () => {
    const r = computePosition({
      anchor: rect(100, 900, 80, 40),
      floating: { width: 300, height: 100 },
      viewport,
      placement: "bottom-start",
      gap: 4,
    });
    expect(r.left).toBe(1000 - 300 - 4);
    const end = computePosition({
      anchor: rect(100, 10, 80, 40),
      floating: { width: 300, height: 100 },
      viewport,
      placement: "bottom-end",
      gap: 4,
    });
    expect(end.left).toBe(4);
  });
});
