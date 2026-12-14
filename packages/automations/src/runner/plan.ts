// The runner's decision, as a pure function (architecture 9.3, steps 2 to 6). Given the graph
// snapshot and the node rows, it says which nodes to skip, which to start and whether the run is
// over. It touches no database and no clock of its own, so the property tests can run it
// thousands of times.
import { DEFAULT_PORT, type AutomationGraph, type GraphNode } from "@polvo/kernel";

import { topoOrder } from "../graph/topology.js";
import { CORE_READ_NODE_TYPES } from "../nodes/extras.js";

export type NodeStatus = "pending" | "running" | "waiting" | "succeeded" | "failed" | "skipped";
export type RunCloseState = "succeeded" | "partial" | "failed";

export interface NodeSnapshot {
  status: NodeStatus;
  /** The output handle a succeeded node chose. Null means `out`. */
  port: string | null;
  /** When a pending node may be tried again. Null: at once. */
  nextAttemptAt: Date | null;
}

export type EdgeState = "taken" | "not_taken" | "undecided";

export interface PlanOptions {
  now: Date;
  /** At most this many nodes of one run execute at once. */
  maxParallel: number;
  /** `stop` (the default) or `continue`, per node. */
  onFailure(nodeId: string): "stop" | "continue";
  /** The trigger node: it never counts as work that succeeded. */
  triggerId: string | null;
}

export interface Plan {
  /** Pending nodes that will never run: a branch not taken, a failed parent, or a stop. */
  skip: string[];
  /** Ready nodes to start now, within `maxParallel`. */
  start: string[];
  /** Set when no node is pending, running or waiting any more. */
  close: RunCloseState | null;
  /** The earliest retry that is not due yet, for a wake-up timer. */
  nextWakeAt: Date | null;
}

export const MAX_PARALLEL = 4;

/** Whether the edge's source succeeded through this edge's port. */
export function edgeState(
  source: NodeSnapshot | undefined,
  sourcePort: string | undefined,
): EdgeState {
  if (!source) return "not_taken"; // an edge from a node with no row cannot be taken
  if (source.status === "succeeded")
    return (source.port ?? DEFAULT_PORT) === (sourcePort ?? DEFAULT_PORT) ? "taken" : "not_taken";
  if (source.status === "failed" || source.status === "skipped") return "not_taken";
  return "undecided";
}

/**
 * One planning step. `rows` is not changed. Skips cascade inside the call (a skipped node's
 * children are decided in the same pass), so applying `skip` and `start` and planning again
 * yields nothing new until a node finishes.
 */
export function planStep(
  graph: AutomationGraph,
  rows: ReadonlyMap<string, NodeSnapshot>,
  o: PlanOptions,
): Plan {
  const state = new Map<string, NodeSnapshot>(rows);
  const skip: string[] = [];
  const ready: string[] = [];
  let nextWakeAt: Date | null = null;

  // A failed node with `stop` ends the run: nothing that has not started will start.
  const stopped = [...state].some(([id, n]) => n.status === "failed" && o.onFailure(id) === "stop");

  const incoming = new Map<string, { source: string; port: string | undefined }[]>();
  for (const e of graph.edges) {
    const list = incoming.get(e.target) ?? [];
    list.push({ source: e.source, port: e.sourcePort });
    incoming.set(e.target, list);
  }

  // Topological order, so one pass settles a whole skipped subtree.
  const { order, cycle } = topoOrder(graph);
  for (const id of [...order, ...cycle]) {
    const node = state.get(id);
    if (!node || node.status !== "pending") continue;
    if (stopped) {
      state.set(id, { ...node, status: "skipped" });
      skip.push(id);
      continue;
    }
    const edges = (incoming.get(id) ?? []).map((e) => edgeState(state.get(e.source), e.port));
    if (edges.includes("undecided")) continue; // a join waits for every branch
    if (!edges.includes("taken")) {
      // No branch arrived (or nothing leads here at all): it will never run.
      state.set(id, { ...node, status: "skipped" });
      skip.push(id);
      continue;
    }
    if (node.nextAttemptAt && node.nextAttemptAt.getTime() > o.now.getTime()) {
      if (!nextWakeAt || node.nextAttemptAt < nextWakeAt) nextWakeAt = node.nextAttemptAt;
      continue;
    }
    ready.push(id);
  }

  const running = [...state.values()].filter((n) => n.status === "running").length;
  const start = ready.slice(0, Math.max(0, o.maxParallel - running));

  const open = [...state.values()].some(
    (n) => n.status === "pending" || n.status === "running" || n.status === "waiting",
  );
  let close: RunCloseState | null = null;
  if (!open) {
    const failed = [...state].filter(([, n]) => n.status === "failed");
    const worked = [...state].some(([id, n]) => n.status === "succeeded" && id !== o.triggerId);
    if (failed.length === 0) close = "succeeded";
    else if (stopped || !worked) close = "failed";
    else close = "partial";
  }
  return { skip, start, close, nextWakeAt };
}

/**
 * A step that only decides whether a run does anything: a `core.branch`, a core read step
 * (`CORE_READ_NODE_TYPES`), or a `core.call_tool` whose tool only reads (`isReadTool`). A tool
 * that writes, or one the space does not know, is not a gate: it may have changed something, which
 * is worth a message.
 */
export function isGate(node: GraphNode, isReadTool: (name: string) => boolean): boolean {
  if (node.type === "core.branch" || CORE_READ_NODE_TYPES.includes(node.type)) return true;
  return node.type === "core.call_tool" && typeof node.config.tool === "string" && isReadTool(node.config.tool);
}

/**
 * Whether the run has earned its card in the routine's thread yet. A run that only read tools and
 * branched so far waits; one that ends there, with a step skipped (a branch not taken), never gets
 * one: an hour the Work loop says "not now" leaves no message and no unread, only its row in the
 * run history. Anything else gets its card: a step past the gates starts (a tool that writes
 * included), a step waits (an approval), the run fails, or it ends with nothing skipped (it did all
 * it was asked). `gate` is `isGate` with the space's tools.
 */
export function earnsCard(
  graph: AutomationGraph,
  nodes: ReadonlyMap<string, Pick<NodeSnapshot, "status">>,
  close: RunCloseState | null,
  triggerId: string | null,
  gate: (node: GraphNode) => boolean,
): boolean {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  for (const [id, { status }] of nodes) {
    if (status === "waiting") return true;
    if (id === triggerId || status === "pending" || status === "skipped") continue;
    const node = byId.get(id);
    if (!node || !gate(node)) return true;
  }
  if (close === null) return false;
  if (close !== "succeeded") return true;
  return ![...nodes.values()].some((n) => n.status === "skipped");
}
