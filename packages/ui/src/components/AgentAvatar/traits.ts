/*
 * Seed → octopus traits for AgentAvatar. Same model as the face it replaced: hash the seed, read
 * every trait from a seeded PRNG, so a seed always yields the same octopus. Pure: no DOM, no
 * colors (those are theme tokens), no geometry (that lives in geometry.ts).
 *
 * Agents are plain octopuses, small relatives of polvera. There is deliberately no trait for a
 * hat or glasses: those belong to polvera alone.
 */

/** Mantle (head-body) silhouette. */
export type AgentAvatarBody = "round" | "tall" | "wide" | "pear";
/** Eye style. All are solid shapes in the face tone; `happy` is a closed arc. */
export type AgentAvatarEyes = "round" | "dot" | "tall" | "happy" | "sleepy";
export type AgentAvatarMouth = "smile" | "flat" | "o" | "cat" | "grin";
/** Front-arm posture. `wave` lifts one outer front arm; back arms always rest on the floor. */
export type AgentAvatarArms = "splay" | "tuck" | "sprawl" | "wave";
/** One flat solid marking on the mantle, or none. Never dots or speckles. */
export type AgentAvatarMarking = "none" | "band" | "blaze" | "spot";

export interface AgentAvatarTraits {
  /** The seed actually used (empty input falls back to a fixed seed). */
  seed: string;
  /** 1-based index into the `--polvo-avatar-<n>-*` palette tokens. */
  palette: number;
  body: AgentAvatarBody;
  eyes: AgentAvatarEyes;
  /** Eye spacing: 0 narrow, 1 medium, 2 wide. */
  eyeGap: 0 | 1 | 2;
  mouth: AgentAvatarMouth;
  arms: AgentAvatarArms;
  /** Arm-tip curl strength: 0 loose, 1 medium, 2 tight. */
  curl: 0 | 1 | 2;
  marking: AgentAvatarMarking;
  /** Side of the `spot` marking and of the raised arm in `wave`. */
  side: "left" | "right";
  /** Animation offset in [0, 1), so avatars in a list don't blink or sway in unison. */
  phase: number;
  /** Seeded values in [-1, 1] that nudge the mantle and arm lengths so each one looks drawn. */
  wobble: readonly number[];
}

export const AGENT_AVATAR_PALETTE_COUNT = 8;
const FALLBACK_SEED = "polvo";
export const AGENT_AVATAR_WOBBLE_COUNT = 16;

export const AGENT_AVATAR_BODIES: readonly AgentAvatarBody[] = ["round", "tall", "wide", "pear"];
export const AGENT_AVATAR_EYES: readonly AgentAvatarEyes[] = [
  "round",
  "dot",
  "tall",
  "happy",
  "sleepy",
];
export const AGENT_AVATAR_MOUTHS: readonly AgentAvatarMouth[] = [
  "smile",
  "flat",
  "o",
  "cat",
  "grin",
];
export const AGENT_AVATAR_ARMS: readonly AgentAvatarArms[] = ["splay", "tuck", "sprawl", "wave"];
export const AGENT_AVATAR_MARKINGS: readonly AgentAvatarMarking[] = [
  "none",
  "band",
  "blaze",
  "spot",
];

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

function pick<T>(items: readonly T[], r: number): T {
  const item = items[Math.floor(r * items.length) % items.length];
  if (item === undefined) throw new Error("agentAvatarTraits: empty trait list");
  return item;
}

export function agentAvatarTraits(seed: string): AgentAvatarTraits {
  const normalized = seed.trim() === "" ? FALLBACK_SEED : seed;
  const rng = mulberry32(xmur3(`${normalized}|polvo-octopus`));
  // Order matters: appending a trait at the end keeps every existing seed's octopus unchanged.
  return {
    seed: normalized,
    palette: Math.floor(rng() * AGENT_AVATAR_PALETTE_COUNT) + 1,
    body: pick(AGENT_AVATAR_BODIES, rng()),
    eyes: pick(AGENT_AVATAR_EYES, rng()),
    eyeGap: pick([0, 1, 2] as const, rng()),
    mouth: pick(AGENT_AVATAR_MOUTHS, rng()),
    arms: pick(AGENT_AVATAR_ARMS, rng()),
    curl: pick([0, 1, 2] as const, rng()),
    marking: pick(AGENT_AVATAR_MARKINGS, rng()),
    side: rng() < 0.5 ? "left" : "right",
    phase: rng(),
    wobble: Array.from({ length: AGENT_AVATAR_WOBBLE_COUNT }, () => rng() * 2 - 1),
  };
}
