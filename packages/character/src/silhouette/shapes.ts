/*
 * The `silhouette` style's shapes: familiar things (a ghost, an egg, a mug...) drawn as one flat
 * outline each, in the drawing's 100 x 100 space with y down. Pure: no DOM and no colours.
 *
 * A shape is a few closed loops of points. Loops wound the same way add up (a bunny is a head and
 * two ears); a loop wound the other way cuts a hole (the mug's handle). Each loop is drawn as a
 * rounded polygon, after a small seeded wobble, so every agent's outline is a little hand-drawn and
 * a little its own. `face` says where the two eyes sit on the shape and how far they may move.
 */

/** A point; the third number, when there, below 1 keeps that corner tighter. */
export type SilhouettePoint = readonly [number, number] | readonly [number, number, number];
type Loop = SilhouettePoint[];

export interface SilhouetteFace {
  /** Between the eyes. */
  x: number;
  y: number;
  /** Half the distance between the eyes, at the eyes' smallest size. */
  gap: number;
  /** Eye size on this shape, 1 = the usual. */
  k: number;
  /** How far (x, y) the eyes may move from rest and stay on the body. */
  safe: readonly [number, number];
}

export interface SilhouetteShape {
  name: string;
  loops(): Loop[];
  face: SilhouetteFace;
}

/* ------------------------------------------------------------------ */
/* Building blocks                                                     */
/* ------------------------------------------------------------------ */

const at = (p: Loop, i: number): SilhouettePoint => p[((i % p.length) + p.length) % p.length]!;

function area(p: Loop): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const [x0, y0] = at(p, i);
    const [x1, y1] = at(p, i + 1);
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

/** A loop that adds to the shape (clockwise on screen). */
const solid = (p: Loop): Loop => (area(p) >= 0 ? p : [...p].reverse());
/** A loop that cuts a hole. */
const hole = (p: Loop): Loop => (area(p) <= 0 ? p : [...p].reverse());

function rotate(x: number, y: number, cx: number, cy: number, deg: number): SilhouettePoint {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c];
}

function ellipse(cx: number, cy: number, rx: number, ry: number, n = 14): Loop {
  const p: Loop = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    p.push(rotate(cx + rx * Math.cos(a), cy + ry * Math.sin(a), cx, cy, 0));
  }
  return solid(p);
}

function roundRect(x0: number, y0: number, x1: number, y1: number, r: number, n = 3): Loop {
  const p: Loop = [];
  const corners = [
    [x1 - r, y0 + r, -90],
    [x1 - r, y1 - r, 0],
    [x0 + r, y1 - r, 90],
    [x0 + r, y0 + r, 180],
  ] as const;
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= n; i++) {
      const a = ((a0 + (90 * i) / n) * Math.PI) / 180;
      p.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
  return solid(p);
}

type XY = readonly [number, number];

/** A tube along a quadratic centre line from `a` to `c`, `w0` wide at the start and `w1` at the end. */
function tube(a: XY, b: XY, c: XY, w0: number, w1: number, n = 6): Loop {
  const pt = (t: number): XY => [
    (1 - t) ** 2 * a[0] + 2 * (1 - t) * t * b[0] + t * t * c[0],
    (1 - t) ** 2 * a[1] + 2 * (1 - t) * t * b[1] + t * t * c[1],
  ];
  const dir = (p: XY, q: XY): XY => {
    const dx = p[0] - q[0];
    const dy = p[1] - q[1];
    const d = Math.hypot(dx, dy) || 1;
    return [dx / d, dy / d];
  };
  const left: SilhouettePoint[] = [];
  const right: SilhouettePoint[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const p = pt(t);
    const [dx, dy] = dir(pt(Math.min(1, t + 0.01)), pt(Math.max(0, t - 0.01)));
    const w = (w0 + (w1 - w0) * t) / 2;
    left.push([p[0] - dy * w, p[1] + dx * w]);
    right.push([p[0] + dy * w, p[1] - dx * w]);
  }
  const end = pt(1);
  const start = pt(0);
  const de = dir(end, pt(0.97));
  const ds = dir(start, pt(0.03));
  return solid([
    [start[0] + ds[0] * w0 * 0.5, start[1] + ds[1] * w0 * 0.5],
    ...left,
    [end[0] + de[0] * w1 * 0.5, end[1] + de[1] * w1 * 0.5],
    ...right.reverse(),
  ]);
}

