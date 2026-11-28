/*
 * Long hair for the `dither` style, ported from the spike: what a hairstyle is built with (the
 * kit the geometry hands over) and the one style the sliders describe, `CLASSIC_LONG`. Short hair
 * needs none of this: it is the scalp pushed out plus curls (geometry.ts). The spike's built
 * hairstyles (crops, side parts, ponytails...) are not ported.
 *
 * Space: x is across the face (the character's left is +x), y is up, z is forward. The head's
 * centre is at about (0, 1.9, 0.1) and its crown near y = 3.3; the eyes are near y = 1.7, z = 1.8;
 * the chin near y = 0; the collar near y = -0.7 and the shoulders near y = -2.4 to -3. Directions
 * from the head's centre are yaw and el in degrees: yaw 0 ahead, 90 the character's left ear,
 * 180 the back; el 90 the crown.
 */

export type Vec = [number, number, number];

export interface LockOptions {
  /** Width in head units, or a function of t (0 at the root, 1 at the tip). */
  width?: number | ((t: number) => number);
  /** How many strands show across the ribbon. Default follows the width. */
  strands?: number;
  /** Brightness: 0.5 plain hair, lower darker, higher catches more light. */
  shade?: number | ((t: number) => number);
  /** How far the middle of the ribbon stands proud of its edges. */
  bulge?: number;
  /** Vertices across the ribbon: 2 flat, 3 (default) rounded, up to 5. */
  across?: number;
  /** Which way the ribbon faces at a point. Default: away from the head's vertical axis. */
  out?: (point: Vec, t: number) => Vec;
}

export interface SheetVertex {
  p: Vec;
  /** Strand coordinate across the flow, 0 to 1. */
  u?: number;
  shade?: number;
  /** A normal, when the automatic one will not do. */
  n?: Vec;
}

export interface HairKit {
  head: {
    centre: Vec;
    top: number;
    skullX: number;
    skullBack: number;
    earX: number;
    earTop: number;
    earBottom: number;
    eye: Vec;
    chinY: number;
  };
  /** Any setting by its key without the prefix: param('hairTop'). */
  param(key: string): number;
  length: number;
  volume: number;
  rnd(): number;
  scalpR(yaw: number, el: number): number;
  scalp(yaw: number, el: number, lift?: number): Vec;
  hairline(yaw: number): number;
  clear(point: Vec, margin?: number): Vec;
  spline(points: Vec[], count: number): Vec[];
  put(p: Vec, n: Vec, u?: number, shade?: number): number;
  tri(a: number, b: number, c: number): void;
  lock(path: Vec[], options?: LockOptions): void;
  sheet(
    rows: number,
    cols: number,
    at: (r: number, c: number, tr: number, tc: number) => SheetVertex,
    wrap?: boolean,
  ): void;
  tuft(p: Vec, n: Vec, size: number): void;
  room(): number;
}

export interface HairStyle {
  code: number;
  id: string;
  build(kit: HairKit): void;
}

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const clamp = (v: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, v));
/** Smooth step from 0 at a to 1 at b. */
export const ss = (a: number, b: number, t: number): number => {
  const u = clamp((t - a) / (b - a));
  return u * u * (3 - 2 * u);
};
export const mix = (a: Vec, b: Vec, t: number): Vec => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];

const DEG = Math.PI / 180;
/** Points a lock has on the scalp before it hangs. */
const TOP = 10;
/** A bump: 1 at `at`, falling to 0 `width` away. */
const bump = (t: number, at: number, width: number) => {
  const d = clamp(1 - Math.abs(t - at) / width);
  return d * d * (3 - 2 * d);
};

/** The garment's lofted rings: [height, depth centre, half width, half depth, tilt]. */
export function garmentRings(param: (key: string) => number): number[][] {
  const cw = param("collarWidth"),
    sw = param("shoulderWidth"),
    sd = param("shoulderDrop"),
    ch = param("collarHeight");
  return [
    [-0.65 + ch, -0.22, 1.02 * cw, 1.22 * cw, 16],
    [-1.7 + ch * 0.3, -0.42, 1.1 * cw, 1.25 * cw, 8],
    [-2.4 - sd * 0.5, -0.6, 1.9 * Math.sqrt(sw), 1.5, 3],
    [-3.1 - sd, -0.75, 2.9 * sw, 1.8, 0],
    [-4.2 - sd, -0.9, 3.6 * sw, 2.2, 0],
    [-6.5 - sd, -1.0, 3.9 * sw, 2.6, 0],
    [-16, -1.1, 4.1 * sw, 2.9, 0],
  ];
}

