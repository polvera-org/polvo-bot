/** Who you talk to: avatar seeds, and the agent a thread or session belongs to. */
import { avatarSeedOf } from "@polvo/shared";

import { useAgents, type Agent } from "../api/agents";
import { useSpaceSettings } from "../api/settings";

/** What an avatar needs: a stable seed and a name to show next to it. */
export interface AgentLook {
  name: string;
  seed: string;
}

/** What `agentSeed` reads: the saved seed, the slug when the view has it, the name last. */
export type SeedSource = Pick<Agent, "avatarSeed" | "name"> & { slug?: string | null };

/**
 * The seed an agent is drawn from, the same in every view: its saved `avatarSeed` (the API fills
 * it with the slug), else its slug, else its name, normalised (`@polvo/shared` `avatarSeedOf`).
 * Never an id or a list position: those would draw one agent as two characters.
 */
export function agentSeed(agent: SeedSource | null | undefined): string {
  return (agent && avatarSeedOf(agent)) || "agent";
}

export function lookOf(agent: SeedSource | null | undefined): AgentLook {
  return { name: agent?.name || "an agent", seed: agentSeed(agent) };
}

/** Look for an id that isn't in the loaded list (deleted, or still loading). */
export const UNKNOWN_AGENT: AgentLook = { name: "an agent", seed: "agent" };

/**
 * The space's main agent as the owner named and dressed it, or null while loading or when the
 * space has none. Draw it with `seed={agentSeed(lead)}`; fall back to `look="polvo"` on null.
 */
export function useLeadAgent(): Agent | null {
  const agents = useAgents().data;
  const id = useSpaceSettings().data?.mainAgentId;
  return (id && agents?.find((a) => a.id === id)) || null;
}

/** Look of an agent by id (a session's `agentId`, a delegation target). */
export function useAgentLook(): (agentId: string | null | undefined) => AgentLook {
  const agents = useAgents().data ?? [];
  return (agentId) => {
    const agent = agents.find((a) => a.id === agentId);
    return agent ? lookOf(agent) : UNKNOWN_AGENT;
  };
}
