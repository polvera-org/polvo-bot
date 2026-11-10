/*
 * Traits → octopus geometry for AgentAvatar. Pure and deterministic: no DOM, no colors.
 *
 * Built like polvera's rig (packages/engine/polvera.js in company-in-a-box), simplified for an
 * icon: one mantle, back arms in a quieter tone whose roots sit inside the mantle and whose tips
 * rest low like legs, and four front arms in the body tone that merge with the mantle so the body
 * reads as one thing. Painter's order: back arms → mantle → marking → front arms → face.
 * Coordinates are a 100×100 user space (y down); each tier crops it with its own viewBox.
 *
 * PIXEL BUDGET
 *
 * The avatar lives mostly in a chat list (36–48px) and in message bubbles (24–32px), so 24, 32,
 * 40 and 48px are the design sizes; 96–128px is the occasional preview. The face carries the
 * expression, so it gets the budget. Rule: a line under ~2px or a shape under ~3px across at
 * 1x (one CSS px = one device px; 2x screens double every number) does not read; such a feature
 * is enlarged, simplified or dropped at that size. So the face is specified in pixels at each
 * tier's smallest size (`designPx`) and converted to user units, rather than drawn at 128px and
 * shrunk (the earlier drawing gave a 24px avatar 3.4px eyes, a 1.0px closed-eye line and no
 * mouth, and a 32px one a 0.8px mouth line).
 *
 * Minimums across every seed, eye shape and mouth shape, at 1x (`faceBudget` measures these and
 * test/AgentAvatar.test.tsx enforces them at 24, 32, 40 and 48px):
 *
 *   size  tier   px/unit  open eye ⌀  line  eye clear gap  eye→mouth  smile w  marking   arms
 *   24    tiny   0.32     4.4         2.0   1.2            1.0        7.0      dropped   4 front, root 4.6px; no back
 *   32    small  0.37     5.0         2.0   1.2            1.2        7.0      ≥3.7      4 front + 2 back (legs)
 *   40    small  0.47     6.2         2.5   1.4            1.5        8.8      ≥4.7      "
 *   48    small  0.56     7.5         3.0   1.7            1.8        10.5     ≥5.6      "
 *   56+   full   0.56     6.4         2.2   1.7            1.8        8.0      ≥6.5      4 front + 4 back
 *
 * (The eye gap minimum is a tall dome with closed arcs; most faces get 2.2–3.6px.) `xs` (20px)
 * shares the tiny drawing at 0.83×: lines 1.7px, eyes 3.7px. Prefer `sm` (24px) where it fits.
 *
 * What that buys:
 * - Head-to-body: below full detail the mantle is 8–16% wider (the tall dome is widened to hold
 *   the face), arms are 20–40% shorter and 20–35% thicker, and the viewBox crops tighter. The
 *   eye pair spans ~46% of the width at 24px (was ~37%) and ~40% at 32px (was ~32%).
 * - Expression: eyes and mouth come from small sets chosen to differ in silhouette, not in
 *   detail (traits.ts), and the test rasterises every pair at 24px to prove they differ.
 * - Horizontal 2px lines (the `focus` dash, the flat mouth) are snapped to the pixel grid at the
 *   design size, so they cover two rows instead of smearing over three.
 * - Noise: tiny drops back arms and markings; small keeps only the outer pair of back arms as
 *   legs; a marking is drawn only when it is ≥3px across and keeps clear space above the face.
 */

import type {
  AgentAvatarEyeShape,
  AgentAvatarFace,
  AgentAvatarMouthShape,
  AgentAvatarTraits,
} from "./traits.js";

/** `tiny` ≤ 28px, `small` ≤ 52px, `full` above. */
export type AgentAvatarDetail = "tiny" | "small" | "full";

export type Point = readonly [number, number];

export interface ViewBox {
  x: number;
  y: number;
  size: number;
}

export interface ArmShape {
  d: string;
  /** Root, inside the mantle: the pivot for the sway. */
  root: Point;
  /** Outline points before smoothing (the smoothed path stays inside their hull). */
  outline: readonly Point[];
  /** The arm raised by the `raise` pose (waiting). */
  raised?: boolean;
}

/**
 * One painted piece of the face. `points` are the sampled outline (fill) or centre line (stroke),
 * so the face can be measured and rasterised without parsing `d`.
 */
export type FacePart =
  | { kind: "ellipse"; cx: number; cy: number; rx: number; ry: number }
  | { kind: "stroke"; d: string; points: readonly Point[]; width: number }
  | { kind: "fill"; d: string; points: readonly Point[] };