/* ------------------------------------------------------------------ */
/* The shapes                                                          */
/* ------------------------------------------------------------------ */

export const SILHOUETTE_SHAPES = [
  "ghost",
  "egg",
  "mug",
  "cloud",
  "bunny",
  "sprout",
  "bubble",
  "octopus",
  "cat",
  "bear",
  "mushroom",
  "acorn",
  "star",
  "drop",
  "cactus",
  "heart",
  "brain",
] as const;

export type SilhouetteShapeId = (typeof SILHOUETTE_SHAPES)[number];

export const SILHOUETTE_SHAPE_TABLE: Readonly<Record<SilhouetteShapeId, SilhouetteShape>> = {
  ghost: {
    name: "Ghost",
    loops: () => {
      const dome: SilhouettePoint[] = [];
      for (let i = 0; i <= 8; i++) {
        const a = Math.PI + (i / 8) * Math.PI;
        dome.push([50 + 29.5 * Math.cos(a), 44 + 30 * Math.sin(a)]);
      }
      return [
        solid([
          [21, 84],
          [20.5, 62],
          ...dome,
          [79.5, 62],
          [79, 84],
          [73.5, 88.5],
          [67.5, 86],
          [62, 79.5, 0.3],
          [56, 86],
          [50, 88.5],
          [44, 86],
          [38, 79.5, 0.3],
          [32.5, 86],
          [26.5, 88.5],
        ]),
      ];
    },
    face: { x: 50, y: 45, gap: 10, k: 1, safe: [10, 9] },
  },
  egg: {
    name: "Egg",
    loops: () => {
      const p: Loop = [];
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const s = Math.sin(a);
        p.push([50 + 31 * Math.cos(a) * (1 + 0.13 * s), 53 + 37 * s]);
      }
      return [solid(p)];
    },
    face: { x: 50, y: 58, gap: 10, k: 1, safe: [11, 9] },
  },
  mug: {
    name: "Mug",
    loops: () => [
      roundRect(15, 28, 64, 86, 9),
      ellipse(66, 55, 17, 17),
      hole(ellipse(70, 55.5, 7, 8.5, 12)),
    ],
    face: { x: 39.5, y: 55, gap: 9.5, k: 0.96, safe: [9, 11] },
  },
  cloud: {
    name: "Cloud",
    loops: () => [
      ellipse(31, 58, 17, 16),
      ellipse(52, 44, 22, 21),
      ellipse(72, 57, 16, 15.5),
      roundRect(16, 54, 86, 76, 11),
    ],
    face: { x: 51, y: 59, gap: 10, k: 0.96, safe: [12, 6] },
  },
  bunny: {
    name: "Bunny",
    loops: () => [
      ellipse(50, 65, 32, 23),
      tube([38, 50], [32, 30], [36, 11], 15, 14),
      tube([62, 50], [68, 30], [64, 11], 15, 14),
    ],
    face: { x: 50, y: 66, gap: 10.5, k: 1, safe: [13, 7] },
  },
  sprout: {
    name: "Sprout",
    loops: () => [
      solid([
        [22, 49, 0.4],
        [78, 49, 0.4],
        [78, 59, 0.4],
        [73, 59],
        [68, 88, 0.5],
        [32, 88, 0.5],
        [27, 59],
        [22, 59, 0.4],
      ]),
      tube([50, 52], [49, 38], [51, 26], 6, 5.5),
      solid([
        [51, 31, 0.2],
        [44, 20],
        [32, 15],
        [21, 18, 0.3],
        [27, 28],
        [38, 33],
      ]),
      solid([
        [50, 27, 0.2],
        [55, 14],
        [67, 7],
        [80, 9, 0.3],
        [75, 20],
        [62, 27],
      ]),
    ],
    face: { x: 50, y: 71, gap: 9, k: 0.9, safe: [8, 6] },
  },
  bubble: {
    name: "Speech bubble",
    loops: () => [
      ellipse(51, 45, 36, 30, 16),
      solid([
        [30, 62],
        [42, 70],
        [33, 79],
        [22, 88, 0.3],
        [24, 76],
        [24, 66],
      ]),
    ],
    face: { x: 51, y: 45, gap: 10.5, k: 1, safe: [14, 10] },
  },
  octopus: {
    name: "Octopus",
    loops: () => [
      ellipse(50, 40, 28, 27, 16),
      tube([36, 56], [24, 70], [11, 66], 13, 7),
      tube([44, 60], [40, 78], [30, 86], 12, 7),
      tube([56, 60], [60, 78], [70, 86], 12, 7),
      tube([64, 56], [76, 70], [89, 66], 13, 7),
      roundRect(32, 46, 68, 66, 10),
    ],
    face: { x: 50, y: 42, gap: 10, k: 1, safe: [11, 8] },
  },
  cat: {
    name: "Cat",
    loops: () => [
      solid([
        [18, 62],
        [19, 46],
        [22, 30],
        [24, 15, 0.15],
        [40, 30],
        [50, 29],
        [60, 30],
        [76, 15, 0.15],
        [78, 30],
        [81, 46],
        [82, 62],
        [76, 79],
        [62, 86],
        [50, 87],
        [38, 86],
        [24, 79],
      ]),
    ],
    face: { x: 50, y: 56, gap: 11, k: 1, safe: [13, 9] },
  },
  bear: {
    name: "Bear",
    loops: () => [
      ellipse(50, 58, 32, 29, 16),
      ellipse(25, 31, 11.5, 11.5, 12),
      ellipse(75, 31, 11.5, 11.5, 12),
    ],
    face: { x: 50, y: 59, gap: 10.5, k: 1, safe: [13, 10] },
  },
  mushroom: {
    name: "Mushroom",
    loops: () => [
      solid([
        [11, 52, 0.6],
        [14, 36],
        [26, 21],
        [42, 14],
        [50, 13.5],
        [58, 14],
        [74, 21],
        [86, 36],
        [89, 52, 0.6],
        [76, 56],
        [50, 57.5],
        [24, 56],
      ]),
      solid([
        [33, 52],
        [67, 52],
        [68, 76],
        [65, 87, 0.6],
        [50, 89],
        [35, 87, 0.6],
        [32, 76],
      ]),
    ],
    face: { x: 50, y: 70, gap: 8.5, k: 0.86, safe: [7, 6] },
  },
  acorn: {
    name: "Acorn",
    loops: () => [
      solid([
        [17, 42, 0.5],
        [21, 29],
        [33, 20],
        [50, 17],
        [67, 20],
        [79, 29],
        [83, 42, 0.5],
        [70, 45],
        [50, 46],
        [30, 45],
      ]),
      tube([50, 20], [50, 13], [56, 8], 6.5, 5.5),
      solid([
        [24, 50, 0.5],
        [50, 51],
        [76, 50, 0.5],
        [76, 63],
        [69, 77],
        [58, 86],
        [50, 91, 0.3],
        [42, 86],
        [31, 77],
        [24, 63],
      ]),
    ],
    face: { x: 50, y: 64, gap: 9.5, k: 0.94, safe: [10, 6] },
  },
  star: {
    name: "Star",
    loops: () => {
      const p: Loop = [];
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const r = i % 2 ? 21 : 41;
        p.push([50 + r * Math.cos(a), 56 + r * Math.sin(a), i % 2 ? 0.9 : 0.35]);
      }
      return [solid(p)];
    },
    face: { x: 50, y: 56, gap: 8.5, k: 0.9, safe: [7, 6] },
  },
  drop: {
    name: "Drop",
    loops: () => [
      solid([
        [50, 9, 0.15],
        [61, 26],
        [73, 42],
        [79, 58],
        [76, 74],
        [65, 85],
        [50, 89],
        [35, 85],
        [24, 74],
        [21, 58],
        [27, 42],
        [39, 26],
      ]),
    ],
    face: { x: 50, y: 63, gap: 10, k: 1, safe: [11, 8] },
  },
  cactus: {
    name: "Cactus",
    loops: () => [
      roundRect(35, 14, 65, 89, 15, 4),
      tube([37, 62], [20, 64], [21, 38], 12, 12),
      tube([63, 54], [80, 56], [79, 32], 12, 12),
    ],
    face: { x: 50, y: 41, gap: 8, k: 0.88, safe: [6, 8] },
  },
  heart: {
    name: "Heart",
    loops: () => [
      solid([
        [50, 30, 0.3],
        [60, 19],
        [73, 15],
        [85, 22],
        [89, 36],
        [85, 52],
        [72, 68],
        [50, 88, 0.25],
        [28, 68],
        [15, 52],
        [11, 36],
        [15, 22],
        [27, 15],
        [40, 19],
      ]),
    ],
    face: { x: 50, y: 46, gap: 10.5, k: 1, safe: [12, 8] },
  },
  brain: {
    name: "Brain",
    loops: () => [
      solid([
        [11, 34],
        [12, 28],
        [20, 21],
        [26, 22],
        [28, 16],
        [37, 12],
        [43, 15],
        [47, 10],
        [57, 10],
        [63, 14],
        [64, 18],
        [69, 16],
        [77, 20],
        [80, 26],
        [79, 29],
        [84, 28],
        [91, 35],
        [91, 42],
        [88, 45],
        [93, 45],
        [96, 53],
        [92, 61],
        [86, 64],
        [80, 64],
        [84, 68],
        [81, 76],
        [73, 80],
        [65, 78],
        [70, 87],
        [68, 91],
        [59, 91],
        [53, 79],
        [49, 72],
        [42, 72],
        [36, 69],
        [34, 63],
        [29, 66],
        [16, 66],
        [7, 61],
        [4, 52],
        [6, 47],
        [4, 43],
        [7, 36],
        [13, 34],
      ]),
    ],
    face: { x: 41.5, y: 45, gap: 9, k: 1, safe: [6, 4] },
  },
};

