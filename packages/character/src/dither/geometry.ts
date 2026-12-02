/*
 * The `dither` character's geometry, built on the CPU whenever its look changes: the face shaped
 * by its sliders, the scalp pushed out where there is hair, curls, a beard, long hair, glasses and
 * a lofted garment. Ported from the spike's engine (`rebuild`), split into its steps. No GL here:
 * the renderer uploads what this writes.
 */
import { MAX_TUFTS, type Values } from "./controls.js";
import {
  CLASSIC_LONG,
  garmentRings,
  lerp,
  sampleRows,
  ss,
  type HairKit,
  type Vec,
} from "./hair.js";
import type { Prepared, Target } from "./mesh.js";

/** Centre of the head, used for the hairline. */
export const HEAD_CENTRE: Vec = [0, 1.9, 0.1];
/** Hairline and fade line: azimuths (degrees round from the front) and their table sizes. */
export const HA = [0, 35, 58, 66, 80, 85, 100, 108, 116, 150, 180];
export const FA = [0, 35, 60, 100, 125, 150, 180];

const C = HEAD_CENTRE;
const G_RINGS = 50,
  G_SEG = 48,
  G_VERTS = G_RINGS * G_SEG;
/** Room for long hair. */
const HAIR_VERTS = 60000;
/** Room for a bun, a beard and glasses, and the hair. */
const X_VERTS = 4200 + 2200 * 3 + HAIR_VERTS;
const DEG = Math.PI / 180;

/** Material codes in `att.y` (see the scene shader): skin 0, eyeball 128, glasses 215, cloth 255. */
const MAT_EYEBALL = 128,
  MAT_GLASSES = 215,
  MAT_CLOTH = 255;

export interface Geometry {
  prep: Prepared;
  pos: Float32Array;
  nor: Float32Array;
  att: Uint8Array;
  idx: Uint32Array;
  vertexCount: number;
  indexCount: number;
  /** The head's vertices at rest, before expression shapes and eye turns. */
  rest: Float32Array;
  /** The left eye: x, y and the z of the front of the eyeball. */
  eye: number[];
  /** Eyeball vertices of each eye, and each eye's centre. */
  eyeV: [number[], number[]];
  eyeC: [number[], number[]];
  /** Hairline and fade elevations at the azimuths HA and FA. */
  HE: Float32Array;
  FE: Float32Array;
  el: Float32Array;
  az: Float32Array;
  th: Float32Array;
  n0: Float32Array;
  beard: Uint8Array;
}

interface Measures {
  earTop: number;
  earBot: number;
  skullX: number;
  skullBack: number;
  earX: number;
  earY1: number;
  earY0: number;
  lipY: number;
  chinY: number;
  headTop: number;
}

/** Where new vertices and triangles go while the geometry is built. */
interface Out {
  g: Geometry;
  vi: number;
  ii: number;
  rnd: () => number;
}

type Param = (key: string) => number;

/** A repeatable random number generator. */
export const mulberry = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Piecewise-linear lookup of `x` in the table X → Y. */
function pw(X: number[], Y: Float32Array, x: number): number {
  let r = Y[0]!;
  for (let i = 0; i < X.length - 1; i++) {
    if (x < X[i]!) continue;
    const t = Math.min(1, Math.max(0, (x - X[i]!) / (X[i + 1]! - X[i]!)));
    r = Y[i]! + (Y[i + 1]! - Y[i]!) * t;
  }
  return r;
}

/** Add a morph target to positions, `w` times. */
export function addTarget(pos: Float32Array, t: Target | null | undefined, w: number): void {
  if (!t || !w) return;
  const k = t.s * w,
    I = t.i,
    D = t.d;
  for (let j = 0; j < I.length; j++) {
    const o = I[j]! * 3,
      q = j * 3;
    pos[o]! += D[q]! * k;
    pos[o + 1]! += D[q + 1]! * k;
    pos[o + 2]! += D[q + 2]! * k;
  }
}

/** Smooth normals of the head mesh (the first N vertices) from `pos` into `out`. */
export function headNormals(g: Geometry, out: Float32Array): void {
  const { pos } = g,
    { F, N } = g.prep;
  out.fill(0, 0, N * 3);
  for (let f = 0; f < F.length; f += 3) {
    const a = F[f]! * 3,
      b = F[f + 1]! * 3,
      c = F[f + 2]! * 3;
    const ux = pos[b]! - pos[a]!,
      uy = pos[b + 1]! - pos[a + 1]!,
      uz = pos[b + 2]! - pos[a + 2]!;
    const vx = pos[c]! - pos[a]!,
      vy = pos[c + 1]! - pos[a + 1]!,
      vz = pos[c + 2]! - pos[a + 2]!;
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) {
      out[v]! += nx;
      out[v + 1]! += ny;
      out[v + 2]! += nz;
    }
  }
  for (let i = 0; i < N * 3; i += 3) {
    const l = Math.hypot(out[i]!, out[i + 1]!, out[i + 2]!) || 1;
    out[i]! /= l;
    out[i + 1]! /= l;
    out[i + 2]! /= l;
  }
}