export interface Glint {
  cx: number;
  cy: number;
  r: number;
}

export interface EyeShape {
  shape: AgentAvatarEyeShape | "closed";
  cx: number;
  cy: number;
  /** An open eye: it blinks when animated. */
  open: boolean;
  parts: readonly FacePart[];
  /** A knockout highlight in the body tone (full detail, open eyes only). */
  glint?: Glint;
}

export interface MouthShape {
  shape: AgentAvatarMouthShape;
  part: FacePart;
}

export type MarkingShape =
  | { kind: "path"; d: string; box: Box }
  | { kind: "circle"; cx: number; cy: number; r: number; box: Box };

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OctopusGeometry {
  detail: AgentAvatarDetail;
  viewBox: ViewBox;
  face: AgentAvatarFace;
  mantle: string;
  mantleOutline: readonly Point[];
  backArms: readonly ArmShape[];
  frontArms: readonly ArmShape[];
  marking: MarkingShape | null;
  eyes: readonly EyeShape[];
  mouth: MouthShape;
  /** Lean in degrees around `pivot` (the `tilt` pose); 0 when upright. */
  tilt: number;
  pivot: Point;
}

const CX = 50;
/** Skirt line: the bottom of the mantle, where the arms leave it. */
const SKIRT = 64;

interface Tier {
  viewBox: ViewBox;
  /** The smallest size this tier is drawn for. Every face minimum is checked here. */
  designPx: number;
  /** Mantle width multiplier: a bigger head carries a bigger face. */
  headScale: number;
  armLen: number;
  armWidth: number;
  armCurl: number;
  /** Back-arm rows drawn: 0 none, 1 the outer pair, 2 all four. */
  backRows: 0 | 1 | 2;
  markings: boolean;
  glint: boolean;
  /** Face, in px at `designPx` (converted to user units below). */
  face: {
    eyeR: number;
    /** Clear space between the two eyes for eyeGap 0, 1, 2. */
    eyeGaps: readonly [number, number, number];
    stroke: number;
    /** Clear space between the eyes' resting bottom and the mouth's top. */
    eyeToMouth: number;
    /** Mouth width, stroke included. */
    mouthW: number;
    /** Clear space kept between a marking and the face. */
    markClear: number;
  };
  /** Eye centre line, user units. */
  eyeY: number;
}

export const AGENT_AVATAR_TIERS: Record<AgentAvatarDetail, Tier> = {
  tiny: {
    viewBox: { x: 12, y: 5, size: 76 },
    designPx: 24,
    headScale: 1.16,
    armLen: 0.6,
    armWidth: 1.35,
    armCurl: 0.6,
    backRows: 0,
    markings: false,
    glint: false,
    face: {
      eyeR: 2.2,
      eyeGaps: [2.2, 2.8, 3.4],
      stroke: 2,
      eyeToMouth: 1.2,
      mouthW: 7,
      markClear: 2,
    },
    eyeY: 40,
  },
  small: {
    viewBox: { x: 7, y: 1, size: 86 },
    designPx: 32,
    headScale: 1.08,
    armLen: 0.8,
    armWidth: 1.2,
    armCurl: 0.85,
    backRows: 1,
    markings: true,
    glint: false,
    face: {
      eyeR: 2.5,
      eyeGaps: [2.4, 3, 3.6],
      stroke: 2,
      eyeToMouth: 1.4,
      mouthW: 7,
      markClear: 1.6,
    },
    eyeY: 42,
  },
  full: {
    viewBox: { x: 0, y: 0, size: 100 },
    designPx: 56,
    headScale: 1,
    armLen: 1,
    armWidth: 1,
    armCurl: 1,
    backRows: 2,
    markings: true,
    glint: true,
    face: {
      eyeR: 3.2,
      eyeGaps: [3.6, 4.6, 5.6],
      stroke: 2.2,
      eyeToMouth: 2,
      mouthW: 8,
      markClear: 2,
    },
    eyeY: 45,
  },
};

/** Kept for callers of the earlier API: the viewBox of each tier. */
export const AGENT_AVATAR_VIEWBOX: Record<AgentAvatarDetail, ViewBox> = {
  tiny: AGENT_AVATAR_TIERS.tiny.viewBox,
  small: AGENT_AVATAR_TIERS.small.viewBox,
  full: AGENT_AVATAR_TIERS.full.viewBox,
};

