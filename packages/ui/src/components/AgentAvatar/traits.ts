/*
 * Seed → who to draw, and state → how they look. Pure: no DOM and no colours (those are the
 * `--polvo-char-*` tokens). The drawing itself is the Polvo character engine.
 *
 * Every agent is Polvo's grammar with one crayon, one head and at most one accessory. The look
 * comes from the saved avatar seed, so an agent is the same drawing on every screen and on the
 * landing page. The bundled team has fixed looks (`POLVO_PRESETS`); the main agent is Polvo
 * itself: sky, no accessory.
 */
import {
  POLVO,
  generatePolvoAgent,
  normalizePolvoSpec,
  polvoTierFor,
  type PolvoExpression,
  type PolvoSpec,
  type PolvoTier,
} from "../PolvoCharacter/engine.js";

/**
 * What the agent is doing. Each state is a face, a pose and (from 29px up) a glyph, never only a
 * colour. `waiting` and `error` are the old names of `needs-you` and `failed` and draw the same.
 */
export type AgentAvatarState =
  | "idle"
  | "thinking"
  | "working"
  | "needs-you"
  | "done"
  | "failed"
  | "sleeping"
  | "talking"
  | "waiting"
  | "error";

/** A resting-face override for `idle`. States other than `idle` take precedence over it. */
export type AgentAvatarMood = "neutral" | "calm" | "happy" | "sleepy" | "surprised" | "playful";

/** Level of detail, the engine's size tiers: ≤28px tiny, ≤44px small, ≤79px mid, else full. */
export type AgentAvatarDetail = PolvoTier;

/** The states to offer in a picker or a legend (the two legacy names are left out). */
export const AGENT_AVATAR_STATES: readonly AgentAvatarState[] = [
  "idle",
  "thinking",
  "working",
  "needs-you",
  "done",
  "failed",
  "sleeping",
  "talking",
];

export const AGENT_AVATAR_MOODS: readonly AgentAvatarMood[] = [
  "neutral",
  "calm",
  "happy",
  "sleepy",
  "surprised",
  "playful",
];

/** The three things that make an agent recognisable: its crayon, its head, one accessory. */
export type PolvoLook = Pick<PolvoSpec, "color" | "head" | "accessory">;

export type PolvoPresetId =
  "polvo" | "scout" | "pixel" | "quill" | "juno" | "noor" | "sweep" | "bram" | "wren";

/**
 * Fixed looks: Polvo, and the bundled team. `polvo` is the main agent, the one you talk to: the
 * sky body with no accessory. Scout always wears the glasses, Quill always carries the pencil.
 */
export const POLVO_PRESETS: Readonly<Record<PolvoPresetId, PolvoLook>> = {
  polvo: { color: POLVO.color, head: POLVO.head, accessory: POLVO.accessory },
  scout: { color: "sun", head: "drop", accessory: "glasses" },
  pixel: { color: "rose", head: "heart", accessory: "beret" },
  quill: { color: "lilac", head: "mushroom", accessory: "pencil" },
  juno: { color: "leaf", head: "star", accessory: "cap" },
  noor: { color: "coral", head: "cloud", accessory: "sprout" },
  sweep: { color: "stone", head: "ghost", accessory: "headset" },
  bram: { color: "moss", head: "squircle", accessory: "visor" },
  wren: { color: "sand", head: "bean", accessory: "none" },
};

/** Saved avatar seeds that always get a preset. The lead agent is Polvo. */
const PRESET_BY_SEED: Readonly<Record<string, PolvoPresetId>> = {
  polvo: "polvo",
  "polvo-lead": "polvo",
  "otto-lead": "polvo",
  "scout-researcher": "scout",
  "pixel-page-maker": "pixel",
  "quill-writer": "quill",
  "juno-planner": "juno",
  "noor-clarifier": "noor",
  "sweep-operator": "sweep",
  "bram-builder": "bram",
  "wren-reviewer": "wren",
};

const FALLBACK_SEED = "polvo";

function isPresetId(look: string): look is PolvoPresetId {
  return Object.prototype.hasOwnProperty.call(POLVO_PRESETS, look);
}

/**
 * The fixed look a saved avatar seed always gets, or `undefined` for a seed drawn from its hash.
 * Every bundled agent's `avatarSeed` has one (a test in this package guards it).
 */
export function avatarPresetOf(seed: string): PolvoPresetId | undefined {
  return Object.prototype.hasOwnProperty.call(PRESET_BY_SEED, seed) ? PRESET_BY_SEED[seed] : undefined;
}

/**
 * The drawing for a saved avatar seed: the same seed is the same agent, everywhere. An empty
 * seed is Polvo. `look` overrides it: a preset id, or any part of a spec.
 */
export function agentAvatarSpec(
  seed: string,
  look?: PolvoPresetId | Partial<PolvoSpec>,
): PolvoSpec {
  const key = seed.trim() === "" ? FALLBACK_SEED : seed;
  const preset = typeof look === "string" && isPresetId(look) ? look : PRESET_BY_SEED[key];
  const base =
    preset === "polvo"
      ? normalizePolvoSpec(POLVO)
      : { ...generatePolvoAgent(key), ...(preset ? POLVO_PRESETS[preset] : null) };
  return typeof look === "object" ? normalizePolvoSpec({ ...base, ...look }) : base;
}

/**
 * The engine expression for a state. While `idle`, a `happy` or `playful` mood smiles and a
 * `sleepy` one sleeps; every other state wins over the mood.
 */
export function agentAvatarExpression(
  state: AgentAvatarState = "idle",
  mood?: AgentAvatarMood,
): PolvoExpression {
  switch (state) {
    case "idle":
      if (mood === "happy" || mood === "playful") return "happy";
      return mood === "sleepy" ? "sleeping" : "idle";
    case "needs-you":
    case "waiting":
      return "needs";
    case "failed":
    case "error":
      return "failed";
    default:
      return state;
  }
}

/** The detail tier for a rendered size in pixels. */
export function agentAvatarDetail(px: number): AgentAvatarDetail {
  return polvoTierFor(px);
}