/** The arrays for one character, sized for the most it can hold. */
export function createGeometry(prep: Prepared): Geometry {
  const { N, P0, F, MAT } = prep;
  const maxV = N + MAX_TUFTS * 3 + G_VERTS + X_VERTS;
  const eyeV: [number[], number[]] = [[], []];
  for (let i = 0; i < N; i++) if (MAT[i] === MAT_EYEBALL) eyeV[P0[i * 3]! > 0 ? 0 : 1].push(i);
  return {
    prep,
    pos: new Float32Array(maxV * 3),
    nor: new Float32Array(maxV * 3),
    att: new Uint8Array(maxV * 4),
    idx: new Uint32Array(F.length + MAX_TUFTS * 3 + (G_RINGS - 1) * G_SEG * 6 + X_VERTS * 6),
    vertexCount: 0,
    indexCount: 0,
    rest: new Float32Array(N * 3),
    eye: [0.5, 1.7, 1.8],
    eyeV,
    eyeC: [
      [0, 0, 0],
      [0, 0, 0],
    ],
    HE: new Float32Array(HA.length),
    FE: new Float32Array(FA.length),
    el: new Float32Array(N),
    az: new Float32Array(N),
    th: new Float32Array(N),
    n0: new Float32Array(N * 3),
    beard: new Uint8Array(N),
  };
}

/** 1. The face shape: build, heritage, every slider, head width. */
function shapeFace(g: Geometry, p: Param, val: Values): void {
  const { pos } = g,
    { N, P0, MACROS, SHAPES, MEANS, REF } = g.prep;
  pos.set(P0);
  addTarget(pos, MACROS.slim, p("slim"));
  const af = p("african"),
    ca = p("caucasian"),
    as = p("asian"),
    eth = af + ca + as;
  if (eth > 0) {
    addTarget(pos, MACROS.african, af / eth);
    addTarget(pos, MACROS.caucasian, ca / eth);
    addTarget(pos, MACROS.asian, as / eth);
    for (let j = 1; j < 3; j++) {
      const off =
        REF[j]! - (MEANS.african[j]! * af + MEANS.caucasian[j]! * ca + MEANS.asian[j]! * as) / eth;
      if (Math.abs(off) > 1e-4) for (let i = 0; i < N; i++) pos[i * 3 + j]! += off;
    }
  }
  for (const s of SHAPES) {
    const v = val[s.id] ?? 0;
    if (v > 0) addTarget(pos, s.pos, v);
    else if (v < 0) addTarget(pos, s.neg, -v);
  }
  const hx = p("headWidth");
  for (let i = 0; i < N; i++) pos[i * 3]! *= 1 - (1 - hx) * ss(-0.6, 0.4, pos[i * 3 + 1]!);
  headNormals(g, g.n0);
}

/** 2. Where the ears and eyes ended up, and how wide the skull is. */
function measure(g: Geometry): Measures {
  const { pos, el, az } = g,
    { N, MAT, EAR, LIP } = g.prep;
  const m: Measures = {
    earTop: -90,
    earBot: 90,
    skullX: 0,
    skullBack: 0,
    earX: 0,
    earY1: -9,
    earY0: 9,
    lipY: 0,
    chinY: 9,
    headTop: 0,
  };
  let ex = 0,
    ey = 0,
    ez = -9,
    en = 0,
    lipN = 0;
  for (let i = 0; i < N; i++) {
    const X = pos[i * 3]!,
      Y = pos[i * 3 + 1]!,
      Z = pos[i * 3 + 2]!;
    const x = X - C[0],
      y = Y - C[1],
      z = Z - C[2],
      r = Math.hypot(x, y, z) || 1;
    el[i] = (Math.asin(y / r) * 180) / Math.PI;
    az[i] = (Math.atan2(Math.abs(x), z) * 180) / Math.PI;
    if (EAR[i]! > 235) {
      m.earTop = Math.max(m.earTop, el[i]!);
      m.earBot = Math.min(m.earBot, el[i]!);
      m.earX = Math.max(m.earX, Math.abs(X));
      m.earY1 = Math.max(m.earY1, Y);
      m.earY0 = Math.min(m.earY0, Y);
    }
    if (MAT[i] === MAT_EYEBALL) {
      ex += Math.abs(X);
      ey += Y;
      ez = Math.max(ez, Z);
      en++;
    }
    if (MAT[i] !== 0) continue;
    m.headTop = Math.max(m.headTop, Y);
    if (Y > 1.7 && Y < 2.3 && EAR[i]! < 40) {
      m.skullX = Math.max(m.skullX, Math.abs(X));
      m.skullBack = Math.min(m.skullBack, Z);
    }
    if (LIP[i]! > 200) {
      m.lipY += Y;
      lipN++;
    }
    if (Z > 1.6 && Math.abs(X) < 0.3 && Y < m.chinY && Y > -2) m.chinY = Y;
  }
  g.eye[0] = ex / (en || 1);
  g.eye[1] = ey / (en || 1);
  g.eye[2] = ez;
  m.lipY /= lipN || 1;
  return m;
}

/** 3. The hairline, hugging the ear wherever it is. */
function hairline(g: Geometry, p: Param, m: Measures): void {
  const Fh = p("hairFront"),
    Tm = p("hairTemple"),
    E = m.earTop + p("earGap"),
    Nn = p("nape");
  const sb = m.earTop + (m.earBot - m.earTop) * p("sideburn"),
    behind = E + (Nn - E) * 0.55;
  if (Fh > 80) {
    // shaved clean
    g.HE.fill(95);
    g.FE.fill(95);
    return;
  }
  g.HE.set([Fh, Fh - 4, Tm, Math.min(Tm, sb + 4), sb, E - 2, E, E - 4, behind, Nn, Nn - 4]);
  g.FE.set([Fh, Fh - 4, Tm, E, behind, Nn + 6, Nn]);
}