const r1 = (n: number) => Math.round(n * 10) / 10;
const rad = (deg: number) => (deg * Math.PI) / 180;
const pt = (p: Point) => `${r1(p[0])} ${r1(p[1])}`;

/** Smooth closed curve through `points` (Catmull-Rom → cubic Béziers). Used for the mantle. */
function closedCurve(points: readonly Point[]): string {
  const n = points.length;
  const p = (i: number): Point => points[((i % n) + n) % n] ?? [CX, CX];
  let d = `M${pt(p(0))}`;
  for (let i = 0; i < n; i += 1) {
    const [x0, y0] = p(i - 1);
    const [x1, y1] = p(i);
    const [x2, y2] = p(i + 1);
    const [x3, y3] = p(i + 2);
    d += `C${r1(x1 + (x2 - x0) / 6)} ${r1(y1 + (y2 - y0) / 6)} ${r1(x2 - (x3 - x1) / 6)} ${r1(y2 - (y3 - y1) / 6)} ${pt([x2, y2])}`;
  }
  return `${d}Z`;
}

/** Closed outline smoothed with quadratic curves through edge midpoints (stays inside the hull). */
function smoothPolygon(points: readonly Point[]): string {
  const n = points.length;
  const p = (i: number): Point => points[((i % n) + n) % n] ?? [CX, CX];
  const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  let d = `M${pt(mid(p(-1), p(0)))}`;
  for (let i = 0; i < n; i += 1) d += `Q${pt(p(i))} ${pt(mid(p(i), p(i + 1)))}`;
  return `${d}Z`;
}

/* ---- face path builder: one `d` plus the sampled points behind it ---- */

type Seg = { q: Point; to: Point } | { to: Point };

function trace(start: Point, segs: readonly Seg[], closed: boolean) {
  let d = `M${pt(start)}`;
  const points: Point[] = [start];
  let from = start;
  for (const seg of segs) {
    if ("q" in seg) {
      d += `Q${pt(seg.q)} ${pt(seg.to)}`;
      for (let i = 1; i <= 8; i += 1) {
        const t = i / 8;
        const a = (1 - t) * (1 - t);
        const b = 2 * (1 - t) * t;
        const c = t * t;
        points.push([
          a * from[0] + b * seg.q[0] + c * seg.to[0],
          a * from[1] + b * seg.q[1] + c * seg.to[1],
        ]);
      }
    } else {
      d += `L${pt(seg.to)}`;
      points.push(seg.to);
    }
    from = seg.to;
  }
  return { d: closed ? `${d}Z` : d, points };
}

const strokePart = (start: Point, segs: readonly Seg[], width: number): FacePart => ({
  kind: "stroke",
  ...trace(start, segs, false),
  width: r1(width),
});
const fillPart = (start: Point, segs: readonly Seg[]): FacePart => ({
  kind: "fill",
  ...trace(start, segs, true),
});
const ellipsePart = (cx: number, cy: number, rx: number, ry: number): FacePart => ({
  kind: "ellipse",
  cx: r1(cx),
  cy: r1(cy),
  rx: r1(rx),
  ry: r1(ry),
});

/** A bowl: flat top edge from x-w to x+w at `top`, rounded bottom at `bottom`. */
const bowl = (x: number, w: number, top: number, bottom: number): FacePart =>
  fillPart(
    [x - w, top],
    [
      { to: [x + w, top] },
      { q: [x + w, bottom], to: [x, bottom] },
      { q: [x - w, bottom], to: [x - w, top] },
    ],
  );

/* ---- mantle ---- */

/** Right half, apex to bottom centre, as [fraction of height, fraction of half-width]. */
type Profile = readonly (readonly [number, number])[];
const PROFILE_ROUND: Profile = [
  [0, 0],
  [0.02, 0.5],
  [0.15, 0.86],
  [0.38, 1],
  [0.62, 0.95],
  [0.84, 0.84],
  [0.97, 0.95],
  [1.03, 0.6],
  [0.99, 0],
];
const PROFILE_PEAR: Profile = [
  [0, 0],
  [0.03, 0.42],
  [0.18, 0.7],
  [0.42, 0.88],
  [0.66, 1],
  [0.84, 0.95],
  [0.97, 1.02],
  [1.03, 0.62],
  [0.99, 0],
];
const PROFILE_WIDE: Profile = [
  [0, 0],
  [0.03, 0.55],
  [0.2, 0.9],
  [0.45, 1],
  [0.7, 0.96],
  [0.86, 0.88],
  [0.97, 0.96],
  [1.03, 0.6],
  [0.99, 0],
];

