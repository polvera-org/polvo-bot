/** Who you talk to: avatar seeds, and the agent a thread or session belongs to. */
import { useAgents, type Agent } from "../api/agents";
import { useMarket } from "../api/market";

/** What an avatar needs: a stable seed and a name to show next to it. */
export interface AgentLook {
  name: string;
  seed: string;
}

/** Avatar seed for an agent: its own seed, else its name. */
export function agentSeed(agent: Pick<Agent, "avatarSeed" | "name"> | null | undefined): string {
  return agent?.avatarSeed?.trim() || agent?.name.trim() || "agent";
}

export function lookOf(agent: Pick<Agent, "avatarSeed" | "name"> | null | undefined): AgentLook {
  return { name: agent?.name || "an agent", seed: agentSeed(agent) };
}

/** Look for an id that isn't in the loaded list (deleted, or still loading). */
export const UNKNOWN_AGENT: AgentLook = { name: "an agent", seed: "agent" };

/** The bundle key the main agent is made from at setup. */
export const LEAD_KEY = "core/lead";

/**
 * The space's main agent as the owner named and dressed it, or null while loading or when the
 * space has none. Draw it with `seed={agentSeed(lead)}`; fall back to `look="polvo"` on null.
 */
export function useLeadAgent(): Agent | null {
  const agents = useAgents().data;
  const market = useMarket().data;
  const id = market?.find((e) => e.id === LEAD_KEY)?.installedId;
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
