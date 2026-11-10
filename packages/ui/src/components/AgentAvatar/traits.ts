/*
 * Seed → octopus traits for AgentAvatar. Same model as the face it replaced: hash the seed, read
 * every trait from a seeded PRNG, so a seed always yields the same octopus. Pure: no DOM, no
 * colors (those are theme tokens), no geometry (that lives in geometry.ts).
 *
 * Agents are plain octopuses, small relatives of polvera. There is deliberately no trait for a
 * hat or glasses: those belong to polvera alone.
 *
 * The resting face is drawn from a small set of expressions that stay distinct at 24px (see
 * geometry.ts for the pixel budget). The PRNG still draws eyes, mouth and arms from five, five
 * and four slots, as it did before the set was reduced, so every seed keeps its palette, body,
 * eye spacing, curl, marking and phase, and its face moves to the nearest surviving shape
 * (dot → round, tall → wink, cat → smile, wave → splay).
 */

/** Mantle (head-body) silhouette. */
export type AgentAvatarBody = "round" | "tall" | "wide" | "pear";
/**
 * Resting eye expression. `round` is an open eye, `happy` a closed arc, `sleepy` a half-lid,
 * `wink` one open eye and one closed arc (closed on `side`).
 */
export type AgentAvatarEyes = "round" | "happy" | "sleepy" | "wink";
/** Resting mouth: a curved smile, an open `o`, a flat line or a filled grin. */
export type AgentAvatarMouth = "smile" | "o" | "flat" | "grin";
/** Front-arm posture. A raised arm is reserved for `state="waiting"`. */
export type AgentAvatarArms = "splay" | "tuck" | "sprawl";
/** One flat solid marking on the mantle, or none. Never dots or speckles. */
export type AgentAvatarMarking = "none" | "band" | "blaze" | "spot";

/** What the agent is doing. Every state changes the face and the pose, never only the colour. */
export type AgentAvatarState = "idle" | "working" | "waiting" | "error";
/** A resting-face override for `idle`. States other than `idle` take precedence over it. */
export type AgentAvatarMood = "neutral" | "calm" | "happy" | "sleepy" | "surprised" | "playful";

/** Every eye shape the face can draw: the resting set plus the three state faces. */
export type AgentAvatarEyeShape = AgentAvatarEyes | "focus" | "up" | "cross";
/** Every mouth shape: the resting set plus `frown` (error). */
export type AgentAvatarMouthShape = AgentAvatarMouth | "frown";
/** `raise`: one front arm up (waiting). `tilt`: the whole octopus leans (error). */
export type AgentAvatarPose = "rest" | "raise" | "tilt";

export interface AgentAvatarFace {
  eyes: AgentAvatarEyeShape;
  mouth: AgentAvatarMouthShape;
  pose: AgentAvatarPose;
}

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
  /** Side of the `spot` marking, the closed `wink` eye and the arm raised when waiting. */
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
export const AGENT_AVATAR_EYES: readonly AgentAvatarEyes[] = ["round", "happy", "sleepy", "wink"];
export const AGENT_AVATAR_MOUTHS: readonly AgentAvatarMouth[] = ["smile", "o", "flat", "grin"];
export const AGENT_AVATAR_ARMS: readonly AgentAvatarArms[] = ["splay", "tuck", "sprawl"];
export const AGENT_AVATAR_MARKINGS: readonly AgentAvatarMarking[] = [
  "none",
  "band",
  "blaze",
  "spot",
];
export const AGENT_AVATAR_STATES: readonly AgentAvatarState[] = [
  "idle",
  "working",
  "waiting",
  "error",
];
export const AGENT_AVATAR_MOODS: readonly AgentAvatarMood[] = [
  "neutral",
  "calm",
  "happy",
  "sleepy",
  "surprised",
  "playful",
];
export const AGENT_AVATAR_EYE_SHAPES: readonly AgentAvatarEyeShape[] = [
  ...AGENT_AVATAR_EYES,
  "focus",
  "up",
  "cross",
];
export const AGENT_AVATAR_MOUTH_SHAPES: readonly AgentAvatarMouthShape[] = [
  ...AGENT_AVATAR_MOUTHS,
  "frown",
];

/*
 * Draw tables: the slot count and order of the original trait lists, so the PRNG maps every seed
 * to the same slot it always did. Retired shapes point at their closest survivor.
 */
const EYE_DRAW: readonly AgentAvatarEyes[] = ["round", "round", "wink", "happy", "sleepy"];
const MOUTH_DRAW: readonly AgentAvatarMouth[] = ["smile", "flat", "o", "smile", "grin"];
const ARMS_DRAW: readonly AgentAvatarArms[] = ["splay", "tuck", "sprawl", "splay"];

const MOODS: Record<AgentAvatarMood, { eyes: AgentAvatarEyes; mouth: AgentAvatarMouth }> = {
  neutral: { eyes: "round", mouth: "flat" },
  calm: { eyes: "round", mouth: "smile" },
  happy: { eyes: "happy", mouth: "grin" },
  sleepy: { eyes: "sleepy", mouth: "flat" },
  surprised: { eyes: "round", mouth: "o" },
  playful: { eyes: "wink", mouth: "smile" },
};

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
    eyes: pick(EYE_DRAW, rng()),
    eyeGap: pick([0, 1, 2] as const, rng()),
    mouth: pick(MOUTH_DRAW, rng()),
    arms: pick(ARMS_DRAW, rng()),
    curl: pick([0, 1, 2] as const, rng()),
    marking: pick(AGENT_AVATAR_MARKINGS, rng()),
    side: rng() < 0.5 ? "left" : "right",
    phase: rng(),
    wobble: Array.from({ length: AGENT_AVATAR_WOBBLE_COUNT }, () => rng() * 2 - 1),
  };
}

/**
 * The face to draw: the seeded resting face, replaced by `mood` when given, and replaced again by
 * the state face when the agent is not idle. Each state face uses an eye shape no resting face
 * uses, plus a pose, so a state reads from shape and silhouette, never from colour.
 */
export function agentAvatarFace(
  traits: Pick<AgentAvatarTraits, "eyes" | "mouth">,
  state: AgentAvatarState = "idle",
  mood?: AgentAvatarMood,
): AgentAvatarFace {
  const rest = mood ? MOODS[mood] : traits;
  switch (state) {
    case "idle":
      return { eyes: rest.eyes, mouth: rest.mouth, pose: "rest" };
    case "working":
      // eyes narrowed on the task; the resting mouth stays, so the character survives
      return { eyes: "focus", mouth: rest.mouth === "grin" ? "smile" : rest.mouth, pose: "rest" };
    case "waiting":
      // looking up at you with a hand raised
      return { eyes: "up", mouth: "o", pose: "raise" };
    case "error":
      return { eyes: "cross", mouth: "frown", pose: "tilt" };
  }
}