const MANTLES: Record<AgentAvatarTraits["body"], { top: number; hw: number; profile: Profile }> = {
  round: { top: 10, hw: 25, profile: PROFILE_ROUND },
  tall: { top: 4, hw: 21.5, profile: PROFILE_ROUND },
  wide: { top: 17, hw: 30, profile: PROFILE_WIDE },
  pear: { top: 9, hw: 25, profile: PROFILE_PEAR },
};

function mantleTop(traits: AgentAvatarTraits, tier: Tier): number {
  // the tighter tiers crop the top, so the tall dome is lowered a little to stay in frame
  return Math.max(MANTLES[traits.body].top, tier.viewBox.y + 1);
}

/**
 * Mantle half-width in a tier. Below full detail even the tall dome is widened to hold two eyes
 * with a clear gap and a rim of body around them; it stays the tallest silhouette.
 */
function headHalfWidth(baseHw: number, tier: Tier): number {
  return (tier.headScale > 1 ? Math.max(baseHw, 24) : baseHw) * tier.headScale;
}

function mantleOutline(traits: AgentAvatarTraits, tier: Tier): Point[] {
  const { hw: baseHw, profile } = MANTLES[traits.body];
  const top = mantleTop(traits, tier);
  const hw = headHalfWidth(baseHw, tier);
  const h = SKIRT - top;
  const w = (i: number) => (traits.wobble[i] ?? 0) * 0.9;
  const right: Point[] = profile.map(([fy, fx], i) => {
    const end = i === 0 || i === profile.length - 1;
    return [CX + fx * hw + (end ? 0 : w(i)), top + fy * h + (end ? 0 : w(i + 8))];
  });
  const left: Point[] = profile
    .slice(1, -1)
    .reverse()
    .map(([fy, fx], k) => {
      const i = profile.length - 2 - k;
      // mirrored, with its own small jitter so the mantle isn't perfectly symmetric
      return [CX - fx * hw - w(15 - i), top + fy * h + w(i + 8) * 0.5];
    });
  return [...right, ...left];
}

/** Left and right edge of a closed outline at height `y` (null above or below it). */
export function outlineSpan(outline: readonly Point[], y: number): [number, number] | null {
  const xs: number[] = [];
  for (let i = 0; i < outline.length; i += 1) {
    const a = outline[i]!;
    const b = outline[(i + 1) % outline.length]!;
    if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) {
      xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
  }
  if (xs.length < 2) return null;
  return [Math.min(...xs), Math.max(...xs)];
}

/* ---- arms ---- */

interface ArmSpec {
  /** Root offset from the centre line (right side; mirrored for the left). */
  x: number;
  y: number;
  /** Leaving angle in degrees: 0 = straight out, 90 = straight down, negative = up. */
  heading: number;
  /** Total stem bend, degrees, spread evenly along the arm. */
  bend: number;
  /** Total tip curl, degrees, concentrated near the tip. Negative curls up and out. */
  curl: number;
  len: number;
  /** Root half-width. */
  width: number;
}

/* Back arms: the same for every posture. They leave the mantle low and rest on the floor. */
const BACK_ARMS: readonly ArmSpec[] = [
  { x: 9, y: SKIRT - 9, heading: 50, bend: 32, curl: -50, len: 39, width: 4.4 },
  { x: 2.5, y: SKIRT - 8, heading: 82, bend: 4, curl: -50, len: 32, width: 4 },
];

const FRONT_ARMS: Record<AgentAvatarTraits["arms"], readonly [ArmSpec, ArmSpec]> = {
  splay: [
    { x: 15, y: SKIRT - 4, heading: 32, bend: 36, curl: -170, len: 31, width: 5.4 },
    { x: 5.5, y: SKIRT - 3, heading: 66, bend: 18, curl: -150, len: 27, width: 5 },
  ],
  tuck: [
    { x: 13, y: SKIRT - 4, heading: 50, bend: 22, curl: 150, len: 29, width: 5.4 },
    { x: 5, y: SKIRT - 3, heading: 80, bend: 8, curl: 140, len: 26, width: 5 },
  ],
  sprawl: [
    { x: 16, y: SKIRT - 4, heading: 16, bend: 40, curl: -110, len: 27, width: 5.4 },
    { x: 6, y: SKIRT - 3, heading: 48, bend: 25, curl: -120, len: 28, width: 5 },
  ],
};
/** The outer front arm on `side`, raised like a hand (the `raise` pose). */
const RAISED: ArmSpec = {
  x: 15,
  y: SKIRT - 8,
  heading: -28,
  bend: -40,
  curl: -90,
  len: 26,
  width: 5.2,
};

