/*
 * Every number a `dither` character is made of: the fixed settings (`p:` ids: build, hair, brows,
 * lighting, motion) and one face shape per slider in the mesh file (`s:` ids). Ported from the
 * spike's controls, without its editor's labels and groups.
 */
import type { DitherMesh } from "./mesh.js";

/** The most curls a head can carry. */
export const MAX_TUFTS = 9000;

export interface Control {
  id: string;
  /** The id without its prefix: `slim` for `p:slim`. */
  key: string;
  min: number;
  max: number;
  def: number;
  /** A face shape from the mesh file (`s:`), rather than a setting (`p:`). */
  shape: boolean;
}

/** Control id to value. Anything left out uses the control's default. */
export type Values = Record<string, number>;

const P = (key: string, min: number, max: number, def: number): Control => ({
  id: "p:" + key,
  key,
  min,
  max,
  def,
  shape: false,
});

const PARAMS: Control[] = [
  // build
  P("slim", 0, 1.5, 1),
  P("african", 0, 1, 0.55),
  P("caucasian", 0, 1, 0.45),
  P("asian", 0, 1, 0),
  P("headWidth", 0.8, 1.1, 0.922),
  // hair: the hairline, the cut and the texture
  P("hairFront", 0, 95, 21),
  P("hairTemple", -10, 95, 10),
  P("sideburn", 0, 1, 0.45),
  P("earGap", 0, 14, 3),
  P("nape", -80, 95, -42),
  P("hairTop", 0, 1.3, 0.19),
  P("fade", 6, 70, 32),
  P("long", 0, 1, 0),
  P("bowl", 0, 1, 0),
  P("longVolume", 0.7, 1.4, 1),
  P("bun", 0, 1.6, 0),
  P("curls", 0, MAX_TUFTS, 5200),
  P("curlSize", 0.015, 0.2, 0.045),
  P("curlLift", 0, 0.4, 0.055),
  P("strand", 0, 1, 0),
  P("hairLight", 0, 1, 0),
  P("speckle", 0, 1, 0.34),
  P("stubble", 0, 1, 0.7),
  P("beard", 0, 1, 0),
  P("beardFade", 0, 1, 0),
  P("glasses", 0, 2, 0),
  // brows, drawn by the shader
  P("browThick", 0, 2.5, 1),
  P("browLength", 0.4, 1.6, 1),
  P("browHeight", 0.15, 0.6, 0.31),
  P("browArch", -0.05, 0.25, 0.07),
  P("browTilt", -0.2, 0.2, 0),
  P("browDark", 0, 1, 0.92),
  // eyes and lips
  P("lipDark", 0, 1, 0.4),
  P("lipSoft", 0, 1, 1),
  P("iris", 0, 1, 0.5),
  P("eyeWhite", 0, 1, 0.35),
  P("lashes", 0, 1, 1),
  // the garment
  P("collarHeight", -0.8, 0.9, 0),
  P("collarWidth", 0.8, 1.5, 1),
  P("shoulderWidth", 0.5, 1.5, 1),
  P("shoulderDrop", -0.6, 1, 0),
  // light and dither
  P("lightAz", -90, 90, 20),
  P("lightEl", -40, 85, 21),
  P("gain", 0.1, 1.4, 0.6),
  P("contrast", 0.5, 3, 1.3),
  P("rim", 0, 0.6, 0.16),
  P("cell", 1, 5, 1.5),
  P("grain", 0, 0.6, 0.1),
  // motion
  P("sway", 0, 0.3, 0.07),
  P("breath", 0, 3, 1),
  P("blink", 0, 3, 1),
  P("gaze", 0, 2.5, 1),
  P("expr", 0, 2.5, 1),
  P("mouth", 0, 2, 1),
  P("smile", 0, 1, 0),
  P("fray", 0, 2.5, 1),
  P("speech", 0, 2.5, 1),
  P("tears", 0, 4, 1),
];

const built = new WeakMap<DitherMesh, Control[]>();

/** Every control for a mesh: the fixed settings plus one per face shape in the file. */
export function buildControls(mesh: DitherMesh): Control[] {
  const had = built.get(mesh);
  if (had) return had;
  const out = [
    ...PARAMS,
    ...mesh.sliders.map((s): Control => ({
      id: "s:" + s.key,
      key: s.key,
      min: s.neg ? -1.5 : 0,
      max: 1.5,
      def: s.def,
      shape: true,
    })),
  ];
  built.set(mesh, out);
  return out;
}

/** Each control at the value given, inside its range, or at its default. */
export function resolveValues(controls: readonly Control[], given: Values | undefined): Values {
  const out: Values = {};
  for (const c of controls) {
    const x = given?.[c.id];
    out[c.id] =
      typeof x === "number" && Number.isFinite(x) ? Math.min(c.max, Math.max(c.min, x)) : c.def;
  }
  return out;
}