/** 4. Push the scalp out where there is hair. */
function pushScalp(g: Geometry, p: Param): void {
  const { pos, el, az, th, n0 } = g,
    { N, MAT, EAR } = g.prep;
  const top = p("hairTop"),
    fade = p("fade");
  for (let i = 0; i < N; i++) {
    th[i] = 0;
    if (MAT[i] !== 0) continue;
    const x = pos[i * 3]! - C[0],
      y = pos[i * 3 + 1]! - C[1],
      z = pos[i * 3 + 2]! - C[2],
      r = Math.hypot(x, y, z);
    if (r < 1 || n0[i * 3 + 1]! < -0.6) continue;
    const e0 = pw(HA, g.HE, az[i]!);
    const hair = ss(e0 - 2, e0 + 10, el[i]!) * (1 - ss(0.15, 0.6, EAR[i]! / 255));
    if (hair <= 0) continue;
    const span = fade + (12 - fade) * (1 - ss(30, 75, az[i]!));
    const thick = hair > 0.05 ? ss(0, 1, (el[i]! - pw(FA, g.FE, az[i]!)) / span) : 0;
    th[i] = thick * hair;
    const dsp = (hair * (0.03 + top * thick)) / r;
    pos[i * 3]! += x * dsp;
    pos[i * 3 + 1]! += y * dsp;
    pos[i * 3 + 2]! += z * dsp;
  }
}

/** Whether a skin vertex at (|x|, y, z) grows beard, for a beard of size `bd` reaching up to `top`. */
function bearded(bd: number, m: Measures, top: number, q: Vec): boolean {
  const [X, Y, Z] = q;
  // a full beard keeps one clean line from the mouth corner back to the ear
  if (bd > 0.5)
    return Z > -0.55 && (X <= 0.75 ? Z > 1.15 && Y < top : Y < m.lipY + 0.12 + (1.9 - Z) * 0.27);
  const front = Z > 1.15 && Y < top && X < lerp(0.55, 2, bd);
  // leave the cheeks clear above the line from the mouth corner to the ear
  const cheek = Y > m.lipY - 0.1 + Math.max(0, X - 0.75) * 0.9 && Z > 1.15 && X > 0.75;
  return front && !cheek;
}

/** 4b. A beard: the jaw, chin and upper lip grow hair. */
function growBeard(g: Geometry, p: Param, m: Measures): void {
  const { pos, th, n0, beard } = g,
    { N, MAT, LIP, EAR } = g.prep;
  const bd = p("beard"),
    bfade = p("beardFade");
  beard.fill(0);
  if (bd <= 0) return;
  const topY = lerp(m.lipY - 0.25, m.lipY + 0.42, Math.min(1, bd * 1.4));
  for (let i = 0; i < N; i++) {
    if (MAT[i] !== 0 || LIP[i]! > 60 || EAR[i]! > 140) continue;
    const X = Math.abs(pos[i * 3]!),
      Y = pos[i * 3 + 1]!,
      Z = pos[i * 3 + 2]!;
    // the neck stays bare
    if (Y < m.chinY - 0.55 - 0.3 * bd + Math.max(0, 1.2 - Z) * 0.62) continue;
    if (!bearded(bd, m, topY, [X, Y, Z])) continue;
    const fadeK =
      X <= 0.75 && Z > 1.15
        ? 1
        : 1 - bfade * (1 - ss(-0.2, 1.75, Z) * ss(m.lipY + 0.75, m.lipY - 0.35, Y));
    beard[i] = Math.round(255 * fadeK) || 1;
    th[i] = Math.max(th[i]!, 0.55);
    for (let j = 0; j < 3; j++) pos[i * 3 + j]! += n0[i * 3 + j]! * 0.05;
  }
}

/** 4c. The neck stays inside the collar, so a forward neck does not come through the cloth. */
function tuckNeck(g: Geometry, p: Param): void {
  const { pos } = g,
    { N } = g.prep;
  const cw0 = p("collarWidth"),
    top = -0.65 + p("collarHeight");
  for (let i = 0; i < N; i++) {
    const Y = pos[i * 3 + 1]!;
    if (Y > top - 0.15) continue;
    const t = Math.min(1, (top - Y) / 1.05),
      ra = lerp(1.02, 1.1, t) * cw0,
      rb = lerp(1.22, 1.25, t) * cw0,
      zc = lerp(-0.22, -0.42, t) - (top - 0.15 - Y) * 0.05;
    const x = pos[i * 3]!,
      z = pos[i * 3 + 2]! - zc,
      d = Math.hypot(x / ra, z / rb),
      lim = lerp(0.97, 0.8, Math.min(1, (top - 0.15 - Y) / 0.5));
    if (d <= lim) continue;
    pos[i * 3] = (x * lim) / d;
    pos[i * 3 + 2] = zc + (z * lim) / d;
  }
}