/** Row `t` (0 to rows - 1) of a table, by Catmull-Rom between its rows. */
export function sampleRows(S: number[][], t: number): number[] {
  const i = Math.min(Math.floor(t), S.length - 2),
    u = t - i;
  const a = S[Math.max(i - 1, 0)]!,
    b = S[i]!,
    c = S[i + 1]!,
    d = S[Math.min(i + 2, S.length - 1)]!;
  return b.map((B, j) => {
    const A = a[j]!,
      C = c[j]!,
      D = d[j]!;
    return (
      0.5 *
      (2 * B +
        (C - A) * u +
        (2 * A - 5 * B + 4 * C - D) * u * u +
        (3 * B - A - 3 * C + D) * u * u * u)
    );
  });
}

/** The garment as a function that moves a point clear of it: forward onto the chest, or behind. */
function garment(k: HairKit) {
  const S = garmentRings((key) => k.param(key));
  const rings: number[][] = [];
  for (let s = 0; s <= 72; s++) rings.push(sampleRows(S, (s / 72) * (S.length - 1)));
  const last = rings[rings.length - 1]!;
  const ring = (y: number): number[] => {
    for (let i = 1; i < rings.length; i++) {
      const a = rings[i - 1]!,
        b = rings[i]!;
      if (y < b[0]!) continue;
      const u = clamp((a[0]! - y) / (a[0]! - b[0]! || 1));
      return a.map((v, j) => lerp(v, b[j]!, u));
    }
    return last;
  };
  const top = rings[0]![0]!;
  return (q: Vec, front: boolean, margin = 0.06, round = 0): Vec => {
    // the collar is tilted (higher at the back): find the ring that passes through this depth
    const g0 = ring(q[1]),
      yc = q[1] + (q[2] - g0[1]!) * Math.tan(g0[4]! * DEG);
    // the cloth comes in gently from a little above its top edge
    const near = ss(top + 0.5, top - 0.1, yc);
    if (near <= 0) return q;
    const g = ring(yc),
      a = q[0] / (g[2]! + margin);
    if (Math.abs(a) >= 1) return q;
    const half = (g[3]! + margin) * Math.sqrt(1 - a * a) * near;
    const p: Vec = front
      ? [q[0], q[1], Math.max(q[2], g[1]! + half)]
      : [q[0], q[1], Math.min(q[2], g[1]! - half)];
    if (round <= 0) return p;
    // hair that only just reaches the collar stands off it all round
    const d = Math.hypot(a, (q[2] - g[1]!) / (g[3]! + margin)) / Math.max(near, 0.01);
    const r: Vec =
      d >= 1 ? q : [q[0] / Math.max(d, 0.3), q[1], g[1]! + (q[2] - g[1]!) / Math.max(d, 0.3)];
    return mix(p, r, round);
  };
}

/** Moves a point out so it clears the hair of the scalp as well as the head. */
function over(k: HairKit, q: Vec, margin = 0.03): Vec {
  const C = k.head.centre,
    x = q[0] - C[0],
    y = q[1] - C[1],
    z = q[2] - C[2],
    r = Math.hypot(x, y, z) || 1,
    yaw = Math.atan2(x, z) / DEG,
    el = Math.asin(y / r) / DEG;
  let need = 0;
  for (let de = 0; de <= 12; de += 4)
    need = Math.max(need, k.scalpR(yaw, Math.min(el + de, 88)) - 0.012 * de);
  need += margin;
  return r >= need ? q : [C[0] + (x / r) * need, C[1] + (y / r) * need, C[2] + (z / r) * need];
}

interface Fall {
  phi: number;
  end: number;
  a?: number;
  lift?: number;
  crown?: number;
  n?: number;
  out?: (y: number, t: number) => number;
  sway?: (y: number, t: number) => number;
}

interface RigOptions {
  partX?: number;
  open: number;
  from?: number;
  split?: number;
  round?: number;
}

