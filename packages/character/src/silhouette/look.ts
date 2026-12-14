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
 * Normalise a seed, so "Mila", " mila " and "MILA" are one agent: accents dropped, lowercase,
 * every run of anything but letters and digits (any script) one dash, no dash at either end, at
 * most 64 characters. `@polvo/shared` normalises a saved `avatarSeed` the same way.
 */
export function normalizeSeed(seed: string): string {
  const slug = seed
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  /* capped by whole characters, so an astral one is never cut in half */
  return Array.from(slug).slice(0, 64).join("").replace(/-+$/, "");
}

/** The brand: the seed `polvo` (and an empty one) is the lagoon octopus of the app icon. */
export const POLVO_SEED = "polvo";

/**
 * The few seeds with a fixed look. `polvo` is the brand octopus, and so is the main agent the
 * bundles ship (Ori, saved as `otto-lead`): the main bot is Polvo's octopus, as on the landing
 * page and the app icon. The rest of the bundled team is pinned by its names and by the seeds
 * older builds saved for it (`packages/bundles/content/agents`), so each is the same drawing
 * whichever seed its row holds. Hashed seeds never draw the octopus or the brain.
 */
export const SILHOUETTE_PRESETS: Readonly<
  Record<string, Pick<SilhouetteSpec, "shape" | "color"> & { tilt?: number }>
> = {
  brain: { shape: "brain", color: "rose", tilt: 0 },
  polvo: { shape: "octopus", color: "lagoon", tilt: 0 },
  ori: { shape: "octopus", color: "lagoon", tilt: 0 },
  "otto-lead": { shape: "octopus", color: "lagoon", tilt: 0 },
  mila: { shape: "bunny", color: "sage" },
  "scout-researcher": { shape: "bunny", color: "sage" },
  vero: { shape: "cat", color: "slate" },
  "wren-reviewer": { shape: "cat", color: "slate" },
  pixel: { shape: "star", color: "ochre" },
  "pixel-page-maker": { shape: "star", color: "ochre" },
  pena: { shape: "bubble", color: "mauve" },
  "quill-writer": { shape: "bubble", color: "mauve" },
  iza: { shape: "acorn", color: "clay" },
  "juno-planner": { shape: "acorn", color: "clay" },
  ayan: { shape: "mug", color: "moss" },
  "bram-builder": { shape: "mug", color: "moss" },
  noor: { shape: "ghost", color: "lilac" },
  "noor-clarifier": { shape: "ghost", color: "lilac" },
  sweep: { shape: "cloud", color: "oat" },
  "sweep-operator": { shape: "cloud", color: "oat" },
};

/** Keep the original pool in order. Adding preset-only shapes here would redraw saved agents. */
const HASHED_SHAPES = SILHOUETTE_SHAPES.filter((s) => s !== "octopus" && s !== "brain");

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

/**
 * The drawing for a saved avatar seed: the same seed is the same agent, everywhere. The seed is
 * normalised first (`normalizeSeed`); an empty one is Polvo.
 */
export function silhouetteSpecForSeed(seed: string): SilhouetteSpec {
  const key = normalizeSeed(seed) || POLVO_SEED;
  const r = silhouetteRandom(`silhouette:${key}`);
  const spec: SilhouetteSpec = {
    seed: key,
    shape: pick(HASHED_SHAPES, r()),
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
