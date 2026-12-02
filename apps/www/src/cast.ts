import { agentAvatarSpec, polvoColor, type PolvoSpec } from "@polvo/ui";

export type CastId = "polvo" | "scout" | "pixel" | "quill" | "juno";

/**
 * Who appears on the page, by the avatar seed the bundled agent is saved with
 * (`packages/bundles/content/agents`). The looks live in one place, `@polvo/ui`'s presets, so the
 * same agent is the same drawing here, in every mock and in the app: Mila (`scout`) always wears
 * the glasses, Pena (`quill`) always carries the pencil.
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

export const CAST: Readonly<Record<CastId, PolvoSpec>> = Object.fromEntries(
  (Object.keys(CAST_SEEDS) as CastId[]).map((id) => [
    id,
    { ...agentAvatarSpec(CAST_SEEDS[id]), name: NAMES[id] },
  ]),
) as Record<CastId, PolvoSpec>;

/** The agent's body colour as a CSS value (a token, never a raw colour). */
export function castColor(id: CastId): string {
  return polvoColor(CAST[id].color);
}