/** The rest pose, the eye centres and the head's own attributes, once the head is shaped. */
function settleHead(g: Geometry): void {
  const { pos, att, rest } = g,
    { N, IRIS, MAT, LIP } = g.prep;
  headNormals(g, g.nor);
  rest.set(pos.subarray(0, N * 3));
  for (let s = 0; s < 2; s++) {
    const c = g.eyeC[s]!,
      verts = g.eyeV[s]!,
      n = verts.length || 1;
    c[0] = c[1] = c[2] = 0;
    for (const i of verts) for (let j = 0; j < 3; j++) c[j]! += rest[i * 3 + j]!;
    for (let j = 0; j < 3; j++) c[j]! /= n;
  }
  for (let i = 0; i < N; i++) {
    const b = g.beard[i]!;
    att[i * 4] = IRIS[i]!;
    att[i * 4 + 1] = MAT[i]!;
    att[i * 4 + 2] = LIP[i]!;
    att[i * 4 + 3] = b ? 128 + Math.round((89 * b) / 255) : 0;
  }
  g.idx.set(g.prep.F);
}

/** One vertex. Returns its index. */
function put(o: Out, q: Vec, n: Vec, mat: number, hair: number): number {
  const { pos, nor, att } = o.g,
    v = o.vi;
  for (let j = 0; j < 3; j++) {
    pos[v * 3 + j] = q[j]!;
    nor[v * 3 + j] = n[j]!;
  }
  att[v * 4] = 0;
  att[v * 4 + 1] = mat;
  att[v * 4 + 2] = 0;
  att[v * 4 + 3] = hair;
  return o.vi++;
}

/** Triangles over a grid of `rows` x `cols` vertices from `g0`; `wrap` joins the last column to the first. */
function grid(o: Out, g0: number, rows: number, cols: number, wrap: boolean): void {
  const idx = o.g.idx;
  for (let r = 0; r < rows - 1; r++)
    for (let k = 0; k < (wrap ? cols : cols - 1); k++) {
      const a0 = g0 + r * cols + k,
        a1 = g0 + r * cols + ((k + 1) % cols);
      for (const v of [a0, a0 + cols, a1, a1, a0 + cols, a1 + cols]) idx[o.ii++] = v;
    }
}

/** A tiny curl: a triangle of size `sz` around a point, facing `n`. */
function tuft(o: Out, q: Vec, n: Vec, sz: number, w: number): void {
  for (let j = 0; j < 3; j++) {
    const qx = o.rnd() - 0.5,
      qy = o.rnd() - 0.5,
      qz = o.rnd() - 0.5,
      ql = Math.hypot(qx, qy, qz) || 1;
    const v = put(
      o,
      [q[0] + (qx / ql) * sz, q[1] + (qy / ql) * sz, q[2] + (qz / ql) * sz],
      n,
      0,
      w,
    );
    o.g.idx[o.ii++] = v;
  }
}

/** The faces that may carry hair (or beard), weighted by area and thickness. */
function hairFaces(g: Geometry, onBeard: boolean) {
  const { pos, th, beard } = g,
    F = g.prep.F;
  const cand: number[] = [],
    cum: number[] = [];
  let total = 0;
  for (let f = 0; f < F.length; f += 3) {
    const a = F[f]!,
      b = F[f + 1]!,
      c = F[f + 2]!,
      ft = (th[a]! + th[b]! + th[c]!) / 3;
    const allBeard = !!(beard[a] && beard[b] && beard[c]);
    if (ft <= 0.3 || allBeard !== onBeard) continue;
    if (onBeard && Math.min(beard[a]!, beard[b]!, beard[c]!) < 150) continue;
    const ux = pos[b * 3]! - pos[a * 3]!,
      uy = pos[b * 3 + 1]! - pos[a * 3 + 1]!,
      uz = pos[b * 3 + 2]! - pos[a * 3 + 2]!;
    const vx = pos[c * 3]! - pos[a * 3]!,
      vy = pos[c * 3 + 1]! - pos[a * 3 + 1]!,
      vz = pos[c * 3 + 2]! - pos[a * 3 + 2]!;
    total +=
      Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) * Math.pow(ft, 1.5);
    cand.push(f);
    cum.push(total);
  }
  return { cand, cum, total };
}

/** 5. Curls: tiny tufts scattered over the thick part of the hair (or the beard). */
function scatter(o: Out, p: Param, count: number, onBeard: boolean): void {
  if (count <= 0) return;
  const g = o.g,
    { pos, nor, th } = g,
    F = g.prep.F;
  const { cand, cum, total } = hairFaces(g, onBeard);
  const size = p("curlSize"),
    lift = p("curlLift");
  for (let k = 0; k < count && cand.length; k++) {
    const u = o.rnd() * total;
    let lo = 0,
      hi = cum.length - 1;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (cum[m]! < u) lo = m + 1;
      else hi = m;
    }
    const f = cand[lo]!,
      a = F[f]!,
      b = F[f + 1]!,
      c = F[f + 2]!;
    let w0 = o.rnd(),
      w1 = o.rnd();
    if (w0 + w1 > 1) {
      w0 = 1 - w0;
      w1 = 1 - w1;
    }
    const w2 = 1 - w0 - w1;
    const mixv = (arr: Float32Array, j: number) =>
      arr[a * 3 + j]! * w0 + arr[b * 3 + j]! * w1 + arr[c * 3 + j]! * w2;
    const nn: Vec = [mixv(nor, 0), mixv(nor, 1), mixv(nor, 2)];
    const nl = Math.hypot(nn[0], nn[1], nn[2]) || 1;
    const n: Vec = [nn[0] / nl, nn[1] / nl, nn[2] / nl];
    const tm = th[a]! * w0 + th[b]! * w1 + th[c]! * w2,
      up = onBeard ? o.rnd() * 0.04 : o.rnd() * lift * tm - 0.01,
      sz = (onBeard ? 0.045 : size) * (0.67 + 0.66 * o.rnd());
    const q: Vec = [mixv(pos, 0) + n[0] * up, mixv(pos, 1) + n[1] * up, mixv(pos, 2) + n[2] * up];
    tuft(o, q, n, sz, onBeard ? 217 : 255);
  }
}

