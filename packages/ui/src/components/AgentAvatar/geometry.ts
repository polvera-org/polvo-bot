/*
 * Traits → octopus geometry for AgentAvatar. Pure and deterministic: no DOM, no colors.
 *
 * Built like polvera's rig (packages/engine/polvera.js in company-in-a-box), simplified for an
 * icon: one mantle, four back arms in a quieter tone whose roots sit inside the mantle and whose
 * tips rest low like legs, and four front arms in the body tone that merge with the mantle so the
 * body reads as one thing. Painter's order: back arms → mantle → marking → front arms → face.
 *
 * Coordinates are a 100×100 user space (y down). The detail tier zooms the viewBox and drops
 * small parts, so a 20px avatar is a simpler octopus rather than a shrunken one.
 */

import type { AgentAvatarTraits } from "./traits.js";

/** `tiny` ≤ 26px, `small` ≤ 52px, `full` above. */
export type AgentAvatarDetail = "tiny" | "small" | "full";

type Point = readonly [number, number];

export interface ViewBox {
  x: number;
  y: number;
  size: number;
}

export interface ArmShape {
  d: string;
  /** Root, inside the mantle: the pivot for the idle sway. */
  root: Point;
  /** Outline points before smoothing (the smoothed path stays inside their hull). */
  outline: readonly Point[];
}

export type EyeShape =
  | { kind: "ellipse"; cx: number; cy: number; rx: number; ry: number; glint?: Glint }
  | { kind: "fill"; cx: number; cy: number; d: string }
  | { kind: "stroke"; cx: number; cy: number; d: string; width: number };

export interface Glint {
  cx: number;
  cy: number;
  r: number;
}

export type MouthShape =
  | { kind: "stroke"; d: string; width: number }
  | { kind: "fill"; d: string }
  | { kind: "ellipse"; cx: number; cy: number; rx: number; ry: number };

export type MarkingShape =
  { kind: "path"; d: string } | { kind: "circle"; cx: number; cy: number; r: number };

export interface OctopusGeometry {
  detail: AgentAvatarDetail;
  viewBox: ViewBox;
  mantle: string;
  mantleOutline: readonly Point[];
  backArms: readonly ArmShape[];
  frontArms: readonly ArmShape[];
  marking: MarkingShape | null;
  eyes: readonly EyeShape[];
  mouth: MouthShape | null;
}

const CX = 50;
/** Skirt line: the bottom of the mantle, where the arms leave it. */
const SKIRT = 64;
const EYE_Y = SKIRT - 18;

