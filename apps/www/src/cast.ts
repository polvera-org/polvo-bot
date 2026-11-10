import { POLVO, generatePolvoAgent, polvoColor, type PolvoSpec } from "@polvo/ui";

export type CastId = "polvo" | "scout" | "pixel" | "quill" | "juno";

/** One agent of the bundled team, drawn in Polvo's grammar: its crayon, its head, one accessory. */
function agent(
  seed: string,
  name: string,
  look: Pick<PolvoSpec, "color" | "head" | "accessory">,
): PolvoSpec {
  return { ...generatePolvoAgent(seed), name, ...look };
}

/**
 * Who appears on the page. The looks are fixed here so the same agent is the same drawing in
 * every mock: Scout always wears the glasses, Quill always carries the pencil.
 */
export const CAST: Readonly<Record<CastId, PolvoSpec>> = {
  polvo: POLVO,
  scout: agent("scout-researcher", "Scout", { color: "sun", head: "round", accessory: "glasses" }),
  pixel: agent("pixel-page-maker", "Pixel", { color: "rose", head: "wide", accessory: "beret" }),
  quill: agent("quill-writer", "Quill", { color: "lilac", head: "tall", accessory: "pencil" }),
  juno: agent("juno-planner", "Juno", { color: "leaf", head: "bulb", accessory: "cap" }),
};

export function isCastId(id: string): id is CastId {
  return id in CAST;
}

/** The agent's body colour as a CSS value (a token, never a raw colour). */
export function castColor(id: CastId): string {
  return polvoColor(CAST[id].color);
}
