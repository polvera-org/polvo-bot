/*
 * Painting a frame: once as React elements (the first, still drawing, which also serves where no
 * script runs), and then straight onto those elements for every frame after. Colours are CSS
 * values from the `--polvo-char-*` tokens, set as styles so they can be custom properties.
 */
import type { CSSProperties } from "react";

import { polvoColor, polvoGlyphColor, type PolvoFrame } from "./engine.js";

const INK = "var(--polvo-char-ink)";
/* accessories and glyph marks off the body take the page's text colour, so they show in dark */
const FG = "var(--polvo-char-fg)";

/* blush is a warmer shade of the body, freckles a deeper one: both come from tokens, no raw colour */
const blushOf = (body: string) => `color-mix(in oklab, ${body} 55%, var(--polvo-char-blush))`;
const markOf = (body: string) => `color-mix(in oklab, ${body} 45%, var(--polvo-char-ink))`;

const f = (n: number): string => String(Math.round(n * 100) / 100);

const ROUND = { strokeLinecap: "round", strokeLinejoin: "round" } as const;
const stroke = (color: string): CSSProperties => ({ fill: "none", stroke: color });

/** The drawing of one frame, as the children of an `<svg viewBox="0 0 100 100">`. */
export function PolvoParts({ frame }: { frame: PolvoFrame }) {
  const body = polvoColor(frame.color);
  const { acc, glyph } = frame;
  return (
    <g data-part="root" transform={frame.transform}>
      <path
        data-part="arms"
        d={frame.arms}
        strokeWidth={f(frame.sw)}
        style={stroke(polvoColor(frame.armsColor))}
        {...ROUND}
      />
      <path data-part="back" d={frame.back} style={{ fill: FG }} />
      <path data-part="head" d={frame.head} style={{ fill: body }} />
      <path data-part="tone" d={frame.tone} style={{ fill: polvoColor(frame.color2 || frame.color) }} />
      <path data-part="blush" d={frame.blush} style={{ fill: blushOf(body) }} />
      <path
        data-part="marks"
        d={frame.marks.d}
        strokeWidth={f(frame.marks.sw)}
        style={stroke(markOf(body))}
        {...ROUND}
      />
      <path data-part="accFill" d={acc.fill} style={{ fill: FG }} />
      <path
        data-part="accThick"
        d={acc.thick}
        strokeWidth={f(acc.thickW)}
        style={stroke(FG)}
        {...ROUND}
      />
      <path
        data-part="accThin"
        d={acc.thin}
        strokeWidth={f(acc.thinW)}
        style={stroke(FG)}
        {...ROUND}
      />
      <path
        data-part="eye0"
        d={frame.eyes[0].d}
        strokeWidth={f(frame.eyes[0].sw)}
        style={stroke(INK)}
        {...ROUND}
      />
      <path
        data-part="eye1"
        d={frame.eyes[1].d}
        strokeWidth={f(frame.eyes[1].sw)}
        style={stroke(INK)}
        {...ROUND}
      />
      <path
        data-part="mouth"
        d={frame.mouth ? frame.mouth.d : ""}
        strokeWidth={f(frame.mouth ? frame.mouth.sw : 1)}
        style={{ fill: INK, stroke: INK }}
        {...ROUND}
      />
      <path
        data-part="brow"
        d={frame.brow.d}
        strokeWidth={f(frame.brow.sw)}
        style={stroke(INK)}
        {...ROUND}
      />
      <path
        data-part="accInk"
        d={acc.ink}
        strokeWidth={f(acc.inkW)}
        style={stroke(INK)}
        {...ROUND}
      />
      <path
        data-part="glyphA"
        d={glyph?.a ? glyph.a.d : ""}
        strokeWidth={f(glyph?.a ? glyph.a.sw : 0)}
        style={{
          fill: polvoGlyphColor(glyph?.a ? glyph.a.fill : "none"),
          stroke: polvoGlyphColor(glyph?.a ? glyph.a.stroke : "none"),
        }}
      />
      <path
        data-part="glyphB"
        d={glyph ? glyph.b.d : ""}
        strokeWidth={f(glyph ? glyph.b.sw : 0)}
        style={{
          fill: polvoGlyphColor(glyph ? glyph.b.fill : "none"),
          stroke: polvoGlyphColor(glyph ? glyph.b.stroke : "none"),
        }}
        {...ROUND}
      />
    </g>
  );
}

