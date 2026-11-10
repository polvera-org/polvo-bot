// Small builders so a test reads as the graph it is about.
import type { AutomationGraph, GraphEdge, GraphNode } from "@polvo/kernel";

export const node = (
  id: string,
  type: string,
  config: Record<string, unknown> = {},
  extra: Partial<GraphNode> = {},
): GraphNode => ({ id, type, config, position: { x: 0, y: 0 }, ...extra });

/** `edge("a", "b")` or `edge("check:true", "b")` for a named port. */
export function edge(from: string, to: string): GraphEdge {
  const [source, port] = from.split(":") as [string, string | undefined];
  return {
    id: `${from}->${to}`,
    source,
    target: to,
    ...(port ? { sourcePort: port } : {}),
  };
}

export const graph = (nodes: GraphNode[], edges: GraphEdge[]): AutomationGraph => ({
  nodes,
  edges,
});

export const manual = (id = "trigger"): GraphNode => node(id, "core.manual");

/** A chain: each node feeds the next. */
export function chain(nodes: GraphNode[]): AutomationGraph {
  return graph(
    nodes,
    nodes.slice(1).map((n, i) => edge(nodes[i]!.id, n.id)),
  );
}