export const AGENT_AVATAR_VIEWBOX: Record<AgentAvatarDetail, ViewBox> = {
  tiny: { x: 10, y: 3, size: 80 },
  small: { x: 4, y: 2, size: 92 },
  full: { x: 0, y: 0, size: 100 },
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

function mantleOutline(traits: AgentAvatarTraits): Point[] {
  const { top, hw, profile } = MANTLES[traits.body];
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
  // same as splay; the outer arm on `side` is swapped for RAISED
  wave: [
    { x: 15, y: SKIRT - 4, heading: 32, bend: 36, curl: -170, len: 31, width: 5.4 },
    { x: 5.5, y: SKIRT - 3, heading: 66, bend: 18, curl: -150, len: 27, width: 5 },
  ],
};
const RAISED: ArmSpec = {
  x: 16,
  y: SKIRT - 6,
  heading: -20,
  bend: -30,
  curl: -100,
  len: 27,
  width: 5.2,
};

const CURL_SCALE = [0.65, 1, 1.3] as const;
const ARM_SEGMENTS = 12;

interface ArmTuning {
  side: 1 | -1;
  lenScale: number;
  widthScale: number;
  curlScale: number;
}

function armShape(spec: ArmSpec, t: ArmTuning): ArmShape {
  const len = spec.len * t.lenScale;
  const ds = len / ARM_SEGMENTS;
  const h0 = rad(spec.heading);
  const bend = rad(spec.bend);
  const curl = rad(spec.curl) * t.curlScale;
  const heading = (s: number) => h0 + bend * s + curl * s * s * s;
  const halfWidth = (s: number) => spec.width * t.widthScale * (1 - 0.8 * s) + 0.5 * s;

  const root: Point = [CX + t.side * spec.x, spec.y];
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

const FACE_SCALE: Record<AgentAvatarDetail, number> = { tiny: 1.35, small: 1.12, full: 1 };
const EYE_GAPS: Record<AgentAvatarDetail, readonly [number, number, number]> = {
  tiny: [7.5, 9, 10.5],
  small: [7.5, 10, 12],
  full: [7.5, 10, 12.5],
};

function eyeShape(
  kind: AgentAvatarTraits["eyes"],
  ex: number,
  ey: number,
  k: number,
  glint: boolean,
): EyeShape {
  const n = (v: number) => r1(v);
  switch (kind) {
    case "round":
      return {
        kind: "ellipse",
        cx: n(ex),
        cy: n(ey),
        rx: n(4.2 * k),
        ry: n(5 * k),
        glint: glint ? { cx: n(ex - 1.3 * k), cy: n(ey - 1.8 * k), r: n(1.3 * k) } : undefined,
      };
    case "dot":
      return { kind: "ellipse", cx: n(ex), cy: n(ey), rx: n(3 * k), ry: n(3 * k) };
    case "tall":
      return {
        kind: "ellipse",
        cx: n(ex),
        cy: n(ey),
        rx: n(3.1 * k),
        ry: n(6 * k),
        glint: glint ? { cx: n(ex - 0.9 * k), cy: n(ey - 2.6 * k), r: n(1.1 * k) } : undefined,
      };
    case "happy":
      return {
        kind: "stroke",
        cx: n(ex),
        cy: n(ey),
        d: `M${pt([ex - 4 * k, ey + 1.5 * k])}Q${pt([ex, ey - 4.5 * k])} ${pt([ex + 4 * k, ey + 1.5 * k])}`,
        width: n(2.6 * k),
      };
    case "sleepy": {
      // a lidded eye: the lower half of a disc, flat on top
      const w = 4.4 * k;
      const top = ey - 1 * k;
      const bottom = ey + 4.6 * k;
      return {
        kind: "fill",
        cx: n(ex),
        cy: n(ey),
        d: `M${pt([ex - w, top])}H${n(ex + w)}Q${pt([ex + w, bottom])} ${pt([ex, bottom])}Q${pt([ex - w, bottom])} ${pt([ex - w, top])}Z`,
      };
    }
  }
}

function mouthShape(kind: AgentAvatarTraits["mouth"], y: number, k: number): MouthShape {
  const x = CX;
  const width = r1(2.1 * k);
  switch (kind) {
    case "smile":
      return {
        kind: "stroke",
        d: `M${pt([x - 3.6 * k, y - k])}Q${pt([x, y + 3.2 * k])} ${pt([x + 3.6 * k, y - k])}`,
        width,
      };
    case "flat":
      return { kind: "stroke", d: `M${pt([x - 3 * k, y])}H${r1(x + 3 * k)}`, width };
    case "o":
      return { kind: "ellipse", cx: x, cy: r1(y), rx: r1(1.9 * k), ry: r1(2.3 * k) };
    case "cat":
      return {
        kind: "stroke",
        d: `M${pt([x - 4 * k, y - 0.8 * k])}Q${pt([x - 2 * k, y + 2.6 * k])} ${pt([x, y - 0.3 * k])}Q${pt([x + 2 * k, y + 2.6 * k])} ${pt([x + 4 * k, y - 0.8 * k])}`,
        width,
      };
    case "grin": {
      const w = 4.4 * k;
      const bottom = y + 4 * k;
      return {
        kind: "fill",
        d: `M${pt([x - w, y - 1.2 * k])}H${r1(x + w)}Q${pt([x + w * 0.95, bottom])} ${pt([x, bottom])}Q${pt([x - w * 0.95, bottom])} ${pt([x - w, y - 1.2 * k])}Z`,
      };
    }
  }
}

/* ---- marking ---- */

function markingShape(traits: AgentAvatarTraits): MarkingShape | null {
  const { top, hw } = MANTLES[traits.body];
  const h = SKIRT - top;
  switch (traits.marking) {
    case "none":
      return null;
    case "band": {
      // a stripe across the dome, bowed to follow it; the mantle clip trims the ends
      const y = top + 0.24 * h;
      const x0 = CX - hw - 3;
      const x1 = CX + hw + 3;
      return {
        kind: "path",
        d: `M${pt([x0, y + 2])}Q${pt([CX, y - 2.5])} ${pt([x1, y + 2])}V${r1(y + 8)}Q${pt([CX, y + 3.5])} ${pt([x0, y + 8])}Z`,
      };
    }
    case "blaze": {
      // a tapered stripe from the crown down toward the eyes
      const yEnd = EYE_Y - 11;
      return {
        kind: "path",
        d: `M${pt([CX - 5, top - 2])}H${r1(CX + 5)}L${pt([CX + 2, yEnd])}Q${pt([CX, yEnd + 3])} ${pt([CX - 2, yEnd])}Z`,
      };
    }
    case "spot": {
      const s = traits.side === "left" ? -1 : 1;
      return { kind: "circle", cx: r1(CX + s * hw * 0.42), cy: r1(top + 0.32 * h), r: 6.5 };
    }
  }
}

/* ---- assemble ---- */

export function agentAvatarDetail(px: number): AgentAvatarDetail {
  if (px <= 26) return "tiny";
  if (px <= 52) return "small";
  return "full";
}

export function octopusGeometry(
  traits: AgentAvatarTraits,
  detail: AgentAvatarDetail,
): OctopusGeometry {
  const tiny = detail === "tiny";
  const w = (i: number) => traits.wobble[i] ?? 0;
  const curlScale = CURL_SCALE[traits.curl] * (tiny ? 0.7 : 1);
  const tuning = (side: 1 | -1, i: number): ArmTuning => ({
    side,
    lenScale: (tiny ? 0.72 : 1) * (1 + 0.05 * w(i)),
    widthScale: tiny ? 1.3 : 1,
    curlScale,
  });

  const outline = mantleOutline(traits);

  // back arms: outer row first so the inner row's tip sits over it
  const backArms = tiny
    ? []
    : BACK_ARMS.flatMap((spec, row) =>
        ([-1, 1] as const).map((side) =>
          armShape(spec, tuning(side, 2 + row * 2 + (side + 1) / 2)),
        ),
      );

  // front arms: outer row behind the inner row, as in the rig
  const raisedSide = traits.side === "left" ? -1 : 1;
  const frontArms = FRONT_ARMS[traits.arms].flatMap((spec, row) =>
    ([-1, 1] as const).map((side) => {
      const s = traits.arms === "wave" && row === 0 && side === raisedSide ? RAISED : spec;
      return armShape(s, tuning(side, 6 + row * 2 + (side + 1) / 2));
    }),
  );

  const k = FACE_SCALE[detail];
  const gap = EYE_GAPS[detail][traits.eyeGap] + (traits.body === "wide" ? 1.5 : 0);
  const eyeY = EYE_Y + (tiny ? 1 : 0);
  const glint = detail === "full";
  const eyes = [
    eyeShape(traits.eyes, CX - gap, eyeY, k, glint),
    eyeShape(traits.eyes, CX + gap, eyeY, k, glint),
  ];

  return {
    detail,
    viewBox: AGENT_AVATAR_VIEWBOX[detail],
    mantle: closedCurve(outline),
    mantleOutline: outline,
    backArms,
    frontArms,
    marking: tiny ? null : markingShape(traits),
    eyes,
    // at 20–26px a mouth is under a pixel: the eyes carry the face
    mouth: tiny ? null : mouthShape(traits.mouth, eyeY + 9 * k, k),
  };
}
