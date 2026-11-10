// A `SpaceLookup` without a kernel, for the tests of pure code.
import { defineTool, type NodeType, type Registered, type ToolDef } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { z } from "zod";

import { createCoreNodes, createScheduleHub, type SpaceLookup } from "../../src/index.js";

export function coreNodes(now: () => Date = () => new Date()): NodeType[] {
  return createCoreNodes({ hub: createScheduleHub({ now, log: createMemoryLogger() }) });
}

export function lookupOf(
  o: {
    nodes?: NodeType[];
    tools?: ToolDef[];
    agents?: string[];
    workspaces?: string[];
  } = {},
): SpaceLookup {
  const nodes = new Map<string, Registered<NodeType>>();
  for (const n of coreNodes()) nodes.set(n.type, { pluginId: "core", value: n });
  for (const n of o.nodes ?? []) nodes.set(n.type, { pluginId: n.type.split(".")[0]!, value: n });
  const tools = new Map<string, Registered<ToolDef>>();
  for (const t of o.tools ?? []) tools.set(t.name, { pluginId: t.name.split("_")[0]!, value: t });
  return {
    nodeType: (type) => nodes.get(type),
    tool: (name) => tools.get(name),
    pluginName: (id) => (id === "sample" ? "Sample" : undefined),
    ...(o.agents ? { agentExists: (id: string) => o.agents!.includes(id) } : {}),
    ...(o.workspaces ? { workspaceExists: (id: string) => o.workspaces!.includes(id) } : {}),
  };
}

/** A read tool: looks something up, changes nothing. */
export const lookupTool = defineTool({
  name: "sample_lookup",
  title: "Look up",
  description: "Looks a word up.",
  input: z.strictObject({ q: z.string().min(1), limit: z.number().int().positive().optional() }),
  output: z.strictObject({ items: z.array(z.string()), count: z.number() }),
  effect: "read",
  execute: (input) => Promise.resolve({ output: { items: [`about ${input.q}`], count: 1 } }),
});

/** An outward tool: it always asks, bound to the exact text. */
export const publishTool = defineTool({
  name: "sample_publish",
  title: "Publish",
  description: "Publishes a text for the world to see.",
  input: z.strictObject({ text: z.string().min(1) }),
  output: z.strictObject({ url: z.string() }),
  effect: "outward",
  confirm: (input) =>
    Promise.resolve({
      action: "Publish",
      summary: input.text.slice(0, 80),
      binding: { text: input.text },
    }),
  execute: (_input, ctx) => {
    const { text } = ctx.approved!.binding as { text: string };
    return Promise.resolve({ output: { url: `https://example.invalid/${text.length}` } });
  },
});
