/*
 * One frame of a `silhouette` character: what the body, the eyes and the mouth draw, as attribute
 * values, and the same as SVG markup. Pure apart from `paintSilhouette`, which writes a frame onto
 * the parts of a drawing already on the page. No raw colours: the body is a `--polvo-char-sil-*`
 * token and the face `--polvo-char-ink`.
 *
 * The face is the same on every shape: two upright ink pills, no mouth at rest. An eye is one
 * quadratic stroke with round ends (start, control, end, width), so every eye shape (open, shut,
 * ^ happy, droopy, wide) is the same four numbers and one blends into the next by mixing them.
 */
import { silhouetteColor, type SilhouetteSpec } from "./look.js";
import { SILHOUETTE_SHAPE_TABLE, silhouetteOutline, type SilhouetteFace } from "./shapes.js";

type XY = readonly [number, number];

export interface SilhouetteEye {
  p0: XY;
  p1: XY;
  p2: XY;
  /** Stroke width. */
  sw: number;
}

export type SilhouetteEyeName = "open" | "closed" | "happy" | "sad" | "wide" | "low";

/** What moves from frame to frame. Every field may be left out: a still, resting face. */
export interface SilhouetteMotion {
  /** Left and right eye. */
  eyes?: readonly [SilhouetteEye, SilhouetteEye];
  /** Where the face has moved to, from its rest (drawing units). */
  gaze?: XY;
  /** Mouth opening, 0 (none) to 1. */
  mouth?: number;
  /** Up and down, drawing units. */
  bob?: number;
  /** Degrees, over the look's own tilt. */
  tilt?: number;
  /** The body layer: moved and skewed (degrees) away from a close pointer. */
  body?: { dx: number; dy: number; skew: number };
  /** The face layer's scale: above 1 when it comes forward. */
  faceScale?: number;
}

export interface SilhouetteParts {
  root: string;
  body: string;
  shape: string;
  fill: string;
  face: string;
  eye0: { d: string; sw: string };
  eye1: { d: string; sw: string };
  mouth: { d: string; sw: string };
}

const fmt = (n: number): string => String(Math.round(n * 100) / 100);

/** The face of a spec's shape. */
export function silhouetteFace(spec: SilhouetteSpec): SilhouetteFace {
  return SILHOUETTE_SHAPE_TABLE[spec.shape].face;
}

/**
 * Eye width and height in drawing units for a rendered size. Small drawings get chunkier eyes, so
 * a 24 px avatar still has a face.
 */
export function silhouetteEyeSize(px: number, k = 1): { w: number; h: number } {
  const w = Math.max(6.6, Math.min(10.5, 230 / Math.max(px, 1))) * k;
  return { w, h: w * (px <= 32 ? 1.9 : 2.15) };
}

/** One eye in a named shape, around its own centre. `side` 0 is the left eye. */
export function silhouetteEye(name: SilhouetteEyeName, w: number, h: number, side: 0 | 1): SilhouetteEye {
  const left = side === 0;
  switch (name) {
    case "closed":
      return { p0: [-0.55 * w, 0.18 * h], p1: [0, 0.2 * h], p2: [0.55 * w, 0.18 * h], sw: 0.46 * w };
    case "happy":
      return { p0: [-0.62 * w, 0.14 * h], p1: [0, -0.46 * h], p2: [0.62 * w, 0.14 * h], sw: 0.5 * w };
    case "sad":
      return {
        p0: [-0.5 * w, (left ? 0.1 : -0.12) * h],
        p1: [0, 0],
        p2: [0.5 * w, (left ? -0.12 : 0.1) * h],
        sw: 0.5 * w,
      };
    case "wide":
      return { p0: [0, -0.32 * h], p1: [0, 0], p2: [0, 0.32 * h], sw: w * 1.1 };
    case "low":
      return { p0: [0, -0.06 * h], p1: [0, 0.02 * h], p2: [0, 0.1 * h], sw: w };
    case "open":
      return { p0: [0, -(h - w) / 2], p1: [0, 0], p2: [0, (h - w) / 2], sw: w };
  }
}

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const mixXY = (a: XY, b: XY, t: number): XY => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

/** `a` blended toward `b`, 0..1. */
export function mixSilhouetteEye(a: SilhouetteEye, b: SilhouetteEye, t: number): SilhouetteEye {
  return { p0: mixXY(a.p0, b.p0, t), p1: mixXY(a.p1, b.p1, t), p2: mixXY(a.p2, b.p2, t), sw: mix(a.sw, b.sw, t) };
}

const eyePath = (e: SilhouetteEye, x: number, y: number): string =>
  `M${fmt(x + e.p0[0])} ${fmt(y + e.p0[1])}Q${fmt(x + e.p1[0])} ${fmt(y + e.p1[1])} ${fmt(x + e.p2[0])} ${fmt(y + e.p2[1])}`;

