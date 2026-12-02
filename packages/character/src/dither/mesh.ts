/*
 * The mesh file of the `dither` style (`assets/dither-mesh.json`, made by `tools/build_mesh.py`
 * from the MakeHuman base mesh): the head and neck as int16 positions, and every face shape as a
 * sparse morph target. Unpacked once per file and shared by every character drawn from it.
 */

/** A sparse morph target: vertex ids and int16 offsets, both base64, and their scale. */
export interface PackedTarget {
  s: number;
  i: string;
  d: string;
  n: number;
}

/** The file produced by tools/build_mesh.py. */
export interface DitherMesh {
  scale: number;
  n: number;
  pos: string;
  idx: string;
  mat: string;
  iris: string;
  lip: string;
  ear: string;
  macros: Record<string, PackedTarget | null>;
  expr: Record<string, PackedTarget | null>;
  joints: Record<string, number[]>;
  sliders: {
    key: string;
    group: string;
    label: string;
    neg: PackedTarget | null;
    pos: PackedTarget | null;
    def: number;
  }[];
}

/** A morph target, unpacked: offset `d[j*3..]` times `s` moves vertex `i[j]`. */
export interface Target {
  s: number;
  i: Uint16Array;
  d: Int16Array;
}

export type Heritage = "african" | "caucasian" | "asian";

/** The mesh, unpacked. */
export interface Prepared {
  N: number;
  P0: Float32Array;
  F: Uint16Array;
  /** Per vertex: 0 skin, 128 eyeball, other values the eye parts (see the scene shader). */
  MAT: Uint8Array;
  IRIS: Uint8Array;
  LIP: Uint8Array;
  EAR: Uint8Array;
  MACROS: Record<string, Target | null>;
  EXPR: Record<string, Target | null>;
  SHAPES: { id: string; neg: Target | null; pos: Target | null }[];
  MEANS: Record<Heritage, number[]>;
  REF: number[];
}

const bytes = (s: string): ArrayBufferLike =>
  Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer;

const unpack = (t: PackedTarget | null | undefined): Target | null =>
  t ? { s: t.s, i: new Uint16Array(bytes(t.i)), d: new Int16Array(bytes(t.d)) } : null;

/** The mean offset of a target over the whole mesh. */
function meanOf(t: Target | null | undefined, n: number): number[] {
  const m = [0, 0, 0];
  if (!t) return m;
  for (let j = 0; j < t.d.length; j++) m[j % 3]! += t.d[j]! * t.s;
  return m.map((v) => v / n);
}

const prepared = new WeakMap<DitherMesh, Prepared>();

/** The mesh unpacked, once per file. */
export function prepareMesh(mesh: DitherMesh): Prepared {
  const had = prepared.get(mesh);
  if (had) return had;
  const N = mesh.n;
  const P0 = new Float32Array(N * 3);
  const q = new Int16Array(bytes(mesh.pos));
  for (let i = 0; i < N * 3; i++) P0[i] = (q[i]! / 32767) * mesh.scale;
  const MACROS: Record<string, Target | null> = {};
  for (const k in mesh.macros) MACROS[k] = unpack(mesh.macros[k]);
  const EXPR: Record<string, Target | null> = {};
  for (const k in mesh.expr) EXPR[k] = unpack(mesh.expr[k]);
  const SHAPES = mesh.sliders.map((s) => ({
    id: "s:" + s.key,
    neg: unpack(s.neg),
    pos: unpack(s.pos),
  }));
  // Each heritage target carries a rigid shift of the whole head; it is taken out so every mix
  // sits where the reference character does.
  const MEANS: Record<Heritage, number[]> = {
    african: meanOf(MACROS.african, N),
    caucasian: meanOf(MACROS.caucasian, N),
    asian: meanOf(MACROS.asian, N),
  };
  const REFW = { african: 0.53 / 0.63, caucasian: 0.04 / 0.63, asian: 0.06 / 0.63 };
  const REF = [0, 1, 2].map(
    (j) =>
      MEANS.african[j]! * REFW.african +
      MEANS.caucasian[j]! * REFW.caucasian +
      MEANS.asian[j]! * REFW.asian,
  );
  const out: Prepared = {
    N,
    P0,
    F: new Uint16Array(bytes(mesh.idx)),
    MAT: new Uint8Array(bytes(mesh.mat)),
    IRIS: new Uint8Array(bytes(mesh.iris)),
    LIP: new Uint8Array(bytes(mesh.lip)),
    EAR: new Uint8Array(bytes(mesh.ear)),
    MACROS,
    EXPR,
    SHAPES,
    MEANS,
    REF,
  };
  prepared.set(mesh, out);
  return out;
}

/** Whether a parsed JSON value has the shape of a mesh file (checked when it is fetched). */
export function isDitherMesh(value: unknown): value is DitherMesh {
  if (typeof value !== "object" || value === null) return false;
  const m = value as Partial<Record<keyof DitherMesh, unknown>>;
  return (
    typeof m.n === "number" &&
    typeof m.scale === "number" &&
    typeof m.pos === "string" &&
    typeof m.idx === "string" &&
    typeof m.mat === "string" &&
    typeof m.macros === "object" &&
    typeof m.expr === "object" &&
    Array.isArray(m.sliders)
  );
}