/** Body kept between an eye and the silhouette, px at the design size. */
const RIM_PX = 0.9;

const CURL_SCALE = [0.65, 1, 1.3] as const;
const ARM_SEGMENTS = 12;

interface ArmTuning {
  side: 1 | -1;
  lenScale: number;
  widthScale: number;
  curlScale: number;
  xScale: number;
}

function armShape(spec: ArmSpec, t: ArmTuning): ArmShape {
  const len = spec.len * t.lenScale;
  const ds = len / ARM_SEGMENTS;
  const h0 = rad(spec.heading);
  const bend = rad(spec.bend);
  const curl = rad(spec.curl) * t.curlScale;
  const heading = (s: number) => h0 + bend * s + curl * s * s * s;
  const halfWidth = (s: number) => spec.width * t.widthScale * (1 - 0.75 * s) + 0.5 * s;

  const root: Point = [CX + t.side * spec.x * t.xScale, spec.y];
  const centre: Point[] = [root];
  for (let i = 1; i <= ARM_SEGMENTS; i += 1) {
    // midpoint heading for each segment keeps the integration honest on tight curls
    const h = heading((i - 0.5) / ARM_SEGMENTS);
    const prev = centre[i - 1] ?? root;
    centre.push([prev[0] + t.side * Math.cos(h) * ds, prev[1] + Math.sin(h) * ds]);
  }

  const edgeA: Point[] = [];
  const edgeB: Point[] = [];
  centre.forEach((c, i) => {
    const s = i / ARM_SEGMENTS;
    const h = heading(s);
    const hw = halfWidth(s);
    const nx = -t.side * Math.sin(h);
    const ny = Math.cos(h);
    edgeA.push([c[0] + nx * hw, c[1] + ny * hw]);
    edgeB.push([c[0] - nx * hw, c[1] - ny * hw]);
  });
  const end = centre[ARM_SEGMENTS] ?? root;
  const hEnd = heading(1);
  const tipReach = halfWidth(1) * 1.3;
  const tip: Point = [
    end[0] + t.side * Math.cos(hEnd) * tipReach,
    end[1] + Math.sin(hEnd) * tipReach,
  ];
  const outline = [...edgeA, tip, ...edgeB.reverse()];
  return { d: smoothPolygon(outline), root, outline };
}

/* ---- face ---- */

/** Face dimensions of a tier in user units. */
interface FaceUnits {
  r: number;
  s: number;
  eyeY: number;
  mouthTop: number;
  /** Mouth half-width, centre line (the stroke adds s/2 each side). */
  m: number;
  /** Highest point any eye shape reaches: markings stay above it. */
  faceTop: number;
  /**
   * Snap the centre of a horizontal 2px line onto a pixel boundary at the design size, so it
   * covers two whole pixel rows instead of three half-lit ones.
   */
  snap: (y: number) => number;
}

function faceUnits(tier: Tier): FaceUnits {
  const u = tier.viewBox.size / tier.designPx;
  const f = tier.face;
  const r = f.eyeR * u;
  const s = f.stroke * u;
  const eyeY = tier.eyeY;
  const y0 = tier.viewBox.y;
  return {
    snap: (y) => y0 + Math.round((y - y0) / u) * u,
    r,
    s,
    eyeY,
    // the mouth sits under the resting eyes' lowest edge (round: ry = 1.1r)
    mouthTop: eyeY + 1.1 * r + f.eyeToMouth * u,
    m: (f.mouthW * u - s) / 2,
    // `up` eyes reach highest: centre lifted 0.45r, ry 1.38r
    faceTop: eyeY - 1.83 * r,
  };
}

/** Half the drawn width of an eye shape, stroke included. */
function eyeHalfWidth(shape: AgentAvatarEyeShape | "closed", f: FaceUnits): number {
  const { r, s } = f;
  switch (shape) {
    case "round":
      return r;
    case "up":
      return 0.92 * r;
    case "happy":
    case "closed":
      return HAPPY_HALF * r + s / 2;
    case "sleepy":
      return 1.05 * r;
    case "focus":
      return 1.15 * r;
    case "cross":
      return CROSS_HALF * r;
    case "wink":
      return Math.max(r, HAPPY_HALF * r + s / 2);
  }
}

