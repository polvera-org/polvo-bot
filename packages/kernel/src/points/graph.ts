// The automation graph (architecture 9.1). One JSON document per automation. Types and the
// structural schema live here because bundles carry graphs as data; full validation
// (`validateGraph`: one trigger, no cycle, templates point upstream, ...) is in
// `packages/automations`.
import { z } from "zod";

import type { NodePolicy } from "./node.js";

/** Used in templates: `{{nodes.<id>.output.<path>}}`. */
export const GRAPH_NODE_ID_RE = /^[a-z][a-z0-9_]{0,31}$/;
export const GRAPH_LIMITS = { nodes: 100, edges: 200 } as const;
export const DEFAULT_PORT = "out";

export interface GraphNode {
  /** Unique in the graph, `^[a-z][a-z0-9_]{0,31}$`. */
  id: string;
  /** A registered `NodeType.type`. */
  type: string;
  label?: string;
  /** Validated by the node type's zod schema. Strings may hold templates. */
  config: Record<string, unknown>;
  /** Editor only. */
  position: { x: number; y: number };
  /** Per-node override of retries, backoff, timeout, onFailure. */
  policy?: Partial<NodePolicy>;
}

export interface GraphEdge {
  id: string;
  source: string;
  /** Default `out`. */
  sourcePort?: string;
  target: string;
}

export interface AutomationGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export const nodePolicySchema = z.strictObject({
  retries: z.number().int().min(0).max(10),
  backoffMs: z.number().int().nonnegative(),
  timeoutMs: z.number().int().positive(),
  onFailure: z.enum(["stop", "continue"]),
});

/** Shape only. A graph that passes this may still fail `validateGraph`. */
export const automationGraphSchema = z.strictObject({
  nodes: z
    .array(
      z.strictObject({
        id: z.string().regex(GRAPH_NODE_ID_RE),
        type: z.string().min(1),
        label: z.string().optional(),
        config: z.record(z.string(), z.unknown()),
        position: z.strictObject({ x: z.number(), y: z.number() }),
        policy: nodePolicySchema.partial().optional(),
      }),
    )
    .max(GRAPH_LIMITS.nodes),
  edges: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        source: z.string().min(1),
        sourcePort: z.string().min(1).optional(),
        target: z.string().min(1),
      }),
    )
    .max(GRAPH_LIMITS.edges),
});