/** The shape of this head's hair: the parting, the hanging surface, and paths between them. */
function rig(k: HairKit, o: RigOptions) {
  const { centre: C, skullX, skullBack, earX, chinY } = k.head,
    vol = k.volume,
    open = o.open,
    split = o.split ?? 96;
  // the lengths hang from the widest point of the scalp's own hair, so there is no ledge at the ears
  let capX = 0,
    capZ = 0;
  for (let e = 0; e <= 45; e += 5) {
    capX = Math.max(capX, k.scalp(90, e)[0], k.scalp(75, e)[0], k.scalp(105, e)[0]);
    capZ = Math.max(capZ, C[2] - k.scalp(180, e)[2]);
  }
  // glasses: their arms run back to the ears, and the hair goes over them
  const arm = k.param("glasses") >= 0.5 ? Math.max(earX, 1.5) + 0.11 : 0;
  const wide = Math.max(earX + 0.08, skullX + 0.14, capX + 0.03, arm) + 0.3 * (vol - 1),
    deep = Math.max(C[2] - skullBack + 0.16, capZ + 0.03) + 0.25 * (vol - 1),
    fore = 1.3;
  const yHang = C[1] + 0.15,
    cloth = garment(k),
    dress = (q: Vec, front: boolean, margin?: number) => cloth(q, front, margin, o.round ?? 0),
    aFront = o.from ?? Math.min(k.hairline(0) + 2, 60),
    partX = o.partX ?? 0;
  const hang = (phi: number, y: number, out = 0): Vec => {
    const s = Math.sin(phi * DEG),
      c = Math.cos(phi * DEG);
    const slim = Math.min(wide, skullX + 0.16 + 0.3 * (vol - 1)),
      w = lerp(slim, wide, ss(yHang + 0.5, yHang - 0.6, y));
    return [(w + out) * s, y, C[2] + ((c > 0 ? fore : deep) + out) * c];
  };
  /** A point on the parting: a line of constant x over the top of the head. */
  const root = (a: number, side: number): Vec => {
    const sx = clamp((partX + side * 0.05) / 1.5, -0.8, 0.8),
      q = Math.sqrt(1 - sx * sx);
    return k.scalp(
      Math.atan2(sx, Math.cos(a * DEG) * q) / DEG,
      Math.asin(Math.sin(a * DEG) * q) / DEG,
      0.03,
    );
  };
  const isFront = (phi: number) => Math.abs(((((phi + 180) % 360) + 360) % 360) - 180) < split;
  const fall = (f: Fall): Vec[] => {
    const side = f.phi >= 0 ? 1 : -1,
      lift = f.lift ?? 0.06,
      n = f.n ?? 12;
    const A = Math.abs(f.phi),
      a =
        f.a ??
        (A < 90
          ? lerp(aFront, Math.max(aFront, 84), clamp((A - open) / (90 - open)))
          : lerp(Math.max(aFront, 84), 124, (A - 90) / 90));
    const R = root(a, side),
      H = hang(f.phi + (f.sway?.(yHang, 0) ?? 0), yHang, lift + (f.out?.(yHang, 0) ?? 0));
    const pts: Vec[] = [],
      front = isFront(f.phi);
    // over the scalp: a straight line from the parting to the hanging point, pushed out
    for (let i = 0; i < TOP; i++) {
      const t = i / TOP,
        p = mix(R, H, t),
        m =
          0.04 +
          (lift + (f.crown ?? 0.04) * vol * Math.sin(Math.PI * Math.min(1, t * 1.25))) *
            ss(0, 0.3, t);
      const x = p[0] - C[0],
        y = p[1] - C[1],
        z = p[2] - C[2],
        yaw = Math.atan2(x, z) / DEG,
        el = Math.asin(y / (Math.hypot(x, y, z) || 1)) / DEG,
        min = k.hairline(yaw) + 1 - 10 * ss(0.75, 1, t);
      pts.push(over(k, el < min ? k.scalp(yaw, min, m) : p, m));
    }
    for (let j = 0; j <= n; j++) {
      const t = j / n,
        y = lerp(yHang, f.end, t);
      let p = hang(f.phi + (f.sway?.(y, t) ?? 0), y, lift + (f.out?.(y, t) ?? 0));
      if (y > chinY - 1.2) p = y > C[1] - 0.7 ? over(k, p, 0.04 + lift) : k.clear(p, 0.04 + lift);
      pts.push(dress(p, front, 0.05 + lift));
    }
    // round the corner where the hair leaves the scalp
    for (let pass = 0; pass < 2; pass++)
      for (let i = TOP - 4; i < TOP + 3 && i < pts.length - 1; i++)
        pts[i] = over(k, mix(pts[i]!, mix(pts[i - 1]!, pts[i + 1]!, 0.5), 0.5), 0.04 + lift);
    return pts;
  };
  /** The dark mass under the locks, from above the ears to `end`. */
  const mass = (
    endAt: (phi: number) => number,
    out?: (y: number, t: number) => number,
    shade = 0.3,
    phi0 = open - 2,
  ) =>
    k.sheet(24, 72, (_r, _c, tr, tc) => {
      const phi = lerp(phi0, 360 - phi0, tc),
        end = endAt(phi),
        y = lerp(yHang + 0.35, end, tr),
        t = clamp((yHang - y) / (yHang - end));
      let p = hang(phi, y, (out?.(y, t) ?? 0) - 0.02);
      if (y > chinY - 1.2) p = k.clear(p, 0.01);
      return {
        p: dress(p, isFront(phi), 0.03),
        u: Math.abs(((tc * 4) % 2) - 1),
        shade: shade * (0.8 + 0.4 * k.rnd()),
      };
    });
  /** Dark hair on the scalp from the parting to where the mass begins. */
  const lining = (shade: number, end: number, out?: (y: number, t: number) => number) => {
    for (const side of [1, -1]) {
      const COLS = 34,
        paths = Array.from({ length: COLS }, (_, c) =>
          fall({
            phi: side * lerp(open - 1, 180, c / (COLS - 1)),
            end,
            out,
            lift: 0,
            crown: 0,
            n: 4,
          }),
        );
      k.sheet(TOP + 5, COLS, (r, c, _tr, tc) => ({
        p: paths[c]![r]!,
        u: Math.abs(((tc * 3) % 2) - 1),
        shade: shade * (0.85 + 0.3 * k.rnd()),
      }));
    }
  };
  return { C, wide, deep, yHang, open, hang, root, fall, mass, lining, dress, isFront, aFront };
}

