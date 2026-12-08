/*
 * Seed -> look for the `silhouette` style, and a stored look read back. Pure: no DOM and no raw
 * colours (a colour is a name; `--polvo-char-sil-<name>` in `@polvo/ui`'s tokens is its value).
 */
import type { Look, LookValue } from "../contract.js";
import { SILHOUETTE_SHAPES, isSilhouetteShape, type SilhouetteShapeId } from "./shapes.js";

export const SILHOUETTE_STYLE_ID = "silhouette";
/** The shape of `Look.data` this style writes. */
export const SILHOUETTE_LOOK_VERSION = 1;

/**
 * The body colours, muted: each holds an ink face at 6:1 or better and stands off both the light
 * paper and the dark page (`@polvo/ui`'s `test/polvoTheme.test.ts` checks both).
 */
export const SILHOUETTE_COLORS = [
  "sage",
  "lagoon",
  "slate",
  "lilac",
  "mauve",
  "rose",
  "clay",
  "apricot",
  "ochre",
  "moss",
  "oat",
  "stone",
] as const;

export type SilhouetteColor = (typeof SILHOUETTE_COLORS)[number];

export function isSilhouetteColor(id: unknown): id is SilhouetteColor {
  return typeof id === "string" && (SILHOUETTE_COLORS as readonly string[]).includes(id);
}

/** The CSS value of a body colour: a token, never a raw colour. */
export function silhouetteColor(id: SilhouetteColor): string {
  return `var(--polvo-char-sil-${id})`;
}

/** What draws one agent. */
export interface SilhouetteSpec {
  seed: string;
  shape: SilhouetteShapeId;
  color: SilhouetteColor;
  /** Resting tilt, degrees. */
  tilt: number;
  /** Which hand-drawn wobble, 0..1. */
  wobble: number;
  /** Eye size, 1 = the usual. */
  eyes: number;
}

export interface SilhouetteLookData extends Pick<SilhouetteSpec, "seed" | "shape" | "color" | "tilt" | "wobble" | "eyes"> {
  [key: string]: LookValue;
}

/**
 * Fixed looks for the bundled team, by the avatar seed each agent is saved with
 * (`packages/bundles/content/agents`). Each is a different silhouette and colour.
 */
export const SILHOUETTE_PRESETS: Readonly<
  Record<string, Pick<SilhouetteSpec, "shape" | "color">>
> = {
  "otto-lead": { shape: "octopus", color: "lagoon" },
  "scout-researcher": { shape: "bunny", color: "sage" },
  "wren-reviewer": { shape: "cat", color: "slate" },
  "pixel-page-maker": { shape: "star", color: "ochre" },
  "quill-writer": { shape: "bubble", color: "mauve" },
  "juno-planner": { shape: "acorn", color: "clay" },
  "bram-builder": { shape: "mug", color: "moss" },
  "noor-clarifier": { shape: "ghost", color: "lilac" },
  "sweep-operator": { shape: "cloud", color: "oat" },
};

/** An empty seed is the main agent, as in the `polvo` style. */
const FALLBACK_SEED = "otto-lead";

/* the ranges the seeded generator draws from; a stored look is held to them */
const RANGES = { tilt: [-4, 4], wobble: [0, 1], eyes: [0.92, 1.08] } as const;
type Ranged = keyof typeof RANGES;

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** A seeded random number generator (mulberry32): the same text, the same numbers. */
export function silhouetteRandom(text: string): () => number {
  let a = hash(text) || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* rounded, and never -0: a look must read back from JSON unchanged */
const round = (n: number, places: number): number =>
  Math.round(n * 10 ** places) / 10 ** places || 0;
const pick = <T>(list: readonly T[], r: number): T => list[Math.floor(r * list.length)] ?? list[0]!;

/** The drawing for a saved avatar seed: the same seed is the same agent, everywhere. */
export function silhouetteSpecForSeed(seed: string): SilhouetteSpec {
  const key = seed.trim() === "" ? FALLBACK_SEED : seed;
  const r = silhouetteRandom(`silhouette:${key}`);
  const spec: SilhouetteSpec = {
    seed: key,
    shape: pick(SILHOUETTE_SHAPES, r()),
    color: pick(SILHOUETTE_COLORS, r()),
    tilt: round((r() * 2 - 1) * 4, 1),
    wobble: round(r(), 3),
    eyes: round(0.92 + r() * 0.16, 2),
  };
  const preset = Object.prototype.hasOwnProperty.call(SILHOUETTE_PRESETS, key)
    ? SILHOUETTE_PRESETS[key]
    : undefined;
  return preset ? { ...spec, ...preset } : spec;
}

export function silhouetteLookOf(spec: SilhouetteSpec): Look {
  const data: SilhouetteLookData = {
    seed: spec.seed,
    shape: spec.shape,
    color: spec.color,
    tilt: spec.tilt,
    wobble: spec.wobble,
    eyes: spec.eyes,
  };
  return { style: SILHOUETTE_STYLE_ID, version: SILHOUETTE_LOOK_VERSION, data };
}

/**
 * The spec a stored look draws. A look is data from the database, so each field is checked: the
 * seed gives everything a field leaves out or gets wrong, shape and colour must be this style's,
 * and the numbers stay in the generator's ranges.
 */
export function silhouetteSpecOfLook(look: Look): SilhouetteSpec {
  const data: Record<string, LookValue> =
    look && typeof look.data === "object" && look.data !== null ? look.data : {};
  const spec = silhouetteSpecForSeed(typeof data.seed === "string" ? data.seed : "");
  if (isSilhouetteShape(data.shape)) spec.shape = data.shape;
  if (isSilhouetteColor(data.color)) spec.color = data.color;
  for (const key of Object.keys(RANGES) as Ranged[]) {
    const value = data[key];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const [lo, hi] = RANGES[key];
    spec[key] = Math.min(hi, Math.max(lo, value));
  }
  return spec;
}
