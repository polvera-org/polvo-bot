/*
 * Seed to look for the `dither` style, and a stored look read back. A look is the agent's crayon
 * and a set of control values; `defaultLook(seed)` draws one part of every category from the
 * spike's parts catalog (frame, heritage, age, skin, face shape, brows, eyes, nose, lips, cheeks,
 * chin, ears, hair cut, texture and tone, beard, glasses, shoulders, collar) with a generator
 * seeded by the agent's seed, so the same agent always gets the same face. The crayon is the one
 * the `polvo` style gives the same seed, so an agent keeps its colour across styles.
 */
import type { Look, LookValue } from "../contract.js";
import { POLVO_TEAM_COLORS } from "../engine.js";
import { polvoSpecForSeed } from "../looks.js";
import type { Control, Values } from "./controls.js";
import { mulberry } from "./geometry.js";

export const DITHER_STYLE_ID = "dither";
/** The shape of `Look.data` this file writes. */
export const DITHER_LOOK_VERSION = 1;

/** `Look.data` of the `dither` style. */
export interface DitherLookData {
  [key: string]: LookValue;
  seed: string;
  /** One of the character crayons (`sky`, `coral`, ...): the paper the figure is printed on. */
  color: string;
  /** Control id to value; anything left out comes from the seed. */
  values: { [id: string]: number };
}

/** The crayons a look may name: Polvo's sky and the team's eight. Never a raw CSS colour. */
export const DITHER_CRAYONS: ReadonlySet<string> = new Set(["sky", ...POLVO_TEAM_COLORS]);

type Part = Record<string, number>;
interface Choice {
  parts: Part[];
  /** Chance of the first part (none, for a beard or glasses); the rest share what is left. */
  first?: number;
}

/** A part's values, with ids written short: `{ "head-round": 0.9 }` in `s:head/`. */
const within =
  (prefix: string) =>
  (values: Record<string, number> = {}): Part =>
    Object.fromEntries(
      Object.entries(values).map(([k, v]) => [
        k.startsWith("p:") || k.startsWith("s:") ? k : prefix + k,
        v,
      ]),
    );
const head = within("s:head/head-"),
  eye = within("s:eyes/eye-"),
  nose = within("s:nose/nose-"),
  mouth = within("s:mouth/mouth-"),
  cheek = within("s:cheek/cheek-"),
  chin = within("s:chin/chin-"),
  ear = within("s:ears/ear-"),
  param = within("p:");

const TEXTURE = {
  coily: { curls: 5200, curlSize: 0.045, curlLift: 0.055, strand: 0 },
  tight: { curls: 5200, curlSize: 0.059, curlLift: 0.082, strand: 0 },
  curly: { curls: 5200, curlSize: 0.1, curlLift: 0.22, strand: 0 },
  big: { curls: 9000, curlSize: 0.13, curlLift: 0.34, strand: 0 },
  wavy: { curls: 5200, curlSize: 0.075, curlLift: 0.14, strand: 1 },
  sleek: { curls: 3200, curlSize: 0.05, curlLift: 0.07, strand: 1 },
  straight: { curls: 0, curlSize: 0.045, curlLift: 0.055, strand: 1 },
};

