/** Who you talk to: avatar seeds, the chat picker's choices, and the agent a session belongs to. */
import { useAgents, type Agent } from "../api/agents";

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

/** Agents offered in the chat picker (delegate-only agents are hidden). */
export function chattable(agents: readonly Agent[]): Agent[] {
  return agents.filter((a) => a.directChat);
}

/** The remembered pick while it still exists and can chat, else the first chattable agent. */
export function pickAgent(
  agents: readonly Agent[],
  rememberedId: string | null,
): Agent | undefined {
  const list = chattable(agents);
  return list.find((a) => a.id === rememberedId) ?? list[0];
}

const pickKey = (spaceId: string) => `polvo.chatAgent.${spaceId}`;

/** Last agent picked for a new chat in this space (per browser, best effort). */
export function readPickedAgent(spaceId: string | null): string | null {
  if (!spaceId) return null;
  try {
    return localStorage.getItem(pickKey(spaceId));
  } catch {
    return null;
  }
}

export function rememberPickedAgent(spaceId: string | null, agentId: string): void {
  if (!spaceId) return;
  try {
    localStorage.setItem(pickKey(spaceId), agentId);
  } catch {
    /* storage unavailable: the pick lasts until reload */
  }
}

/** Look for an id that isn't in the loaded list (deleted, or still loading). */
export const UNKNOWN_AGENT: AgentLook = { name: "an agent", seed: "agent" };

/** Look of an agent by id (a session's `agentId`, a delegation target). */
export function useAgentLook(): (agentId: string | null | undefined) => AgentLook {
  const agents = useAgents().data ?? [];
  return (agentId) => {
    const agent = agents.find((a) => a.id === agentId);
    return agent ? lookOf(agent) : UNKNOWN_AGENT;
  };
}