const PART_NAMES = [
  "root",
  "arms",
  "back",
  "head",
  "tone",
  "blush",
  "marks",
  "accFill",
  "accThick",
  "accThin",
  "eye0",
  "eye1",
  "mouth",
  "brow",
  "accInk",
  "glyphA",
  "glyphB",
] as const;
type PartName = (typeof PART_NAMES)[number];

/** The elements `PolvoParts` rendered, by name, each with what was last written to it. */
export type PolvoNodes = Record<PartName, { el: SVGElement; last: Record<string, string> }>;

/** Find the parts inside a rendered `<svg>`. Null when the drawing is not there. */
export function collectPolvoNodes(svg: SVGSVGElement): PolvoNodes | null {
  const nodes: Partial<PolvoNodes> = {};
  for (const name of PART_NAMES) {
    const el = svg.querySelector<SVGElement>(`[data-part="${name}"]`);
    if (!el) return null;
    nodes[name] = { el, last: {} };
  }
  return nodes as PolvoNodes;
}

/* Only touch the DOM when a value changed: most parts hold still on most frames. */
function attr(node: PolvoNodes[PartName], name: string, value: string): void {
  if (node.last[name] === value) return;
  node.last[name] = value;
  node.el.setAttribute(name, value);
}
function paint(node: PolvoNodes[PartName], prop: "fill" | "stroke", value: string): void {
  const key = `style:${prop}`;
  if (node.last[key] === value) return;
  node.last[key] = value;
  node.el.style.setProperty(prop, value);
}

/** Write a frame onto the rendered parts. */
export function paintPolvoParts(n: PolvoNodes, frame: PolvoFrame): void {
  const body = polvoColor(frame.color);
  const { acc, glyph } = frame;
  attr(n.root, "transform", frame.transform);
  attr(n.arms, "d", frame.arms);
  attr(n.arms, "stroke-width", f(frame.sw));
  paint(n.arms, "stroke", polvoColor(frame.armsColor));
  attr(n.back, "d", frame.back);
  attr(n.head, "d", frame.head);
  paint(n.head, "fill", body);
  attr(n.tone, "d", frame.tone);
  paint(n.tone, "fill", polvoColor(frame.color2 || frame.color));
  attr(n.blush, "d", frame.blush);
  paint(n.blush, "fill", blushOf(body));
  attr(n.marks, "d", frame.marks.d);
  attr(n.marks, "stroke-width", f(frame.marks.sw));
  paint(n.marks, "stroke", markOf(body));
  attr(n.brow, "d", frame.brow.d);
  attr(n.brow, "stroke-width", f(frame.brow.sw));
  attr(n.accFill, "d", acc.fill);
  attr(n.accThick, "d", acc.thick);
  attr(n.accThick, "stroke-width", f(acc.thickW));
  attr(n.accThin, "d", acc.thin);
  attr(n.accThin, "stroke-width", f(acc.thinW));
  attr(n.eye0, "d", frame.eyes[0].d);
  attr(n.eye0, "stroke-width", f(frame.eyes[0].sw));
  attr(n.eye1, "d", frame.eyes[1].d);
  attr(n.eye1, "stroke-width", f(frame.eyes[1].sw));
  attr(n.mouth, "d", frame.mouth ? frame.mouth.d : "");
  attr(n.mouth, "stroke-width", f(frame.mouth ? frame.mouth.sw : 1));
  attr(n.accInk, "d", acc.ink);
  attr(n.accInk, "stroke-width", f(acc.inkW));
  attr(n.glyphA, "d", glyph?.a ? glyph.a.d : "");
  attr(n.glyphB, "d", glyph ? glyph.b.d : "");
  if (glyph) {
    if (glyph.a) {
      paint(n.glyphA, "fill", polvoGlyphColor(glyph.a.fill));
      paint(n.glyphA, "stroke", polvoGlyphColor(glyph.a.stroke));
      attr(n.glyphA, "stroke-width", f(glyph.a.sw));
    }
    paint(n.glyphB, "fill", polvoGlyphColor(glyph.b.fill));
    paint(n.glyphB, "stroke", polvoGlyphColor(glyph.b.stroke));
    attr(n.glyphB, "stroke-width", f(glyph.b.sw));
  }
}