/** Closed arc: centre-line half-width, in eye radii. Wide enough to keep its hollow at 24px. */
const HAPPY_HALF = 0.95;
/** Cross: half-width with the stroke's corners, in eye radii. */
const CROSS_HALF = 1.05;

function eyeShape(
  shape: AgentAvatarEyeShape | "closed",
  cx: number,
  f: FaceUnits,
  glint: boolean,
): EyeShape {
  const { r, s } = f;
  const cy = f.eyeY;
  const base = { shape, cx: r1(cx), cy: r1(cy) };
  switch (shape) {
    case "round":
      return {
        ...base,
        open: true,
        parts: [ellipsePart(cx, cy, r, 1.1 * r)],
        glint: glint ? { cx: r1(cx - 0.36 * r), cy: r1(cy - 0.46 * r), r: r1(0.3 * r) } : undefined,
      };
    case "up": {
      // looking up at you: taller, lifted
      const y = cy - 0.45 * r;
      return {
        ...base,
        cy: r1(y),
        open: true,
        parts: [ellipsePart(cx, y, 0.92 * r, 1.38 * r)],
        glint: glint ? { cx: r1(cx - 0.3 * r), cy: r1(y - 0.75 * r), r: r1(0.28 * r) } : undefined,
      };
    }
    case "happy":
    case "closed": {
      // a closed arc, bowed up; its centre line rises 1.3r above the ends
      const a = HAPPY_HALF * r;
      const ends = cy + 0.55 * r;
      return {
        ...base,
        open: false,
        parts: [strokePart([cx - a, ends], [{ q: [cx, ends - 2.6 * r], to: [cx + a, ends] }], s)],
      };
    }
    case "sleepy":
      // a half-lid: the lower part of the eye, flat on top
      return { ...base, open: false, parts: [bowl(cx, 1.05 * r, cy - 0.15 * r, cy + 1.1 * r)] };
    case "focus": {
      // narrowed on the task: a straight dash, wider than the eye
      const a = 1.15 * r - s / 2;
      const y = f.snap(cy + 0.2 * r);
      return { ...base, open: false, parts: [strokePart([cx - a, y], [{ to: [cx + a, y] }], s)] };
    }
    case "cross": {
      // the stroke's round caps reach s/2 past each end; its corners about 0.35s sideways
      const h = CROSS_HALF * r - s * 0.35;
      return {
        ...base,
        open: false,
        parts: [
          strokePart([cx - h, cy - h], [{ to: [cx + h, cy + h] }], s),
          strokePart([cx - h, cy + h], [{ to: [cx + h, cy - h] }], s),
        ],
      };
    }
    case "wink":
      // resolved per eye by the caller
      return eyeShape("round", cx, f, glint);
  }
}

function mouthShape(shape: AgentAvatarMouthShape, f: FaceUnits): MouthShape {
  const x = CX;
  const { m, s, mouthTop: top } = f;
  const y = top + s / 2;
  switch (shape) {
    case "smile": {
      // centre line sags `sag` below its ends; the hollow above it must stay open
      const sag = 1.35 * s;
      return {
        shape,
        part: strokePart([x - m, y], [{ q: [x, y + 2 * sag], to: [x + m, y] }], s),
      };
    }
    case "frown": {
      const sag = 1.2 * s;
      return {
        shape,
        part: strokePart([x - m, y + sag], [{ q: [x, y - sag], to: [x + m, y + sag] }], s),
      };
    }
    case "flat": {
      const a = m * 0.85;
      const yf = f.snap(y + 0.3 * s);
      return { shape, part: strokePart([x - a, yf], [{ to: [x + a, yf] }], s) };
    }
    case "o": {
      const ry = 1.05 * s;
      return { shape, part: ellipsePart(x, top + ry, 0.82 * s, ry) };
    }
    case "grin": {
      const w = m + s / 2 + 0.1 * s;
      return { shape, part: bowl(x, w, top, top + 2 * s) };
    }
  }
}

/* ---- marking ---- */

