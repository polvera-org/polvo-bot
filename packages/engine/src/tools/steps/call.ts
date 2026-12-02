// A voice call's tool call (`invokeForCall`, voice calls plan §5). The talker may use the agent's
// `read` tools and nothing else; this is where the host decides what that means, so a plugin can
// name only who is calling and from where:
//
//   - The call session must be a call (`kind = 'call'`), the same agent's, and not ended, as for
//     work handed off from a call (`runs/start.ts`, `parentSessionOf`). The user the plugin names
//     must be the one who placed it (the session's origin), so a call's reads cannot be put on
//     another member of the space.
//   - The grants are the agent's own, resolved as its run's are (`agentToolGrants` and its granted
//     credentials), never taken from the caller.
//   - Only a tool whose registered effect is `read` runs (the kernel's scoped `Tools` checks the
//     same before the call reaches here).
import { isRecord } from "@polvo/base";
import { agentToolGrants, type Grants, type SpaceRef } from "@polvo/kernel";
import { getAgent, getSession, listAgentCredentialIds } from "@polvo/db";

import type { CallState, CallVia, StepResult, ToolPipelineDeps } from "./types.js";
import { CONTINUE, refused } from "./types.js";

export const CALL_OVER = "This call is over, so no tool can run for it.";
export const NOT_THIS_CALL = "That call session is not a live call of this agent.";
export const AGENT_GONE = "The agent on this call no longer exists.";
/** A call cannot ask the owner for an OK: the tool would need one (an outward tool, or over the per-call cap). */
export const CALL_CANNOT_ASK =
  "This needs the owner's OK, which cannot be asked on a call. Offer to hand it off instead.";

/** The user who placed a call, from its session's origin (`{ kind: "owner", userId, ... }`). */
function placedBy(originRef: unknown): string | null {
  return isRecord(originRef) && typeof originRef.userId === "string" ? originRef.userId : null;
}

/** The agent's grants for a call, from the database; a string when the call does not qualify. */
export async function callGrantsFromDb(
  deps: Pick<ToolPipelineDeps, "registry">,
  space: SpaceRef,
  via: CallVia,
): Promise<Grants | string> {
  const session = await getSession(space, via.callSessionId);
  if (!session || session.kind !== "call" || session.agentId !== via.agentId) return NOT_THIS_CALL;
  if (placedBy(session.originRef) !== via.userId) return NOT_THIS_CALL;
  if (session.endedAt !== null) return CALL_OVER;
  const agent = await getAgent(space, via.agentId);
  if (!agent || agent.deletedAt) return AGENT_GONE;
  return {
    tools: agentToolGrants(agent.allowedTools, deps.registry(space.id)),
    credentials: await listAgentCredentialIds(space, agent.id),
  };
}

export const callGrants = (deps: ToolPipelineDeps, space: SpaceRef, via: CallVia) =>
  deps.callGrants ? deps.callGrants(space, via) : callGrantsFromDb(deps, space, via);

/** The tools the agent lists (`agents.allowed_tools`); null when it is missing or deleted. */
export async function allowedToolsOf(
  deps: ToolPipelineDeps,
  space: SpaceRef,
  agentId: string,
): Promise<string[] | null> {
  if (deps.allowedTools) return deps.allowedTools(space, agentId);
  const agent = await getAgent(space, agentId);
  return agent && !agent.deletedAt ? agent.allowedTools : null;
}

/** A call runs `read` tools only: the registered effect decides, whatever the caller said. */
export function checkCallEffect(s: CallState): StepResult {
  if (!s.via || s.tool.effect === "read") return CONTINUE;
  return refused(
    "grant",
    `A call may use read tools only; "${s.tool.name}" has effect "${s.tool.effect}".`,
  );
}