/** 5c. A bun, high on the back of the head. */
function bun(o: Out, size: number, headTop: number): void {
  if (size <= 0) return;
  const R = 0.5 * size,
    cy = headTop - 0.12,
    cz = -0.95,
    ROWS = 9,
    COLS = 14,
    g0 = o.vi;
  for (let r = 0; r < ROWS; r++)
    for (let k = 0; k < COLS; k++) {
      const a = (Math.PI * r) / (ROWS - 1),
        b = (2 * Math.PI * k) / COLS;
      const n: Vec = [Math.sin(a) * Math.cos(b), Math.cos(a), Math.sin(a) * Math.sin(b)];
      put(o, [n[0] * R, cy + n[1] * R * 0.9, cz + n[2] * R], n, 0, 255);
    }
  grid(o, g0, ROWS, COLS, true);
}

const YB = 40,
  EB = 20;

/** The mean of a scalp-map cell's filled neighbours, or 0 when none is filled. */
function neighbourMean(prev: Float32Array, e: number, k: number): number {
  let sum = 0,
    cnt = 0;
  for (const [de, dk] of [
    [0, 1],
    [0, -1],
    [1, 0],
    [-1, 0],
  ] as const) {
    const e2 = e + de;
    if (e2 < 0 || e2 >= EB) continue;
    const v = prev[e2 * YB + ((k + dk + YB) % YB)]!;
    if (v > 0) {
      sum += v;
      cnt++;
    }
  }
  return cnt ? sum / cnt : 0;
}

/** Distance from the head's centre to the scalp, by yaw and elevation in 9 degree cells. */
function scalpMap(g: Geometry): Float32Array {
  const { pos } = g,
    { N, MAT, EAR } = g.prep;
  const map = new Float32Array(YB * EB);
  for (let i = 0; i < N; i++) {
    if (MAT[i] !== 0 || EAR[i]! > 100) continue;
    const x = pos[i * 3]! - C[0],
      y = pos[i * 3 + 1]! - C[1],
      z = pos[i * 3 + 2]! - C[2],
      r = Math.hypot(x, y, z) || 1;
    const b =
      Math.min(YB - 1, Math.floor((Math.atan2(x, z) / DEG + 180) / 9)) +
      YB * Math.min(EB - 1, Math.floor((Math.asin(y / r) / DEG + 90) / 9));
    if (r > map[b]!) map[b] = r;
  }
  // fill the holes (the ears, the face) from their neighbours
  for (let pass = 0; pass < 6; pass++) {
    const prev = map.slice();
    for (let e = 0; e < EB; e++)
      for (let k = 0; k < YB; k++)
        if (!(prev[e * YB + k]! > 0)) map[e * YB + k] = neighbourMean(prev, e, k);
  }
  return map;
}

