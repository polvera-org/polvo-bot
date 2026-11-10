// DEL-4: a helper may use what its own agent may use and its caller may use, and nothing else.
// `delegate` and `wait` are not grants; they follow from the lines between agents.
import { agentToolGrants, type Grants, type Registry } from "@polvo/kernel";
import type { Agent } from "@polvo/db";

/**
 * Tools and credentials that are in both lists. Order follows `own`. `keeps` names the tools a
 * helper keeps from `own` even when the caller lacks them (`ToolDef.helperKeeps`, such as the page
 * tools: a main agent with no tools of its own hands a page to its page maker, which must deploy it).
 */
export function intersectGrants(
  parent: Grants,
  own: Grants,
  keeps: (tool: string) => boolean = () => false,
): Grants {
  const parentTools = new Set(parent.tools);
  const tools = { has: (name: string) => parentTools.has(name) || keeps(name) };
  // `plugin_slots` belongs to automation nodes. An agent's run never carries it, and it names no
  // credential a helper could be shown to share, so it intersects to nothing.
  const credentials = new Set(Array.isArray(parent.credentials) ? parent.credentials : []);
  return {
    tools: [...new Set(own.tools)].filter((name) => tools.has(name)),
    credentials: Array.isArray(own.credentials)
      ? [...new Set(own.credentials)].filter((id) => credentials.has(id))
      : [],
  };
}

/** Whether a helper keeps `tool` from its own grants regardless of its caller. */
export function helperKeeps(registry: Pick<Registry, "tool">): (tool: string) => boolean {
  return (tool) => registry.tool(tool)?.value.helperKeeps === true;
}

/** The agent's own grants, as a run of its own would get them (with every `everyAgent` tool). */
export function ownGrants(
  agent: Pick<Agent, "allowedTools">,
  credentialIds: string[],
  registry: Registry,
): Grants {
  return {
    tools: agentToolGrants(agent.allowedTools, registry),
    credentials: credentialIds,
  };
}
