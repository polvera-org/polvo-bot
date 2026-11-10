// DEL-4: a helper may use what its own agent may use and its caller may use, and nothing else.
// `delegate` and `wait` are not grants; they follow from the lines between agents.
import type { Grants, Registry } from "@polvo/kernel";
import type { Agent } from "@polvo/db";

/** Tools and credentials that are in both lists. Order follows `own`. */
export function intersectGrants(parent: Grants, own: Grants): Grants {
  const tools = new Set(parent.tools);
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

/** The agent's own grants, as a run of its own would get them. */
export function ownGrants(
  agent: Pick<Agent, "allowedTools">,
  credentialIds: string[],
  registry: Registry,
): Grants {
  return {
    tools: agent.allowedTools.filter((name) => {
      const tool = registry.tool(name)?.value;
      return !!tool && (!tool.surface || tool.surface.includes("agent"));
    }),
    credentials: credentialIds,
  };
}
