import { silhouetteColor, silhouetteSpecForSeed, type SilhouetteSpec } from "@polvo/ui";

export type CastId = "polvo" | "scout" | "pixel" | "quill" | "juno";

/**
 * Who appears on the page, by the avatar seed the bundled agent is saved with
 * (`packages/bundles/content/agents`). The looks live in one place, `@polvo/character`'s
 * silhouette presets, so the same agent is the same drawing here, in every mock and in the app:
 * Ori (the main agent) is Polvo's lagoon octopus, Mila a sage bunny, Pena a mauve speech bubble.
 */
export const CAST_SEEDS: Readonly<Record<CastId, string>> = {
  polvo: "otto-lead",
  scout: "scout-researcher",
  pixel: "pixel-page-maker",
  quill: "quill-writer",
  juno: "juno-planner",
};

const NAMES: Readonly<Record<CastId, string>> = {
  polvo: "Ori",
  scout: "Mila",
  pixel: "Pixel",
  quill: "Pena",
  juno: "Iza",
};

export const CAST: Readonly<Record<CastId, SilhouetteSpec & { name: string }>> = Object.fromEntries(
  (Object.keys(CAST_SEEDS) as CastId[]).map((id) => [
    id,
    { ...silhouetteSpecForSeed(CAST_SEEDS[id]), name: NAMES[id] },
  ]),
) as Record<CastId, SilhouetteSpec & { name: string }>;

/** The agent's body colour as a CSS value (a token, never a raw colour). */
export function castColor(id: CastId): string {
  return silhouetteColor(CAST[id].color);
}