export function isSilhouetteShape(id: unknown): id is SilhouetteShapeId {
  return typeof id === "string" && (SILHOUETTE_SHAPES as readonly string[]).includes(id);
}

/* ------------------------------------------------------------------ */
/* Outline                                                             */
/* ------------------------------------------------------------------ */

const fmt = (n: number): string => String(Math.round(n * 100) / 100);

/** A small, smooth, seeded wobble: neighbouring points move together, so edges stay calm. */
function wobble(loops: Loop[], w: number): Loop[] {
  const amp = 0.6;
  const [s1, s2, s3, s4] = [w * 6.28, w * 11.3, w * 17.1, w * 23.9];
  return loops.map((loop) =>
    loop.map((p): SilhouettePoint => {
      const [x, y] = p;
      const nx = x + amp * Math.sin(0.09 * y + s1) * Math.cos(0.07 * x + s2);
      const ny = y + amp * Math.sin(0.08 * x + s3) * Math.cos(0.1 * y + s4);
      return p.length === 3 ? [nx, ny, p[2]] : [nx, ny];
    }),
  );
}

/**
 * A loop as a rounded polygon: each corner is a quadratic with the point as its control, from
 * part-way along the edge before to part-way along the edge after. It never overshoots.
 */
function rounded(loop: Loop): string {
  const toward = (a: SilhouettePoint, b: SilhouettePoint, t: number): XY => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
  ];
  let d = "";
  for (let i = 0; i < loop.length; i++) {
    const cur = at(loop, i);
    const k = (cur.length === 3 ? cur[2] : 1) * 0.5;
    const a = toward(cur, at(loop, i - 1), k);
    const b = toward(cur, at(loop, i + 1), k);
    d += `${i ? "L" : "M"}${fmt(a[0])} ${fmt(a[1])}Q${fmt(cur[0])} ${fmt(cur[1])} ${fmt(b[0])} ${fmt(b[1])}`;
  }
  return `${d}Z`;
}

const outlines = new Map<string, string>();

/** The path data of a shape with its wobble (0..1). Cached: a shape is drawn the same every frame. */
export function silhouetteOutline(shape: SilhouetteShapeId, wobbleSeed: number): string {
  const key = `${shape}:${wobbleSeed}`;
  let d = outlines.get(key);
  if (d === undefined) {
    d = wobble(SILHOUETTE_SHAPE_TABLE[shape].loops(), wobbleSeed).map(rounded).join("");
    if (outlines.size > 256) outlines.clear();
    outlines.set(key, d);
  }
  return d;
}
