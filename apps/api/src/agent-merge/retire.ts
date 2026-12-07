// Retiring an agent: what `DELETE /api/agents/:id`, the marketplace's remove and an agent merge do
// to the agent that goes.
import type { AgentOps } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";

import type { ApiDeps } from "../deps.js";

/**
 * Deletes the agent (soft: its row, skills, logins and folders stay; its team lines go) and
 * archives every chat of it: they stay readable and take no new messages. Once the transaction
 * commits, `agent.deleted` tells a plugin that keeps something per agent (the Voice calls plugin)
 * to drop it. Answers the ids of the chats it archived, or null when no live agent has that id.
 */
export async function retireAgent(
  tx: AgentOps,
  deps: Pick<ApiDeps, "kernel">,
  space: SpaceRef,
  agentId: string,
): Promise<string[] | null> {
  const gone = await tx.deleteAgent(agentId);
  if (!gone) return null;
  const chats = await tx.archiveAgentThreads(agentId);
  tx.afterCommit(() => deps.kernel.events.emit("agent.deleted", { spaceId: space.id, agentId }));
  return chats;
}