/** A lock's width along its length: fine at the parting, full through the length, a wisp at the tip. */
const taper =
  (w: number, tip = 0.75) =>
  (t: number) =>
    w * (0.6 + 0.4 * ss(0, 0.2, t)) * (1 - tip * ss(0.82, 1, t));

/** The elevation at which the surface in a yaw is at height y. */
function elAtY(k: HairKit, yaw: number, y: number) {
  let lo = -40,
    hi = 70;
  for (let s = 0; s < 12; s++) {
    const m = (lo + hi) / 2;
    if (k.scalp(yaw, m)[1] > y) hi = m;
    else lo = m;
  }
  return lo;
}

/** The look of the hair, from the texture sliders: 0 straight, about 0.3 a loose wave, 1 curly. */
function textureOf(k: HairKit) {
  const size = k.param("curlSize"),
    loose = k.param("curlLift"),
    vol = k.volume;
  const T =
    ss(0, 2500, k.param("curls")) *
    clamp(0.65 * (1 - clamp(k.param("strand"))) + 0.75 * ss(0.06, 0.24, loose));
  const W = Math.sqrt(T);
  const freq = clamp(0.5 / size, 3.8, 9),
    ampOut = (0.03 + 0.9 * size) * W,
    ampSway = ampOut * 60;
  const full = vol * T * clamp(0.15 + loose * 1.1, 0, 0.55);
  return { T, W, freq, ampOut, ampSway, full };
}

type Rig = ReturnType<typeof rig>;
type Texture = ReturnType<typeof textureOf>;

interface Flow {
  G: Rig;
  tx: Texture;
  isBowl: boolean;
  end: number;
  n: number;
  short: number;
  phase: (phi: number, y: number) => number;
  ramp: (y: number) => number;
  body: (y: number) => number;
  turn: (t: number) => number;
  endAt: (phi: number) => number;
}

