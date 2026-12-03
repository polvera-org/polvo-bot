/*
 * A frame as SVG markup, without React: the same parts `PolvoParts` renders (same `data-part`
 * names, same paint), so `collectPolvoNodes` and `paintPolvoParts` work on it too. The `polvo`
 * style uses it for `avatar` and as the first drawing of `mount`.
 */
import {
  polvoBlushColor,
  polvoColor,
  polvoGlyphColor,
  polvoMarkColor,
  type PolvoFrame,
  type PolvoTier,
} from "./engine.js";

const INK = "var(--polvo-char-ink)";
/* accessories and glyph marks off the body take the page's text colour, so they show in dark */
const FG = "var(--polvo-char-fg)";
const ROUND = ' stroke-linecap="round" stroke-linejoin="round"';

const f = (n: number): string => String(Math.round(n * 100) / 100);

const escape = (value: string): string =>
  value.replace(/[&<>"]/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;",
  );

function path(
  part: string,
  d: string,
  style: string,
  o: { sw?: number; round?: boolean } = {},
): string {
  const sw = o.sw === undefined ? "" : ` stroke-width="${f(o.sw)}"`;
  return `<path data-part="${part}" d="${escape(d)}"${sw} style="${escape(style)}"${o.round ? ROUND : ""}/>`;
}

const stroke = (color: string): string => `fill:none;stroke:${color}`;

/** The drawing of one frame, as the children of an `<svg viewBox="0 0 100 100">`. */
export function polvoPartsMarkup(frame: PolvoFrame): string {
  const body = polvoColor(frame.color);
  const { acc, glyph } = frame;
  const ga = glyph?.a ?? null;
  return (
    `<g data-part="root" transform="${escape(frame.transform)}">` +
    path("arms", frame.arms, stroke(polvoColor(frame.armsColor)), {
      sw: frame.sw,
      round: true,
    }) +
    path("back", frame.back, `fill:${FG}`) +
    path("head", frame.head, `fill:${body}`) +
    path("tone", frame.tone, `fill:${polvoColor(frame.color2 || frame.color)}`) +
    path("blush", frame.blush, `fill:${polvoBlushColor(body)}`) +
    path("marks", frame.marks.d, stroke(polvoMarkColor(body)), {
      sw: frame.marks.sw,
      round: true,
    }) +
    path("accFill", acc.fill, `fill:${FG}`) +
    path("accThick", acc.thick, stroke(FG), { sw: acc.thickW, round: true }) +
    path("accThin", acc.thin, stroke(FG), { sw: acc.thinW, round: true }) +
    path("eye0", frame.eyes[0].d, stroke(INK), { sw: frame.eyes[0].sw, round: true }) +
    path("eye1", frame.eyes[1].d, stroke(INK), { sw: frame.eyes[1].sw, round: true }) +
    path("mouth", frame.mouth ? frame.mouth.d : "", `fill:${INK};stroke:${INK}`, {
      sw: frame.mouth ? frame.mouth.sw : 1,
      round: true,
    }) +
    path("brow", frame.brow.d, stroke(INK), { sw: frame.brow.sw, round: true }) +
    path("accInk", acc.ink, stroke(INK), { sw: acc.inkW, round: true }) +
    path(
      "glyphA",
      ga ? ga.d : "",
      `fill:${polvoGlyphColor(ga ? ga.fill : "none")};stroke:${polvoGlyphColor(ga ? ga.stroke : "none")}`,
      { sw: ga ? ga.sw : 0 },
    ) +
    path(
      "glyphB",
      glyph ? glyph.b.d : "",
      `fill:${polvoGlyphColor(glyph ? glyph.b.fill : "none")};stroke:${polvoGlyphColor(glyph ? glyph.b.stroke : "none")}`,
      { sw: glyph ? glyph.b.sw : 0, round: true },
    ) +
    "</g>"
  );
}

export interface PolvoSvgOptions {
  /** Pixel width and height. Absent: the svg fills its box (`100%`). */
  size?: number;
  /** Written as `data-expression` and `data-tier`, as `PolvoCharacter` does. */
  expression?: string;
  tier?: PolvoTier;
}

/**
 * A whole `<svg>` for a frame. Decorative (`aria-hidden`): the element it is put in carries the
 * agent's name. Its colours are the `--polvo-char-*` tokens, so it must be inlined in the page.
 */
export function polvoSvgMarkup(frame: PolvoFrame, o: PolvoSvgOptions = {}): string {
  const size = o.size === undefined ? "100%" : f(o.size);
  const data =
    (o.expression ? ` data-expression="${escape(o.expression)}"` : "") +
    (o.tier ? ` data-tier="${o.tier}"` : "");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" class="polvo-character" viewBox="0 0 100 100"` +
    ` width="${size}" height="${size}" aria-hidden="true" focusable="false"${data}>` +
    polvoPartsMarkup(frame) +
    "</svg>"
  );
}