/** What a frame draws, as attribute values. `px` is the rendered size (it sizes the eyes). */
export function silhouetteParts(spec: SilhouetteSpec, px: number, m: SilhouetteMotion = {}): SilhouetteParts {
  const face = silhouetteFace(spec);
  const { w, h } = silhouetteEyeSize(px, face.k * spec.eyes);
  /* bigger eyes sit a little further apart */
  const gap = face.gap * Math.max(1, (w / 6.6) * 0.9);
  const eyes = m.eyes ?? [silhouetteEye("open", w, h, 0), silhouetteEye("open", w, h, 1)];
  const [gx, gy] = m.gaze ?? [0, 0];
  const body = m.body ?? { dx: 0, dy: 0, skew: 0 };
  const scale = m.faceScale ?? 1;
  const mouth = Math.min(1, Math.max(0, m.mouth ?? 0));
  const my = face.y + h * 0.5 + 3.2;
  return {
    root: `translate(0 ${fmt(m.bob ?? 0)}) rotate(${fmt(spec.tilt + (m.tilt ?? 0))} 50 58)`,
    body: `translate(${fmt(50 + body.dx)} ${fmt(58 + body.dy)}) skewX(${fmt(body.skew)}) translate(-50 -58)`,
    shape: silhouetteOutline(spec.shape, spec.wobble),
    fill: silhouetteColor(spec.color),
    face:
      `translate(${fmt(face.x + gx)} ${fmt(face.y + gy)}) scale(${fmt(scale)})` +
      ` translate(${fmt(-face.x)} ${fmt(-face.y)})`,
    eye0: { d: eyePath(eyes[0], face.x - gap, face.y), sw: fmt(eyes[0].sw) },
    eye1: { d: eyePath(eyes[1], face.x + gap, face.y), sw: fmt(eyes[1].sw) },
    mouth: {
      d:
        mouth > 0.02
          ? `M${fmt(face.x - 0.6 - mouth * 1.6)} ${fmt(my)}L${fmt(face.x + 0.6 + mouth * 1.6)} ${fmt(my)}`
          : "",
      sw: fmt(2.4 + mouth * 5.4),
    },
  };
}

const INK = "fill:none;stroke:var(--polvo-char-ink)";
const ROUND = ' stroke-linecap="round" stroke-linejoin="round"';

const stroke = (part: string, s: { d: string; sw: string }): string =>
  `<path data-part="${part}" d="${s.d}" stroke-width="${s.sw}" style="${INK}"${ROUND}/>`;

export interface SilhouetteSvgOptions {
  /** Pixel width and height. Absent: the svg fills its box (`100%`). */
  size?: number;
}

/**
 * A whole `<svg>`. Decorative (`aria-hidden`): the element it is put in carries the agent's name.
 * Its colours are tokens, so it must be inlined in the page. Built from numbers, shape ids and
 * colour names only, so it needs no escaping.
 */
export function silhouetteSvgMarkup(spec: SilhouetteSpec, px: number, m?: SilhouetteMotion, o: SilhouetteSvgOptions = {}): string {
  const size = o.size === undefined ? "100%" : fmt(o.size);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" class="polvo-character polvo-silhouette" viewBox="0 0 100 100"` +
    ` width="${size}" height="${size}" aria-hidden="true" focusable="false" data-shape="${spec.shape}">` +
    silhouettePartsMarkup(spec, px, m) +
    "</svg>"
  );
}

/** The drawing as the children of an `<svg viewBox="0 0 100 100">` (for a logo or an icon). */
export function silhouettePartsMarkup(spec: SilhouetteSpec, px: number, m?: SilhouetteMotion): string {
  const p = silhouetteParts(spec, px, m);
  return (
    `<g data-part="root" transform="${p.root}">` +
    `<g data-part="body" transform="${p.body}"><path data-part="shape" d="${p.shape}" style="fill:${p.fill}"/></g>` +
    `<g data-part="face" transform="${p.face}">` +
    stroke("eye0", p.eye0) +
    stroke("eye1", p.eye1) +
    stroke("mouth", p.mouth) +
    "</g></g>"
  );
}

export interface SilhouetteNodes {
  root: Element;
  body: Element;
  face: Element;
  eye0: Element;
  eye1: Element;
  mouth: Element;
}

/** The parts of a drawing made by `silhouetteSvgMarkup`, or null if one is missing. */
export function collectSilhouetteNodes(svg: Element): SilhouetteNodes | null {
  const q = (part: string) => svg.querySelector(`[data-part="${part}"]`);
  const [root, body, face, eye0, eye1, mouth] = ["root", "body", "face", "eye0", "eye1", "mouth"].map(q);
  if (!root || !body || !face || !eye0 || !eye1 || !mouth) return null;
  return { root, body, face, eye0, eye1, mouth };
}

/** Write a frame onto the parts. The outline and colour do not change, so they are not touched. */
export function paintSilhouette(n: SilhouetteNodes, p: SilhouetteParts): void {
  n.root.setAttribute("transform", p.root);
  n.body.setAttribute("transform", p.body);
  n.face.setAttribute("transform", p.face);
  for (const part of ["eye0", "eye1", "mouth"] as const) {
    n[part].setAttribute("d", p[part].d);
    n[part].setAttribute("stroke-width", p[part].sw);
  }
}