/** Three layers of locks over the mass: wide dark under-locks, the main surface, bright strands. */
function layers(k: HairKit, f: Flow) {
  const { G, tx, isBowl, n, short } = f;
  const { T, W } = tx;
  const rag = (isBowl ? 0.05 : lerp(0.3, 0.07, short)) + 0.45 * T * (isBowl ? 0.3 : 1);
  const LAYERS = [
    { count: 64, lift: 0.03, w: 0.36, shade: 0.34 },
    { count: 96, lift: 0.07, w: 0.26, shade: 0.5 },
    { count: 60, lift: 0.105, w: 0.12 + 0.05 * T, shade: 0.66 },
  ];
  for (const L of LAYERS)
    for (let i = 0; i < L.count; i++) {
      const side = i % 2 ? 1 : -1,
        phi = side * lerp(G.open, 180, (Math.floor(i / 2) + k.rnd()) / (L.count / 2)),
        tone = L.shade + 0.12 * (k.rnd() - 0.5);
      const own = 0.5 * (k.rnd() - 0.5),
        amp = 0.8 + 0.4 * k.rnd(),
        lift = L.lift * (1 + 0.5 * T),
        depth = 0.6 + (0.4 * L.lift) / 0.105;
      const path = G.fall({
        phi,
        end: f.endAt(phi) + rag * (k.rnd() - 0.5),
        lift,
        n,
        crown: 0.04 + 0.04 * T,
        sway: (y) => tx.ampSway * amp * f.ramp(y) * Math.sin(f.phase(phi, y) + own),
        out: (y, t) =>
          f.body(y) * depth +
          tx.ampOut * amp * f.ramp(y) * Math.cos(f.phase(phi, y) + own) -
          f.turn(t) * (isBowl ? 1 : lerp(0.3, 1, ss(62, 100, Math.abs(phi)))),
      });
      const ys = path.map((q) => q[1]),
        last = ys.length - 1;
      // a dark root; on straight hair a band of shine; on waves the crest of each catches the light
      k.lock(path, {
        width: taper(L.w * (0.8 + 0.4 * k.rnd()), lerp(0.6, 0.3, short) + 0.15 * T),
        shade: (t) => {
          const y = ys[Math.round(t * last)]!;
          return (
            tone -
            0.22 * (1 - ss(0, 0.07, t)) +
            (1 - W) *
              (0.34 * bump(t, 0.2, 0.1) * ss(60, 100, Math.abs(phi)) + 0.2 * bump(t, 0.66, 0.16)) +
            W * (0.14 * bump(t, 0.17, 0.1) + 0.24 * f.ramp(y) * Math.cos(f.phase(phi, y) + own))
          );
        },
      });
    }
}

/** The fringe: combed forward from the crown and cut along the hairline. */
function fringeOf(k: HairKit, f: Flow) {
  const h = k.head,
    vol = k.volume,
    { T, ampSway, freq, full } = f.tx;
  const span = f.isBowl ? 62 : 54,
    yTemple = f.isBowl ? f.end : h.eye[1] - 0.15;
  const widths = [0.32, 0.26, 0.14],
    shades = [0.36, 0.5, 0.64];
  for (let L = 0; L < 3; L++)
    for (let i = 0; i < 40; i++) {
      const yaw = lerp(-span, span, (i + k.rnd()) / 40),
        A = Math.abs(yaw),
        own = k.rnd() * 6.28;
      const eTip =
        lerp(k.hairline(yaw) - 1, elAtY(k, yaw, yTemple), ss(34, 60, A)) +
        (2 + 6 * T) * (k.rnd() - 0.5) +
        L;
      const path: Vec[] = [];
      for (let j = 0; j < 10; j++) {
        const t = j / 9,
          wig = ampSway * 0.6 * ss(0.3, 0.8, t) * Math.sin(t * freq * 1.6 + own);
        const m =
          0.04 +
          0.03 * L +
          (0.08 + 0.05 * vol + 0.3 * full) *
            Math.sin(Math.PI * Math.pow(t, 0.8)) *
            (0.5 + 0.25 * L);
        path.push(
          over(k, k.scalp(yaw * lerp(0.3, 1, Math.pow(t, 0.7)) + wig, lerp(74, eTip, t), m), m),
        );
      }
      k.lock(path, {
        width: taper(widths[L]!, 0.4),
        shade: (t) => shades[L]! - 0.2 * (1 - ss(0, 0.1, t)) + 0.26 * bump(t, 0.5, 0.2),
      });
    }
}