/** The kit a hairstyle builds with, for this head. */
function hairKit(o: Out, p: Param, m: Measures, code: number): HairKit {
  const g = o.g,
    { pos, nor, att, idx } = g;
  const vEnd = Math.floor(pos.length / 3) - G_VERTS - 1200,
    iEnd = idx.length - (G_RINGS - 1) * G_SEG * 6 - 7200;
  const map = scalpMap(g);
  const scalpR = (yaw: number, e: number) => {
    const fy = ((((yaw + 180) % 360) + 360) % 360) / 9 - 0.5,
      fe = Math.min(EB - 1, Math.max(0, (e + 90) / 9 - 0.5));
    const k0 = Math.floor(fy),
      e0 = Math.min(EB - 2, Math.floor(fe)),
      a = fy - k0,
      b = fe - e0,
      at = (k: number, e2: number) => map[e2 * YB + ((k + YB) % YB)]!;
    return lerp(
      lerp(at(k0, e0), at(k0 + 1, e0), a),
      lerp(at(k0, e0 + 1), at(k0 + 1, e0 + 1), a),
      b,
    );
  };
  const dir = (yaw: number, e: number): Vec => [
    Math.sin(yaw * DEG) * Math.cos(e * DEG),
    Math.sin(e * DEG),
    Math.cos(yaw * DEG) * Math.cos(e * DEG),
  ];
  const outOf = (q: Vec): Vec => {
    const x = q[0],
      y = Math.max(0, q[1] - C[1]),
      z = q[2] - C[2],
      l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
  };
  const unit = (v: number) => Math.round(255 * Math.min(1, Math.max(0, v)));
  const hput = (q: Vec, n: Vec, u = 0, shade = 0.5) => {
    if (o.vi >= vEnd) return vEnd - 1;
    const v = put(o, q, n, 0, 242);
    att[v * 4] = unit(u);
    att[v * 4 + 2] = unit(shade);
    return v;
  };
  const htri = (a: number, b: number, c: number) => {
    if (o.ii + 3 > iEnd) return;
    idx[o.ii++] = a;
    idx[o.ii++] = b;
    idx[o.ii++] = c;
  };
  const hgrid = (g0: number, rows: number, cols: number, wrap: boolean) => {
    for (let r = 0; r < rows - 1; r++)
      for (let k = 0; k < (wrap ? cols : cols - 1); k++) {
        const a0 = g0 + r * cols + k,
          a1 = g0 + r * cols + ((k + 1) % cols);
        htri(a0, a0 + cols, a1);
        htri(a1, a0 + cols, a1 + cols);
      }
  };
  /** A normal for a sheet vertex from its neighbours, facing away from the head. */
  const sheetNormal = (
    g0: number,
    rows: number,
    cols: number,
    wrap: boolean,
    r: number,
    c: number,
  ) => {
    const at3 = (rr: number, cc: number) =>
      (g0 +
        Math.min(rows - 1, Math.max(0, rr)) * cols +
        (wrap ? (cc + cols) % cols : Math.min(cols - 1, Math.max(0, cc)))) *
      3;
    const a = at3(r - 1, c),
      b = at3(r + 1, c),
      d = at3(r, c - 1),
      e = at3(r, c + 1),
      me = (g0 + r * cols + c) * 3;
    const ux = pos[b]! - pos[a]!,
      uy = pos[b + 1]! - pos[a + 1]!,
      uz = pos[b + 2]! - pos[a + 2]!,
      wx = pos[e]! - pos[d]!,
      wy = pos[e + 1]! - pos[d + 1]!,
      wz = pos[e + 2]! - pos[d + 2]!;
    let nx = uy * wz - uz * wy,
      ny = uz * wx - ux * wz,
      nz = ux * wy - uy * wx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl;
    ny /= nl;
    nz /= nl;
    const away = outOf([pos[me]!, pos[me + 1]!, pos[me + 2]!]);
    const s = nx * away[0] + ny * away[1] + nz * away[2] < 0 ? -1 : 1;
    nor[me] = nx * s;
    nor[me + 1] = ny * s;
    nor[me + 2] = nz * s;
  };
  const hrnd = mulberry(0xa11ce + code);
  const HE = g.HE;
  const kit: HairKit = {
    head: {
      centre: [C[0], C[1], C[2]],
      top: m.headTop,
      skullX: m.skullX,
      skullBack: m.skullBack,
      earX: m.earX,
      earTop: m.earY1,
      earBottom: m.earY0,
      eye: [g.eye[0]!, g.eye[1]!, g.eye[2]!],
      chinY: m.chinY,
    },
    param: p,
    length: p("long"),
    volume: p("longVolume"),
    rnd: hrnd,
    scalpR,
    scalp: (yaw, e, lift = 0) => {
      const d = dir(yaw, e),
        r = scalpR(yaw, e) + lift;
      return [C[0] + d[0] * r, C[1] + d[1] * r, C[2] + d[2] * r];
    },
    hairline: (yaw) => pw(HA, HE, Math.abs(((((yaw + 180) % 360) + 360) % 360) - 180)),
    clear: (q, margin = 0.03) => {
      const x = q[0] - C[0],
        y = q[1] - C[1],
        z = q[2] - C[2],
        r = Math.hypot(x, y, z) || 1,
        need = scalpR(Math.atan2(x, z) / DEG, Math.asin(y / r) / DEG) + margin;
      return r >= need ? q : [C[0] + (x / r) * need, C[1] + (y / r) * need, C[2] + (z / r) * need];
    },
    spline: (pts, count) => {
      const out: Vec[] = [];
      const rows = pts.map((q) => [q[0], q[1], q[2]]);
      for (let k = 0; k < count; k++) {
        const r = sampleRows(rows, (k / (count - 1)) * (pts.length - 1));
        out.push([r[0]!, r[1]!, r[2]!]);
      }
      return out;
    },
    put: hput,
    tri: htri,
    lock: (path, opt = {}) => {
      const n = path.length;
      if (n < 2) return;
      const A = Math.min(5, Math.max(2, Math.round(opt.across ?? 3))),
        w0 = typeof opt.width === "number" ? opt.width : 0.2;
      const wAt =
        typeof opt.width === "function" ? opt.width : (t: number) => w0 * (1 - 0.6 * ss(0.7, 1, t));
      const shade = opt.shade;
      const sAt = typeof shade === "function" ? shade : () => shade ?? 0.5;
      const du = Math.max(2, opt.strands ?? Math.round(wAt(0.4) * 40)) / 96,
        u0 = hrnd() * (1 - du),
        g0 = o.vi;
      if (o.vi + n * A > vEnd) return;
      for (let i = 0; i < n; i++) {
        const q = path[i]!,
          t = i / (n - 1);
        const [s, f] = lockFrame(path, i, opt.out ? opt.out(q, t) : outOf(q));
        const w = wAt(t),
          bulge = opt.bulge ?? w * 0.25,
          sh = sAt(t);
        for (let j = 0; j < A; j++) {
          const k = (j / (A - 1)) * 2 - 1,
            lift = bulge * (1 - k * k);
          const nn: Vec = [f[0] + s[0] * k * 0.8, f[1] + s[1] * k * 0.8, f[2] + s[2] * k * 0.8];
          const nl = Math.hypot(nn[0], nn[1], nn[2]) || 1;
          hput(
            [
              q[0] + (s[0] * k * w) / 2 + f[0] * lift,
              q[1] + (s[1] * k * w) / 2 + f[1] * lift,
              q[2] + (s[2] * k * w) / 2 + f[2] * lift,
            ],
            [nn[0] / nl, nn[1] / nl, nn[2] / nl],
            u0 + (du * j) / (A - 1),
            sh,
          );
        }
      }
      hgrid(g0, n, A, false);
    },
    sheet: (rows, cols, at, wrap = false) => {
      if (o.vi + rows * cols > vEnd) return;
      const g0 = o.vi,
        own: boolean[] = [];
      for (let r = 0; r < rows; r++)
        for (let c = 0; c < cols; c++) {
          const tc = wrap ? c / cols : c / (cols - 1);
          const v = at(r, c, r / (rows - 1), tc);
          own.push(!!v.n);
          hput(v.p, v.n ?? [0, 1, 0], v.u ?? tc, v.shade ?? 0.5);
        }
      for (let r = 0; r < rows; r++)
        for (let c = 0; c < cols; c++)
          if (!own[r * cols + c]) sheetNormal(g0, rows, cols, wrap, r, c);
      hgrid(g0, rows, cols, wrap);
    },
    tuft: (q, n, size) => {
      if (o.vi + 3 <= vEnd) tuft(o, q, n, size, 255);
    },
    room: () => vEnd - o.vi,
  };
  return kit;
}

