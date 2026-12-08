/*
 * State → how an agent looks. Pure: no DOM and no colours (those are the `--polvo-char-*`
 * tokens). The drawing itself is the Polvo character engine.
 *
 * Seed → who to draw (the presets, `avatarPresetOf`, the seeded look) lives in `@polvo/character`
 * (`src/looks.ts`), so `AgentAvatar` and the `polvo` style's `defaultLook` share one
 * implementation; this file re-exports it under the names the kit has always had.
 */
import {
  polvoSpecForSeed,
  polvoTierFor,
  type PolvoExpression,
  type PolvoPresetId,
  type PolvoSpec,
  type PolvoTier,
} from "@polvo/character";

export {
  POLVO_PRESETS,
  avatarPresetOf,
  type PolvoLook,
  type PolvoPresetId,
} from "@polvo/character";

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

/**
 * The drawing for a saved avatar seed: the same seed is the same agent, everywhere. An empty
 * seed is Polvo. `look` overrides it: a preset id, or any part of a spec. The derivation lives in
 * `@polvo/character` (`polvoSpecForSeed`), which the `polvo` style's `defaultLook` uses too.
 */
export function agentAvatarSpec(
  seed: string,
  look?: PolvoPresetId | Partial<PolvoSpec>,
): PolvoSpec {
  return polvoSpecForSeed(seed, look);
}

/** The seed each bundled preset id stands for: `polvo` is Polvo itself, the brand octopus. */
const PRESET_SEED: Readonly<Record<PolvoPresetId, string>> = {
  polvo: "polvo",
  scout: "scout-researcher",
  pixel: "pixel-page-maker",
  quill: "quill-writer",
  juno: "juno-planner",
  noor: "noor-clarifier",
  sweep: "sweep-operator",
  bram: "bram-builder",
  wren: "wren-reviewer",
};

/**
 * The seed an avatar is drawn from: the agent's own, unless `look` names a preset (`"polvo"` for
 * Polvo itself). Parts of an octopus spec in `look` do not change a silhouette.
 */
export function agentAvatarSeed(seed: string, look?: PolvoPresetId | Partial<PolvoSpec>): string {
  if (typeof look === "string" && Object.prototype.hasOwnProperty.call(PRESET_SEED, look))
    return PRESET_SEED[look as PolvoPresetId];
  return seed;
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