/** A few shorter pieces that frame the face, hanging just in front of the ears. */
function framing(k: HairKit, f: Flow) {
  const h = k.head,
    { G, tx, end, n } = f;
  for (let i = 0; i < 6; i++) {
    const side = i % 2 ? 1 : -1,
      fr = Math.floor(i / 2) / 2,
      phi = side * (G.open - 4 + 10 * fr),
      own = k.rnd() * 6.28;
    const path = G.fall({
      phi,
      end: Math.max(end, h.chinY - 0.3 - 0.9 * fr) + 0.2 * k.rnd(),
      lift: 0.12,
      n: Math.max(9, n >> 1),
      a: G.aFront + 6 * fr,
      out: (y, t) =>
        f.body(y) * 0.8 -
        0.1 * ss(0.5, 1, t) * (1 - tx.T) +
        tx.ampOut * f.ramp(y) * Math.cos(tx.freq * y + own),
      sway: (y) => tx.ampSway * 0.7 * f.ramp(y) * Math.sin(tx.freq * y + own),
    });
    k.lock(path, {
      width: taper(0.17),
      shade: (t) => 0.62 - 0.2 * (1 - ss(0, 0.08, t)) + 0.15 * bump(t, 0.5, 0.2),
    });
  }
}

/**
 * The hair the sliders make when Length (p:long) is above zero: one flow of locks from a parting
 * (or, for the bowl, the crown) over the scalp, past the ears and down to the ends.
 */
export const CLASSIC_LONG: HairStyle = {
  code: -1,
  id: "classic-long",
  build(k) {
    const h = k.head,
      bowl = clamp(k.param("bowl")),
      long = clamp(k.param("long")),
      isBowl = bowl > 0;
    const tx = textureOf(k),
      { T, freq, full } = tx;
    const end = isBowl
      ? lerp(h.earTop - 0.55 * (h.earTop - h.earBottom), h.earTop - 0.02, bowl)
      : Math.min(lerp(0.9, -3.5, long), h.earBottom + 0.1);
    // a low hairline is a fringe: the rest falls from behind it
    const fringe = isBowl || k.hairline(0) < 13;
    const G = rig(
      k,
      isBowl
        ? { open: 58, from: 70 }
        : {
            open: fringe ? 57 : 59,
            from: fringe ? 62 : undefined,
            partX: fringe ? 0 : 0.22,
            split: T > 0.5 ? 104 : 96,
            round: ss(-2.0, -1.3, end),
          },
    );
    const len = G.yHang - end,
      short = ss(3.4, 1.2, len);
    const phase = (phi: number, y: number) =>
      freq * y + 1.3 * Math.sin(phi * DEG * 2.2) + 0.4 * Math.sin(phi * DEG * 5 + 1);
    const ramp = (y: number) => ss(lerp(1.6, 2.5, T), lerp(0.4, 1.3, T), y);
    const body = (y: number) => full * ss(G.yHang + 0.1, G.yHang - 2.4, y);
    const tuck = isBowl
      ? Math.max(0.1, G.wide - Math.max(h.earX + 0.05, h.skullX + 0.12))
      : lerp(0.12, 0.16, short) * (1 - 0.8 * T);
    const turn = (t: number) =>
      tuck * (isBowl ? Math.pow(ss(0.1, 1.15, t), 1.5) * 1.25 : ss(0.68, 1, t));
    // a bowl is cut a little lower at the back
    const drop = isBowl
      ? clamp(end - (h.centre[1] + 1.25 * Math.sin((k.hairline(180) - 22) * DEG)), 0.15, 0.6)
      : 0;
    const endAt = (phi: number) =>
      end - drop * ss(95, 150, Math.abs(((((phi + 180) % 360) + 360) % 360) - 180));
    G.mass(
      (phi) => endAt(phi) + lerp(0.25, 0.06, short),
      (y, t) => body(y) * 0.7 - turn(t) * 0.8,
      0.3 - 0.04 * T,
    );
    G.lining(
      0.3 - 0.04 * T,
      Math.max(G.yHang - 0.5, end + 0.5 * len),
      (y, t) => body(y) * 0.7 - turn(t * 0.5) * 0.8,
    );
    const n = Math.round(
      clamp(((len * freq) / 6.28) * 7 * Math.min(1, T * 4), isBowl ? 7 : 11, 40),
    );
    const flow: Flow = { G, tx, isBowl, end, n, short, phase, ramp, body, turn, endAt };
    layers(k, flow);
    if (fringe) fringeOf(k, flow);
    if (!isBowl && end < h.chinY - 0.3) framing(k, flow);
  },
};