/** Across (`s`) and facing (`f`) directions of a lock at point `i`, squared up to the path. */
function lockFrame(path: Vec[], i: number, facing: Vec): [Vec, Vec] {
  const n = path.length,
    a = path[Math.max(i - 1, 0)]!,
    b = path[Math.min(i + 1, n - 1)]!;
  let tx = b[0] - a[0],
    ty = b[1] - a[1],
    tz = b[2] - a[2];
  const tl = Math.hypot(tx, ty, tz) || 1;
  tx /= tl;
  ty /= tl;
  tz /= tl;
  const [ox, oy, oz] = facing;
  let sx = ty * oz - tz * oy,
    sy = tz * ox - tx * oz,
    sz = tx * oy - ty * ox,
    sl = Math.hypot(sx, sy, sz);
  if (sl < 0.05) {
    sx = tz;
    sy = 0;
    sz = -tx;
    sl = Math.hypot(sx, sy, sz) || 1;
  }
  sx /= sl;
  sy /= sl;
  sz /= sl;
  return [
    [sx, sy, sz],
    [sy * tz - sz * ty, sz * tx - sx * tz, sx * ty - sy * tx],
  ];
}

const TUBE = 0.045,
  TUBE_SEG = 28,
  TUBE_SIDE = 5;

/** A round tube along a path of points: a glasses rim, arm or bridge. */
function tube(o: Out, pts: number[][], closed: boolean): void {
  const g0 = o.vi,
    n = pts.length;
  for (let i = 0; i < n; i++) {
    const q = pts[i]!;
    const a = !closed && i === 0 ? q : pts[(i - 1 + n) % n]!;
    const b = !closed && i === n - 1 ? q : pts[(i + 1) % n]!;
    let tx = b[0]! - a[0]!,
      ty = b[1]! - a[1]!,
      tz = b[2]! - a[2]!;
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl;
    ty /= tl;
    tz /= tl;
    // two directions across the tube
    let ux = ty,
      uy = -tx,
      uz = 0;
    if (Math.hypot(ux, uy) < 0.2) {
      ux = 0;
      uy = -tz;
      uz = ty;
    }
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul;
    uy /= ul;
    uz /= ul;
    const wx = ty * uz - tz * uy,
      wy = tz * ux - tx * uz,
      wz = tx * uy - ty * ux;
    for (let k = 0; k < TUBE_SIDE; k++) {
      const a2 = (2 * Math.PI * k) / TUBE_SIDE,
        ca = Math.cos(a2),
        sa = Math.sin(a2);
      const nv: Vec = [ux * ca + wx * sa, uy * ca + wy * sa, uz * ca + wz * sa];
      put(
        o,
        [q[0]! + nv[0] * TUBE, q[1]! + nv[1] * TUBE, q[2]! + nv[2] * TUBE],
        nv,
        MAT_GLASSES,
        0,
      );
    }
  }
  const rows = closed ? n + 1 : n,
    idx = o.g.idx;
  for (let r = 0; r < rows - 1; r++)
    for (let k = 0; k < TUBE_SIDE; k++) {
      const r1 = (r + 1) % n,
        a0 = g0 + r * TUBE_SIDE + k,
        a1 = g0 + r * TUBE_SIDE + ((k + 1) % TUBE_SIDE),
        b0 = g0 + r1 * TUBE_SIDE + k,
        b1 = g0 + r1 * TUBE_SIDE + ((k + 1) % TUBE_SIDE);
      for (const v of [a0, b0, a1, a1, b0, b1]) idx[o.ii++] = v;
    }
}

interface GlassesFrame {
  /** Centre of a lens across and up, its half width and half height, and the frame's depth. */
  cxG: number;
  cyG: number;
  RW: number;
  RH: number;
  zf: number;
}

