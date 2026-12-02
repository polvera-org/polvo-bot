/*
 * Seed -> who to draw, for the `polvo` style. Pure: no DOM and no colours.
 *
 * Every agent is Polvo's grammar with one crayon, one head and at most one accessory. The look
 * comes from the saved avatar seed, so an agent is the same drawing on every screen and on the
 * landing page. The bundled team has fixed looks (`POLVO_PRESETS`); the main agent wears
 * Polvo's own look: sky, no accessory. `@polvo/ui`'s `AgentAvatar` and the `polvo` style's
 * `defaultLook` both draw from here.
 */
import { POLVO, generatePolvoAgent, normalizePolvoSpec, type PolvoSpec } from "./engine.js";

/** The three things that make an agent recognisable: its crayon, its head, one accessory. */
export type PolvoLook = Pick<PolvoSpec, "color" | "head" | "accessory">;

export type PolvoPresetId =
  "polvo" | "scout" | "pixel" | "quill" | "juno" | "noor" | "sweep" | "bram" | "wren";

/**
 * Fixed looks: Polvo, and the bundled team. `polvo` is the main agent, the one you talk to: the
 * sky body with no accessory. Mila (`scout`) always wears the glasses, Pena (`quill`) always carries the pencil.
 */
export const POLVO_PRESETS: Readonly<Record<PolvoPresetId, PolvoLook>> = {
  polvo: { color: POLVO.color, head: POLVO.head, accessory: POLVO.accessory },
  scout: { color: "sun", head: "round", accessory: "glasses" },
  pixel: { color: "rose", head: "wide", accessory: "beret" },
  quill: { color: "lilac", head: "tall", accessory: "pencil" },
  juno: { color: "leaf", head: "bulb", accessory: "cap" },
  noor: { color: "coral", head: "round", accessory: "sprout" },
  sweep: { color: "stone", head: "wide", accessory: "headset" },
  bram: { color: "moss", head: "bell", accessory: "visor" },
  wren: { color: "sand", head: "tall", accessory: "none" },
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
 * Every bundled agent's `avatarSeed` has one (a test in `@polvo/ui` guards it).
 */
export function avatarPresetOf(seed: string): PolvoPresetId | undefined {
  return Object.prototype.hasOwnProperty.call(PRESET_BY_SEED, seed)
    ? PRESET_BY_SEED[seed]
    : undefined;
}

/**
 * The drawing for a saved avatar seed: the same seed is the same agent, everywhere. An empty
 * seed is Polvo. `look` overrides it: a preset id, or any part of a spec.
 */
export function polvoSpecForSeed(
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