function markingShape(
  traits: AgentAvatarTraits,
  tier: Tier,
  f: FaceUnits,
  hw: number,
): MarkingShape | null {
  const top = mantleTop(traits, tier);
  const u = tier.viewBox.size / tier.designPx;
  const floor = f.faceTop - tier.face.markClear * u;
  const room = floor - top;
  const minExtent = 3 * u;
  if (room < minExtent) return null;
  switch (traits.marking) {
    case "none":
      return null;
    case "band": {
      // a stripe across the dome, bowed to follow it, ending above the face; the clip trims it
      const y1 = floor;
      const y0 = Math.max(top + room * 0.35, y1 - 9);
      if (y1 - y0 < 2.2 * u) return null;
      const x0 = CX - hw - 3;
      const x1 = CX + hw + 3;
      const bow = 3;
      return {
        kind: "path",
        d: `M${pt([x0, y0 + bow])}Q${pt([CX, y0 - bow])} ${pt([x1, y0 + bow])}V${r1(y1)}Q${pt([CX, y1 - 2 * bow])} ${pt([x0, y1])}Z`,
        box: { x0, y0: y0 - bow, x1, y1 },
      };
    }
    case "blaze": {
      // a tapered stripe from the crown down toward the eyes
      const yEnd = floor - 3;
      const half = Math.max(5, 1.2 * u);
      return {
        kind: "path",
        d: `M${pt([CX - half, top - 2])}H${r1(CX + half)}L${pt([CX + 2, yEnd])}Q${pt([CX, yEnd + 3])} ${pt([CX - 2, yEnd])}Z`,
        box: { x0: CX - half, y0: top - 2, x1: CX + half, y1: yEnd + 1.5 },
      };
    }
    case "spot": {
      const s = traits.side === "left" ? -1 : 1;
      const r = Math.min(6.5, room / 2.4);
      if (2 * r < minExtent) return null;
      const cx = r1(CX + s * hw * 0.42);
      const cy = r1(Math.min(top + 0.32 * (SKIRT - top), floor - r));
      return {
        kind: "circle",
        cx,
        cy,
        r: r1(r),
        box: { x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r },
      };
    }
  }
}

/* ---- assemble ---- */

export function agentAvatarDetail(px: number): AgentAvatarDetail {
  if (px <= 28) return "tiny";
  if (px <= 52) return "small";
  return "full";
}

export function octopusGeometry(
  traits: AgentAvatarTraits,
  detail: AgentAvatarDetail,
  face: AgentAvatarFace = { eyes: traits.eyes, mouth: traits.mouth, pose: "rest" },
): OctopusGeometry {
  const tier = AGENT_AVATAR_TIERS[detail];
  const w = (i: number) => traits.wobble[i] ?? 0;
  const curlScale = CURL_SCALE[traits.curl] * tier.armCurl;
  const tuning = (side: 1 | -1, i: number): ArmTuning => ({
    side,
    lenScale: tier.armLen * (1 + 0.05 * w(i)),
    widthScale: tier.armWidth,
    curlScale,
    xScale: tier.headScale,
  });

  const outline = mantleOutline(traits, tier);
  const hw = headHalfWidth(MANTLES[traits.body].hw, tier);

  // back arms: outer row first so the inner row's tip sits over it
  const backArms = BACK_ARMS.slice(0, tier.backRows).flatMap((spec, row) =>
    ([-1, 1] as const).map((side) =>
      armShape(spec, {
        ...tuning(side, 2 + row * 2 + (side + 1) / 2),
        // the legs carry a thicker line where fewer of them are drawn
        widthScale: tier.armWidth * (tier.backRows === 1 ? 1.15 : 1),
      }),
    ),
  );

  // front arms: outer row behind the inner row, as in the rig
  const side = traits.side === "left" ? -1 : 1;
  const frontArms = FRONT_ARMS[traits.arms].flatMap((spec, row) =>
    ([-1, 1] as const).map((s) => {
      if (face.pose === "raise" && row === 0 && s === side) {
        return { ...armShape(RAISED, tuning(s, 6 + (s + 1) / 2)), raised: true };
      }
      return armShape(spec, tuning(s, 6 + row * 2 + (s + 1) / 2));
    }),
  );

  const f = faceUnits(tier);
  const u = tier.viewBox.size / tier.designPx;
  const gap = tier.face.eyeGaps[traits.eyeGap] * u;
  // the eye pair keeps its clear gap whatever the shape, so wide shapes sit further apart...
  const half = eyeHalfWidth(face.eyes, f);
  // ...but never so far that an eye touches the silhouette: narrow domes pull them in
  const probe = [face.eyes === "wink" ? "closed" : face.eyes, "round"] as const;
  const rows = union(probe.map((p) => featureSize(eyeShape(p, CX, f, false).parts).box));
  let room = Infinity;
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    const y = rows.y0 + t * (rows.y1 - rows.y0);
    const span = outlineSpan(outline, y);
    if (span) room = Math.min(room, CX - span[0], span[1] - CX);
  }
  const dx = Math.min(half + gap / 2, room - half - RIM_PX * u);
  const eyeFor = (s: -1 | 1) => {
    const shape: AgentAvatarEyeShape | "closed" =
      face.eyes === "wink" ? (s === side ? "closed" : "round") : face.eyes;
    return eyeShape(shape, CX + s * dx, f, tier.glint);
  };

  return {
    detail,
    viewBox: tier.viewBox,
    face,
    mantle: closedCurve(outline),
    mantleOutline: outline,
    backArms,
    frontArms,
    marking: tier.markings ? markingShape(traits, tier, f, hw) : null,
    eyes: [eyeFor(-1), eyeFor(1)],
    mouth: mouthShape(face.mouth, f),
    tilt: face.pose === "tilt" ? side * 9 : 0,
    pivot: [CX, SKIRT + 10],
  };
}