/** How far forward the frame must sit to clear the nose bridge and the brow. */
function glassesPush(g: Geometry, frame: GlassesFrame): number {
  const { cxG, cyG, RW, RH, zf } = frame,
    { pos } = g,
    { N, MAT } = g.prep;
  let push = 0;
  for (let i = 0; i < N; i++) {
    if (MAT[i] !== 0) continue;
    const X = Math.abs(pos[i * 3]!),
      Y = pos[i * 3 + 1]!;
    if (Y < cyG - 0.1 || Y > cyG + RH + 0.08 || X > cxG + RW) continue;
    const bridge = X < cxG - RW + 0.05 && Y < cyG + 0.25,
      brow = Y > cyG + RH - 0.12 && X > cxG - RW;
    if (!bridge && !brow) continue;
    const curve = zf - 0.22 * Math.pow(Math.max(X, cxG - RW) / 1.2, 2);
    push = Math.max(push, pos[i * 3 + 2]! + TUBE + 0.03 - curve);
  }
  return Math.min(push, 0.6);
}

/** 5d. Glasses: 1 round, 2 rectangular. */
function glasses(o: Out, kind: number, earX: number): void {
  if (kind < 0.5) return;
  const g = o.g,
    eye = g.eye;
  const rect = kind >= 1.5,
    RH = rect ? 0.36 : 0.5;
  const cyG = eye[1]! - 0.04;
  // the lenses keep a gap over the nose for the bridge
  let RW = rect ? 0.56 : 0.5,
    cxG = eye[0]! + 0.03;
  const short = 0.17 - (cxG - RW);
  if (short > 0) {
    cxG += short * 0.5;
    RW -= short * 0.5;
  }
  // the frame sits clear of the face
  const zf = eye[2]! + 0.2 + glassesPush(g, { cxG, cyG, RW, RH, zf: eye[2]! + 0.2 });
  const zAt = (x: number) => zf - 0.22 * Math.pow(Math.abs(x) / 1.2, 2);
  const armX = Math.max(earX, 1.5);
  for (const side of [1, -1]) {
    const ring: number[][] = [];
    for (let k = 0; k < TUBE_SEG; k++) {
      const a = (2 * Math.PI * k) / TUBE_SEG,
        c = Math.cos(a),
        s = Math.sin(a),
        e = rect ? 0.38 : 1;
      const X = Math.sign(c) * Math.pow(Math.abs(c), e) * RW,
        Y = Math.sign(s) * Math.pow(Math.abs(s), e) * RH;
      ring.push([side * cxG + X, cyG + Y, zAt(side * cxG + X)]);
    }
    tube(o, ring, true);
    const hx0 = side * (cxG + RW),
      hz0 = zAt(cxG + RW);
    tube(
      o,
      [
        [hx0, cyG + 0.08, hz0],
        [side * (armX + 0.02), cyG + 0.1, hz0 - 0.55],
        [side * (armX - 0.02), cyG + 0.06, 0.35],
      ],
      false,
    );
  }
  const bz = zAt(cxG - RW);
  tube(
    o,
    [
      [-(cxG - RW), cyG + 0.06, bz],
      [0, cyG + 0.14, bz + 0.06],
      [cxG - RW, cyG + 0.06, bz],
    ],
    false,
  );
}

/** 6. The garment: a loft of tilted ellipses from the collar to below the frame. */
function garment(o: Out, p: Param): void {
  const S = garmentRings(p),
    g0 = o.vi;
  for (let r = 0; r < G_RINGS; r++) {
    const row = sampleRows(S, (r / (G_RINGS - 1)) * (S.length - 1));
    const yc = row[0]!,
      zc = row[1]!,
      ra = row[2]!,
      rb = row[3]!,
      tl = (row[4]! * Math.PI) / 180;
    for (let k = 0; k < G_SEG; k++) {
      const ph = (2 * Math.PI * k) / G_SEG;
      put(
        o,
        [
          ra * Math.cos(ph),
          yc - rb * Math.sin(ph) * Math.sin(tl),
          zc + rb * Math.sin(ph) * Math.cos(tl),
        ],
        [0, 0, 1],
        MAT_CLOTH,
        0,
      );
    }
  }
  grid(o, g0, G_RINGS, G_SEG, true);
}

/** Build the whole character from its values: the head, its hair, glasses and the garment. */
export function buildGeometry(g: Geometry, val: Values): void {
  const p: Param = (k) => val["p:" + k] ?? 0;
  shapeFace(g, p, val);
  const m = measure(g);
  hairline(g, p, m);
  pushScalp(g, p);
  growBeard(g, p, m);
  tuckNeck(g, p);
  settleHead(g);
  const o: Out = { g, vi: g.prep.N, ii: g.prep.F.length, rnd: mulberry(0x51ed) };
  // with some Length the long hair covers the scalp and carries its own texture: no curls
  const long = p("long") > 0;
  scatter(o, p, long ? 0 : Math.round(p("curls")), false);
  scatter(o, p, Math.round(2200 * p("beard")), true);
  bun(o, p("bun"), m.headTop);
  if (long) CLASSIC_LONG.build(hairKit(o, p, m, CLASSIC_LONG.code));
  glasses(o, p("glasses"), m.earX);
  garment(o, p);
  g.vertexCount = o.vi;
  g.indexCount = o.ii;
}
