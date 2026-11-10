/*
 * Seed → face traits for AgentAvatar. Trait model ported from the pixeloids "minimal" variant
 * (djb2 hash bits pick the face, a seeded PRNG picks the palette), so a seed always yields the
 * same face. Pure: no DOM, no colors (those are theme tokens).
 */

export type AgentAvatarEyes = "dots" | "wide" | "blink" | "tall" | "wink";
export type AgentAvatarMouth = "smile" | "flat" | "open" | "smirk" | "grin";
export type AgentAvatarCheeks = "none" | "dots" | "bars";
export type AgentAvatarBrows = "none" | "flat" | "angry";
export type AgentAvatarBackground =
  "solid" | "wave-side" | "wave-low" | "diagonal" | "corner" | "ring";

export interface AgentAvatarTraits {
  /** The seed actually used (empty input falls back to a fixed seed). */
  seed: string;
  /** 1-based index into the `--polvo-avatar-<n>-*` palette tokens. */
  palette: number;
  eyes: AgentAvatarEyes;
  mouth: AgentAvatarMouth;
  /** Which eye closes when `eyes` is `wink`. */
  winkSide: "left" | "right";
  cheeks: AgentAvatarCheeks;
  brows: AgentAvatarBrows;
  /** Horizontal face offset in steps (-1 | 0 | 1). */
  faceShift: number;
  /** Vertical eye / mouth offsets in steps (0 | 1). */
  eyeShift: number;
  mouthShift: number;
  background: AgentAvatarBackground;
  /** Seeded values in [-1, 1] that bend the background shapes so each one looks hand-drawn. */
  wobble: readonly number[];
}

export const AGENT_AVATAR_PALETTE_COUNT = 8;
const FALLBACK_SEED = "polvo";
const WOBBLE_COUNT = 8;

const EYES: readonly AgentAvatarEyes[] = ["dots", "wide", "blink", "tall", "wink"];
const MOUTHS: readonly AgentAvatarMouth[] = ["smile", "flat", "open", "smirk", "grin"];
const CHEEKS: readonly AgentAvatarCheeks[] = ["none", "dots", "bars"];
const BROWS: readonly AgentAvatarBrows[] = ["none", "flat", "angry"];
const BACKGROUNDS: readonly AgentAvatarBackground[] = [
  "solid",
  "wave-side",
  "wave-low",
  "diagonal",
  "corner",
  "ring",
];

/**
 * djb2, unsigned 32-bit, then the murmur3 finalizer. Plain djb2 barely moves its high bits
 * between similar seeds ("Agent 1" / "Agent 2"), and traits are read from those bits.
 */
function djb2(input: string): number {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) {
    hash = ((hash << 5) + hash + input.charCodeAt(i)) >>> 0;
  }
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return (hash ^ (hash >>> 16)) >>> 0;
}

/** xmur3 string hash → 32-bit seed. */
function xmur3(input: string): number {
  let h = 1779033703 ^ input.length;
  for (let i = 0; i < input.length; i += 1) {
    h = Math.imul(h ^ input.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

/** mulberry32 PRNG: deterministic floats in [0, 1). */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index % items.length];
  if (item === undefined) throw new Error("agentAvatarTraits: empty trait list");
  return item;
}

export function agentAvatarTraits(seed: string): AgentAvatarTraits {
  const normalized = seed.trim() === "" ? FALLBACK_SEED : seed;
  const hash = djb2(normalized);
  const rng = mulberry32(xmur3(`${normalized}|polvo-avatar`));
  const palette = Math.floor(rng() * AGENT_AVATAR_PALETTE_COUNT) + 1;
  const wobble = Array.from({ length: WOBBLE_COUNT }, () => rng() * 2 - 1);

  return {
    seed: normalized,
    palette,
    eyes: at(EYES, hash >>> 12),
    mouth: at(MOUTHS, hash >>> 16),
    winkSide: ((hash >>> 20) & 1) === 1 ? "right" : "left",
    cheeks: at(CHEEKS, hash >>> 21),
    brows: at(BROWS, hash >>> 23),
    faceShift: at([-1, 0, 1], hash >>> 25),
    eyeShift: at([0, 1], hash >>> 27),
    mouthShift: at([0, 1], hash >>> 28),
    background: at(BACKGROUNDS, hash >>> 4),
    wobble,
  };
}