/** The spike's parts catalog, the categories a face is made of. Each choice is one category. */
const CHOICES: Choice[] = [
  // frame
  {
    parts: [
      param({ slim: 1.4, "s:head/head-fat": -0.6 }),
      param(),
      param({ slim: 0.6, "s:head/head-fat": 0 }),
      param({ slim: 0.2, "s:head/head-fat": 0.5 }),
      param({ slim: 0, "s:head/head-fat": 0.9 }),
    ],
  },
  // heritage
  {
    parts: [
      param({ african: 1, caucasian: 0 }),
      param({ african: 0, caucasian: 1 }),
      param({ african: 0, caucasian: 0, asian: 1 }),
      param(),
      param({ african: 0.5, caucasian: 0, asian: 0.5 }),
      param({ african: 0, caucasian: 0.5, asian: 0.5 }),
      param({ african: 0.34, caucasian: 0.33, asian: 0.33 }),
    ],
  },
  // age
  { parts: [head({ age: -1 }), head(), head({ age: 0.4 }), head({ age: 1.1 })] },
  // skin
  {
    parts: [
      param({ gain: 0.45 }),
      param(),
      param({ gain: 0.75 }),
      param({ gain: 0.92 }),
      param({ gain: 1.1 }),
    ],
  },
  // face shape
  {
    parts: [
      head(),
      head({ round: 0.9, oval: 0, invertedtriangular: 0, "p:headWidth": 0.97 }),
      head({ square: 0.9, oval: 0, invertedtriangular: 0, "p:headWidth": 0.98 }),
      head({ rectangular: 0.8, oval: 0.2, invertedtriangular: 0, "p:headWidth": 0.9 }),
      head({ invertedtriangular: 1, oval: 0.2 }),
      head({ diamond: 1, oval: 0.1, invertedtriangular: 0 }),
      head({ triangular: 0.9, oval: 0, invertedtriangular: 0 }),
    ],
  },
  // brows
  {
    parts: [
      param(),
      param({ browThick: 0.55, browDark: 0.8 }),
      param({ browThick: 1.7, browLength: 1.1 }),
      param({ browArch: 0.19, browHeight: 0.33 }),
      param({ browArch: 0, browThick: 1.1 }),
      param({ browTilt: 0.13, browArch: 0.05 }),
      param({ browTilt: -0.1, browHeight: 0.26 }),
      param({ browLength: 0.65, browThick: 1.15 }),
    ],
  },
  // eye shape
  {
    parts: [
      eye(),
      eye({ height1: -0.5, height2: -0.55, height3: -0.15, "corner2:up": 0.6 }),
      eye({ height1: 0.1, height2: 0.25, height3: 0.1 }),
      eye({ height1: 0.5, height2: 0.9, height3: 0.5 }),
      eye({ "corner2:up": 1.2, "corner1:up": -0.4, height2: -0.7 }),
      eye({ "corner2:up": -1, "corner1:up": 0.3 }),
      eye({ "eyefold-angle:up": -1.16, "eyefold:up": -0.8, height1: -0.64, height2: -0.72 }),
      eye({ "epicanthus:out": -1.2, "eyefold:convex": 1.2, "eyefold:up": -1.2, height2: -1 }),
      eye({ "push1:out": 1.3, "push2:out": 1.3, "eyefold:convex": -0.8 }),
      eye({ height1: -0.9, height2: -1.4, height3: -0.9 }),
    ],
  },
  // eye size and spacing
  {
    parts: [
      eye(),
      eye({ scale: -0.6 }),
      eye({ scale: 1 }),
      eye({ "trans:out": -1.3 }),
      eye({ "trans:out": 0.4 }),
      eye({ "trans:up": 0.8 }),
      eye({ "trans:up": -0.8 }),
    ],
  },
  // iris
  {
    parts: [
      param(),
      param({ iris: 0.25 }),
      param({ iris: 0.8 }),
      param({ eyeWhite: 0.7 }),
      param({ eyeWhite: 0.12, iris: 0.7 }),
    ],
  },
  // nose
  {
    parts: [
      nose(),
      nose({ "scale-vert": -0.7, "point:up": 0.9, "scale-depth": -0.4, "scale-horiz": -0.6 }),
      nose({ greek: 1, "point:up": 0, "scale-vert": 0.2 }),
      nose({ hump: 1.1, "curve:convex": 0.7, "point:up": -0.5, "scale-vert": 0.3, volume: -0.2 }),
      nose({ "curve:convex": -1, "point:up": 1.2, "scale-vert": -0.3 }),
      nose({
        "scale-horiz": 0.5,
        width2: 0.3,
        width3: 0.7,
        flaring: 0.6,
        "nostrils-width": 0.6,
        volume: 0.2,
      }),
      nose({ "scale-horiz": -1.2, width1: -0.7, width2: -1, width3: -1, volume: -0.6 }),
      nose({ "scale-vert": 1, "point:up": -0.2 }),
      nose({
        volume: 0.7,
        "scale-depth": 0.7,
        "scale-vert": 0.3,
        hump: 0.3,
        "scale-horiz": 0,
        width2: 0,
        width3: 0,
      }),
      nose({
        "scale-depth": -1,
        greek: -0.6,
        "scale-horiz": 0.2,
        width3: 0.3,
        width2: 0,
        volume: -0.2,
      }),
    ],
  },
  // lips
  {
    parts: [
      mouth(),
      mouth({
        "upperlip-volume": -0.6,
        "lowerlip-volume": -0.5,
        "upperlip-height": -0.5,
        "lowerlip-height": -0.5,
      }),
      mouth({ "upperlip-volume": 1.1, "lowerlip-volume": 1.2, "scale-vert": 0.3 }),
      mouth({
        cupidsbow: 1.2,
        "cupidsbow-width": 0.3,
        "upperlip-volume": 0.8,
        "upperlip-middle:up": -0.4,
      }),
      mouth({ "scale-horiz": 0.9 }),
      mouth({ "scale-horiz": -0.9, "upperlip-volume": 0.75, "lowerlip-volume": 0.75 }),
      mouth({ "lowerlip-volume": 1.3, "upperlip-volume": 0.2, "lowerlip-height": 0.4 }),
      mouth({ "angles:up": 1 }),
      mouth({ "angles:up": -1 }),
    ],
  },
  // lip tone
  {
    parts: [
      param({ lipDark: 0.12 }),
      param(),
      param({ lipDark: 0.7 }),
      param({ lipDark: 1, lipSoft: 0.25 }),
    ],
  },
  // cheeks
  {
    parts: [
      cheek(),
      cheek({ bones: 1.1, "trans:up": 0.7 }),
      cheek({ volume: 1, inner: 0.6 }),
      cheek({ volume: -1.2, bones: 0.7 }),
      cheek({ bones: 1.3, volume: -0.8, "trans:up": 0.3 }),
      cheek({ bones: -1 }),
    ],
  },
  // chin and jaw
  {
    parts: [
      chin(),
      chin({ triangle: 1.1, width: -1.1 }),
      chin({ width: 0.9, bones: 0.9 }),
      chin({ prominent: 0.8, bones: 0.6, width: 0, prognathism: 0.2 }),
      chin({ prominent: -1, prognathism: -0.6 }),
      chin({ cleft: 1.2, width: -0.2 }),
      chin({ width: 0.1, height: -0.3, bones: -0.7 }),
      chin({ height: 1 }),
      chin({ height: -1 }),
    ],
  },
  // ears
  {
    parts: [
      ear(),
      ear({ scale: -0.8 }),
      ear({ scale: 0.9 }),
      ear({ wing: 1.2, flap: 0.5 }),
      ear({ wing: -1.1 }),
    ],
  },
  // hair cut, each with the texture it suggests
  {
    parts: [
      param({ hairFront: 95 }),
      param({
        hairFront: 24,
        hairTemple: 12,
        sideburn: 0.35,
        hairTop: 0.02,
        fade: 14,
        curls: 2600,
        curlSize: 0.03,
        curlLift: 0.02,
        strand: 0,
      }),
      param(TEXTURE.coily),
      param({
        hairFront: 29,
        hairTemple: 11,
        sideburn: 0.48,
        earGap: 0,
        nape: -48.5,
        hairTop: 0.05,
        fade: 41.5,
        ...TEXTURE.tight,
      }),
      param({
        hairFront: 24,
        hairTemple: 12,
        sideburn: 0.6,
        earGap: 2,
        nape: -38,
        hairTop: 0.3,
        fade: 22,
        ...TEXTURE.sleek,
      }),
      param({
        hairFront: 24,
        hairTemple: 9,
        sideburn: 0.3,
        earGap: 0,
        nape: -48,
        hairTop: 0.55,
        fade: 9,
        curls: 7500,
        curlSize: 0.09,
        curlLift: 0.2,
        strand: 0,
      }),
      param({
        hairFront: 26,
        hairTemple: 8,
        sideburn: 0.2,
        earGap: 0,
        nape: -52,
        hairTop: 1.05,
        fade: 7,
        ...TEXTURE.big,
      }),
      param({
        hairFront: 15,
        hairTemple: 3,
        sideburn: 0.15,
        earGap: 0,
        nape: -14,
        hairTop: 0.35,
        fade: 6,
        long: 0.04,
        bowl: 0.5,
        ...TEXTURE.wavy,
      }),
      param({
        hairFront: 9,
        hairTemple: 2,
        sideburn: 0.9,
        earGap: 0,
        nape: -60,
        hairTop: 0.2,
        fade: 8,
        long: 0.42,
        longVolume: 1.02,
        ...TEXTURE.straight,
      }),
      param({
        hairFront: 21,
        hairTemple: 9,
        sideburn: 0.8,
        earGap: 0,
        nape: -60,
        hairTop: 0.15,
        fade: 7,
        long: 0.66,
        longVolume: 1.05,
        ...TEXTURE.wavy,
      }),
      param({
        hairFront: 21,
        hairTemple: 10,
        sideburn: 0.8,
        earGap: 0,
        nape: -60,
        hairTop: 0.12,
        fade: 7,
        long: 0.92,
        longVolume: 0.95,
        ...TEXTURE.straight,
      }),
      param({
        hairFront: 25,
        hairTemple: 9,
        sideburn: 0.7,
        earGap: 0,
        nape: -60,
        hairTop: 0.25,
        fade: 7,
        long: 0.95,
        longVolume: 1.2,
        ...TEXTURE.curly,
      }),
      param({
        hairFront: 24,
        hairTemple: 10,
        sideburn: 0.5,
        earGap: 0,
        nape: -50,
        hairTop: 0.2,
        fade: 10,
        bun: 1,
        ...TEXTURE.sleek,
      }),
      param({
        hairFront: 26,
        hairTemple: 9,
        sideburn: 0.3,
        earGap: 0,
        nape: -50,
        hairTop: 0.25,
        fade: 9,
        bun: 1.5,
        ...TEXTURE.curly,
      }),
    ],
  },
  // hair tone
  {
    parts: [
      param({ speckle: 0.15 }),
      param(),
      param({ speckle: 0.6 }),
      param({ hairLight: 0.3, speckle: 0.5 }),
      param({ hairLight: 0.6, speckle: 0.55 }),
      param({ hairLight: 0.85, speckle: 0.6 }),
    ],
  },
  // beard: none for most
  {
    first: 0.6,
    parts: [
      param(),
      param({ beard: 0.3 }),
      param({ beard: 0.5 }),
      param({ beard: 0.62, beardFade: 1 }),
      param({ beard: 0.8, beardFade: 0.5 }),
      param({ beard: 1 }),
    ],
  },
  // glasses: none for most
  { first: 0.65, parts: [param(), param({ glasses: 1 }), param({ glasses: 2 })] },
  // shoulders
  {
    parts: [
      param(),
      param({ shoulderWidth: 0.84, shoulderDrop: 0.25 }),
      param({ shoulderWidth: 1.32, shoulderDrop: -0.1 }),
      param({ shoulderDrop: 0.65 }),
      param({ shoulderWidth: 1.12, shoulderDrop: -0.4 }),
    ],
  },
  // collar
  {
    parts: [
      param(),
      param({ collarHeight: 0.55, collarWidth: 0.92 }),
      param({ collarHeight: 0.85, collarWidth: 0.9 }),
      param({ collarHeight: -0.3, collarWidth: 1.2 }),
      param({ collarWidth: 1.35 }),
    ],
  },
];

