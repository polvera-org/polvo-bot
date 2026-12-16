import { readFileSync } from "node:fs";
import { join } from "node:path";

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PaneGlyph, type PaneGlyphRect } from "../src/index.js";

// two panes side by side, then the second split to the right: 0.5, 0.25, 0.25 (the mockup's script)
const ROW: PaneGlyphRect[] = [
  { id: "a", x: 0, y: 0, w: 0.5, h: 1 },
  { id: "b", x: 0.5, y: 0, w: 0.25, h: 1 },
  { id: "c", x: 0.75, y: 0, w: 0.25, h: 1 },
];

const svg = (c: HTMLElement) => c.querySelector("svg")!;
const rects = (c: HTMLElement) => Array.from(c.querySelectorAll("rect"));

describe("PaneGlyph", () => {
  it("draws one rect per pane on a 20 x 16 box, inset by 0.6", () => {
    const { container } = render(<PaneGlyph rects={ROW} active={["a"]} />);
    expect(svg(container)).toHaveAttribute("viewBox", "0 0 20 16");
    const r = rects(container);
    expect(r).toHaveLength(3);
    expect(r.map((n) => [n.getAttribute("x"), n.getAttribute("width")])).toEqual([
      ["0.6", "8.8"],
      ["10.6", "3.8"],
      ["15.6", "3.8"],
    ]);
    expect(r[0]).toHaveAttribute("y", "0.6");
    expect(r[0]).toHaveAttribute("height", "14.8");
  });

  it("stacks rows: a column split reads top to bottom", () => {
    const { container } = render(
      <PaneGlyph
        rects={[
          { id: "a", x: 0, y: 0, w: 1, h: 0.5 },
          { id: "b", x: 0, y: 0.5, w: 1, h: 0.5 },
        ]}
        active={["b"]}
      />,
    );
    const r = rects(container);
    expect(r[1]).toHaveAttribute("y", "8.6");
    expect(r[1]).toHaveAttribute("height", "6.8");
  });

  it("the active panes are solid and the rest 38%", () => {
    const { container } = render(<PaneGlyph rects={ROW} active={["a", "c"]} />);
    expect(rects(container).map((n) => n.getAttribute("opacity"))).toEqual(["1", "0.38", "1"]);
  });

  it("with nothing active, none is solid", () => {
    const { container } = render(<PaneGlyph rects={ROW} active={[]} />);
    expect(rects(container).every((n) => n.getAttribute("opacity") === "0.38")).toBe(true);
  });

  it("a tiny pane keeps at least one unit so it never vanishes", () => {
    const { container } = render(
      <PaneGlyph rects={[{ id: "a", x: 0, y: 0, w: 0.01, h: 0.01 }]} active={["a"]} />,
    );
    expect(Number(rects(container)[0]!.getAttribute("width"))).toBeGreaterThanOrEqual(1);
    expect(Number(rects(container)[0]!.getAttribute("height"))).toBeGreaterThanOrEqual(1);
  });

  it("is sized by `size` (the width; height is 0.8 of it) and defaults to 20", () => {
    const { container, rerender } = render(<PaneGlyph rects={ROW} active={[]} />);
    expect(svg(container)).toHaveAttribute("width", "20");
    expect(svg(container)).toHaveAttribute("height", "16");
    rerender(<PaneGlyph rects={ROW} active={[]} size={30} />);
    expect(svg(container)).toHaveAttribute("width", "30");
    expect(svg(container)).toHaveAttribute("height", "24");
  });

  it("is decorative unless it has a label, and takes its colour from currentColor", () => {
    const { container, rerender } = render(<PaneGlyph rects={ROW} active={[]} />);
    expect(svg(container)).toHaveAttribute("aria-hidden", "true");
    expect(svg(container)).toHaveAttribute("fill", "currentColor");
    rerender(<PaneGlyph rects={ROW} active={[]} label="Layout, 3 panes" />);
    expect(svg(container)).not.toHaveAttribute("aria-hidden");
    expect(svg(container)).toHaveAttribute("role", "img");
    expect(svg(container)).toHaveAttribute("aria-label", "Layout, 3 panes");
  });

  it("uses tokens only", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../src/components/PaneGlyph/PaneGlyph.css"),
      "utf8",
    );
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});
