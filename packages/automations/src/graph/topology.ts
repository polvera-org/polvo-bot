// Pure graph helpers shared by validation and the runner. They never throw on a malformed graph
// (an edge to a missing node is ignored), because validation reports those itself.
import type { AutomationGraph } from "@polvo/kernel";

export interface Topology {
  /** Node ids with at least one edge into them, by target. */
  parents: Map<string, string[]>;
  children: Map<string, string[]>;
}

export function topology(graph: AutomationGraph): Topology {
  const ids = new Set(graph.nodes.map((n) => n.id));
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const id of ids) {
    parents.set(id, []);
    children.set(id, []);
  }
  for (const e of graph.edges) {
    if (!ids.has(e.source) || !ids.has(e.target)) continue;
    parents.get(e.target)!.push(e.source);
    children.get(e.source)!.push(e.target);
  }
  return { parents, children };
}

function closure(start: string, next: Map<string, string[]>): Set<string> {
  const seen = new Set<string>();
  const stack = [...(next.get(start) ?? [])];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(next.get(id) ?? []));
  }
  return seen;
}

/** Every node with a path into `nodeId`. Never contains `nodeId` in an acyclic graph. */
export const ancestorsOf = (graph: AutomationGraph, nodeId: string): Set<string> =>
  closure(nodeId, topology(graph).parents);

/** Every node reachable from `nodeId`. */
export const descendantsOf = (graph: AutomationGraph, nodeId: string): Set<string> =>
  closure(nodeId, topology(graph).children);

/**
 * Node ids so that every node comes after all its parents (Kahn). `cycle` holds the nodes that
 * could not be ordered: the ones on a cycle or downstream of one.
 */
export function topoOrder(graph: AutomationGraph): { order: string[]; cycle: string[] } {
  const { parents, children } = topology(graph);
  const pending = new Map<string, number>();
  for (const [id, ps] of parents) pending.set(id, ps.length);
  // Declaration order keeps the result stable for the same graph.
  const ready = graph.nodes.map((n) => n.id).filter((id) => pending.get(id) === 0);
  const order: string[] = [];
  const done = new Set<string>();
  while (ready.length > 0) {
    const id = ready.shift()!;
    if (done.has(id)) continue;
    done.add(id);
    order.push(id);
    for (const child of children.get(id) ?? []) {
      const left = (pending.get(child) ?? 0) - 1;
      pending.set(child, left);
      if (left === 0) ready.push(child);
    }
  }
  return { order, cycle: graph.nodes.map((n) => n.id).filter((id) => !done.has(id)) };
}

/** One cycle as a path that ends where it starts (`a → b → a`), or null. */
export function findCycle(graph: AutomationGraph): string[] | null {
  const { children } = topology(graph);
  const state = new Map<string, 1 | 2>(); // 1 = on the current path, 2 = finished
  const path: string[] = [];
  const visit = (id: string): string[] | null => {
    state.set(id, 1);
    path.push(id);
    for (const child of children.get(id) ?? []) {
      if (state.get(child) === 1) return [...path.slice(path.indexOf(child)), child];
      if (!state.has(child)) {
        const found = visit(child);
        if (found) return found;
      }
    }
    path.pop();
    state.set(id, 2);
    return null;
  };
  for (const n of graph.nodes) {
    if (state.has(n.id)) continue;
    const found = visit(n.id);
    if (found) return found;
  }
  return null;
}