/** What every look shares: the fine dots and light grain the spike's finished characters use. */
const HOUSE: Values = { "p:cell": 1.2, "p:grain": 0.01 };

/** A string to a 32-bit number (FNV-1a), to seed the generator. */
export function hashSeed(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** One part of every category, picked by the seed. */
export function ditherValuesForSeed(seed: string): Values {
  const rnd = mulberry(hashSeed(`dither:${seed}`));
  const out: Values = { ...HOUSE };
  for (const { parts, first } of CHOICES) {
    const r = rnd();
    const at =
      first === undefined
        ? Math.floor(r * parts.length)
        : r < first
          ? 0
          : 1 + Math.floor(((r - first) / (1 - first)) * (parts.length - 1));
    Object.assign(out, parts[Math.min(at, parts.length - 1)]);
  }
  return out;
}

/** The crayon the `polvo` style gives this seed, so an agent keeps its colour across styles. */
export function ditherColorForSeed(seed: string): string {
  return polvoSpecForSeed(seed).color;
}

/** The default look of a seed. */
export function ditherDefaultLook(seed: string): Look {
  const data: DitherLookData = {
    seed,
    color: ditherColorForSeed(seed),
    values: ditherValuesForSeed(seed),
  };
  return { style: DITHER_STYLE_ID, version: DITHER_LOOK_VERSION, data };
}

/**
 * What a stored look draws: its crayon and values. A look is data from the database, so each
 * part is checked: the seed gives everything left out or wrong, the colour must be a crayon (never
 * a raw CSS colour), and a value must name a control and is kept inside its range.
 */
export function ditherLookValues(
  look: Look,
  controls: readonly Control[],
): { seed: string; color: string; values: Values } {
  const data: Record<string, LookValue> =
    look && typeof look.data === "object" && look.data !== null ? look.data : {};
  const seed = typeof data.seed === "string" ? data.seed : "";
  const color =
    typeof data.color === "string" && DITHER_CRAYONS.has(data.color)
      ? data.color
      : ditherColorForSeed(seed);
  const values = ditherValuesForSeed(seed);
  const stored = data.values;
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    const byId = new Map(controls.map((c) => [c.id, c]));
    for (const [id, raw] of Object.entries(stored)) {
      const c = byId.get(id);
      if (!c || typeof raw !== "number" || !Number.isFinite(raw)) continue;
      values[id] = Math.min(c.max, Math.max(c.min, raw));
    }
  }
  return { seed, color, values };
}