/* ---- measuring: the pixel budget as code ---- */

function partBox(p: FacePart): Box {
  if (p.kind === "ellipse") {
    return { x0: p.cx - p.rx, y0: p.cy - p.ry, x1: p.cx + p.rx, y1: p.cy + p.ry };
  }
  const pad = p.kind === "stroke" ? p.width / 2 : 0;
  const xs = p.points.map((q) => q[0]);
  const ys = p.points.map((q) => q[1]);
  return {
    x0: Math.min(...xs) - pad,
    y0: Math.min(...ys) - pad,
    x1: Math.max(...xs) + pad,
    y1: Math.max(...ys) + pad,
  };
}

function union(boxes: readonly Box[]): Box {
  return {
    x0: Math.min(...boxes.map((b) => b.x0)),
    y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)),
    y1: Math.max(...boxes.map((b) => b.y1)),
  };
}

export interface FeatureSize {
  /** Thinnest dimension: stroke width, or the short side of a filled shape. */
  thin: number;
  /** Longest dimension. */
  extent: number;
  box: Box;
}

function featureSize(parts: readonly FacePart[]): FeatureSize {
  const box = union(parts.map(partBox));
  const thin = Math.min(
    ...parts.map((p) => {
      if (p.kind === "stroke") return p.width;
      const b = partBox(p);
      return Math.min(b.x1 - b.x0, b.y1 - b.y0);
    }),
  );
  return { thin, extent: Math.max(box.x1 - box.x0, box.y1 - box.y0), box };
}

export interface FaceBudget {
  eyes: readonly FeatureSize[];
  mouth: FeatureSize;
  /** Clear space between the two eyes. */
  eyeGap: number;
  /** Clear space between the eyes and the mouth. */
  eyeToMouth: number;
  /** Body left between an eye and the mantle's edge (the eye never touches the silhouette). */
  rim: number;
  /** Marking extent and its clear space to the face, when a marking is drawn. */
  marking: { extent: number; clear: number } | null;
}

/**
 * Face measurements in rendered pixels at `px`. This is the budget in the header comment, as
 * code: tests check it at every primary size so a tweak can't quietly drop a feature below what
 * a screen can show.
 */
export function faceBudget(geo: OctopusGeometry, px: number): FaceBudget {
  const k = px / geo.viewBox.size;
  const scale = (s: FeatureSize): FeatureSize => ({
    thin: s.thin * k,
    extent: s.extent * k,
    box: s.box,
  });
  const eyes = geo.eyes.map((e) => featureSize(e.parts));
  const mouth = featureSize([geo.mouth.part]);
  const [l, r] = eyes as [FeatureSize, FeatureSize];
  const eyesBox = union(eyes.map((e) => e.box));
  let rim = Infinity;
  for (const e of eyes) {
    for (const t of [0, 0.5, 1]) {
      const span = outlineSpan(geo.mantleOutline, e.box.y0 + t * (e.box.y1 - e.box.y0));
      if (!span) {
        rim = -Infinity;
        continue;
      }
      rim = Math.min(rim, e.box.x0 - span[0], span[1] - e.box.x1);
    }
  }
  const marking = geo.marking
    ? {
        extent:
          Math.max(
            geo.marking.box.x1 - geo.marking.box.x0,
            geo.marking.box.y1 - geo.marking.box.y0,
          ) * k,
        clear: (eyesBox.y0 - geo.marking.box.y1) * k,
      }
    : null;
  return {
    eyes: eyes.map(scale),
    mouth: scale(mouth),
    eyeGap: (r.box.x0 - l.box.x1) * k,
    eyeToMouth: (mouth.box.y0 - eyesBox.y1) * k,
    rim: rim * k,
    marking,
  };
}
