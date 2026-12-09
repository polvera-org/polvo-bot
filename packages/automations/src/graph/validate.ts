// Graph validation (architecture 9.1, AUTO-2 to AUTO-4). Pure: the API, the editor's server
// check and the runner all call the same function. Every message is written for the person
// drawing the automation and names the step it is about.
//
// The rules themselves are shared with the web mock (H-17): `runGraphRules` of
// `@polvo/shared/automation-graph`. This file is their zod adapter: node types come from the
// space's registry, and settings and retry policies are checked with the types' zod schemas.
import { isRecord } from "@polvo/base";
import {
  DEFAULT_PORT,
  GRAPH_LIMITS,
  nodePolicySchema,
  type AutomationGraph,
  type GraphEdge,
  type GraphNode,
  type NodeType,
} from "@polvo/kernel";
import type { JsonSchema as SharedJsonSchema } from "@polvo/shared";
import {
  runGraphRules,
  type ConfigProblem,
  type FieldFacts,
  type FieldPath,
} from "@polvo/shared/automation-graph";
import { z } from "zod";

import { extrasOf, type SpaceLookup } from "../nodes/extras.js";

export type GraphIssueCode =
  | "malformed"
  | "too_large"
  | "duplicate_id"
  | "invalid_id"
  | "unknown_type"
  | "no_trigger"
  | "many_triggers"
  | "trigger_has_input"
  | "bad_edge"
  | "cycle"
  | "unreachable"
  | "invalid_config"
  | "invalid_policy"
  | "invalid_template"
  | "not_upstream"
  | "unknown_field"
  | "nothing_to_do";

export interface GraphIssue {
  code: GraphIssueCode;
  /** An automation with an error cannot be switched on or run. A warning is advice. */
  severity: "error" | "warning";
  message: string;
  /** The step to highlight. Absent only for problems of the whole graph. */
  nodeId?: string;
  edgeId?: string;
  /** Dotted path into that step's config: `input.query`. */
  field?: string;
}

export type ValidationEnv = SpaceLookup;

/** How a step is called in a message: its label, else its type's label, else its id. */
export function nodeName(node: Pick<GraphNode, "id" | "label" | "type">, type?: NodeType): string {
  const label = node.label?.trim() || type?.label;
  return label ? `"${label}"` : `"${node.id}"`;
}

// ---------- JSON Schema of node types, cached ----------

interface JsonSchema {
  type?: string;
  title?: string;
  properties?: Record<string, JsonSchema>;
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
}

const schemaCache = new WeakMap<object, { config: JsonSchema; output: JsonSchema }>();

/** The node type's config and output as JSON Schema. Never throws: an unconvertible schema is `{}`. */
export function nodeSchemas(type: NodeType): { config: JsonSchema; output: JsonSchema } {
  const cached = schemaCache.get(type);
  if (cached) return cached;
  const convert = (schema: z.ZodType, io: "input" | "output"): JsonSchema => {
    try {
      return z.toJSONSchema(schema, { io, unrepresentable: "any" }) as JsonSchema;
    } catch {
      // ignore: an unconvertible schema is `{}`, as documented above
      return {};
    }
  };
  const made = { config: convert(type.config, "input"), output: convert(type.output, "output") };
  schemaCache.set(type, made);
  return made;
}

/** The JSON Schema of what one step answers: its type's output, or what its settings make of it. */
export function outputSchemaOf(node: GraphNode, type: NodeType, env: SpaceLookup): JsonSchema {
  let own: z.ZodType | undefined;
  try {
    own = extrasOf(type).outputFor?.(node.config, env);
  } catch {
    // ignore: settings the type cannot read give its declared output
    own = undefined;
  }
  if (!own) return nodeSchemas(type).output;
  try {
    return z.toJSONSchema(own, { io: "output", unrepresentable: "any" }) as JsonSchema;
  } catch {
    // ignore: an unconvertible schema is `{}`, like the type's own
    return {};
  }
}

/** The title a field has in the editor form, else the field path. */
function fieldTitle(type: NodeType, path: readonly PropertyKey[]): string {
  let schema: JsonSchema | undefined = nodeSchemas(type).config;
  for (const key of path) schema = schema?.properties?.[String(key)];
  return schema?.title ?? path.map(String).join(".");
}

// ---------- validation ----------

/** A zod issue as the shared rules read it. */
function configProblem(issue: z.core.$ZodIssue): ConfigProblem {
  const path: FieldPath = issue.path.map((k) => (typeof k === "number" ? k : String(k)));
  if (issue.code === "unrecognized_keys")
    return { kind: "keys", path, keys: (issue as { keys?: string[] }).keys };
  return { kind: "value", path, message: issue.message };
}

const AGENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * For a node type with no check of its own (a plugin's step, such as GitHub's review): its
 * `agentId` names an agent the space no longer has (deleted, #100). The same problem as the core
 * "Ask an agent" step reports, so switching such an automation on says so first.
 */
function agentGone(config: Record<string, unknown>, env: ValidationEnv) {
  const id = config.agentId;
  if (typeof id !== "string" || !AGENT_ID_RE.test(id) || env.agentExists?.(id) !== false) return [];
  return [
    { field: "agentId", message: "The agent it should ask no longer exists. Pick another agent." },
  ];
}

/** The space's registry as the shared graph rules read it (the zod `FieldFacts` adapter). */
function registryFacts(env: ValidationEnv): FieldFacts<NodeType> {
  return {
    limits: GRAPH_LIMITS,
    defaultPort: DEFAULT_PORT,
    nodeType: (type) => env.nodeType(type)?.value,
    kind: (type) => type.kind,
    label: (type) => type.label,
    ports: (type) => type.ports,
    pluginName: (pluginId) => env.pluginName?.(pluginId),
    configProblems(type, config) {
      const parsed = type.config.safeParse(config);
      return parsed.success ? [] : parsed.error.issues.map(configProblem);
    },
    fieldTitle,
    policyProblems(policy) {
      const parsed = nodePolicySchema.partial().safeParse(policy);
      return parsed.success
        ? []
        : parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    },
    extraChecks: (node, type) =>
      extrasOf(type).check?.(node.config, env) ?? agentGone(node.config, env),
    triggerOutput: (type) => nodeSchemas(type).output as SharedJsonSchema,
    resultSchema: (node, type) => outputSchemaOf(node, type, env) as SharedJsonSchema,
  };
}

/**
 * Every problem of a graph. An empty list (or warnings only) means it can run. `graph` is
 * unknown on purpose: this is the first thing that looks at what the editor sent.
 */
export function validateGraph(graph: unknown, env: ValidationEnv): GraphIssue[] {
  return runGraphRules(graph, registryFacts(env));
}

/** True when the graph has no error (warnings do not count). */
export const isRunnable = (issues: GraphIssue[]): boolean =>
  !issues.some((i) => i.severity === "error");

/** The issues as one sentence list, for an error message. */
export const issuesText = (issues: GraphIssue[]): string =>
  issues
    .filter((i) => i.severity === "error")
    .map((i) => i.message)
    .join(" ");

// ---------- what a graph says about its automation ----------

export interface GraphFacts {
  /** The trigger node, when there is exactly one known trigger. */
  trigger: GraphNode | null;
  /** `automations.trigger_type`. `core.manual` for a graph without a trigger yet. */
  triggerType: string;
  /** `automations.requires_plugins`: plugins whose node types or tools the graph uses. Never `core`. */
  requiresPlugins: string[];
  /** One line for lists (AUTO-18): "Every day at 08:00". */
  triggerSummary: string;
}

const asGraph = (graph: unknown): AutomationGraph => {
  if (!isRecord(graph)) return { nodes: [], edges: [] };
  const nodes = Array.isArray(graph.nodes)
    ? (graph.nodes as unknown[]).filter(
        (n): n is GraphNode =>
          isRecord(n) && typeof n.id === "string" && typeof n.type === "string",
      )
    : [];
  const edges = Array.isArray(graph.edges)
    ? (graph.edges as unknown[]).filter(
        (e): e is GraphEdge =>
          isRecord(e) && typeof e.source === "string" && typeof e.target === "string",
      )
    : [];
  return { nodes, edges };
};

/** Reads a stored graph without trusting its shape. Missing configs become `{}`. */
export function readGraph(graph: unknown): AutomationGraph {
  const g = asGraph(graph);
  return {
    nodes: g.nodes.map((n) => ({
      ...n,
      config: isRecord(n.config) ? n.config : {},
      position: isRecord(n.position) ? n.position : { x: 0, y: 0 },
    })),
    edges: g.edges.map((e, i) => ({ ...e, id: typeof e.id === "string" ? e.id : `edge_${i + 1}` })),
  };
}

export function graphFacts(graph: unknown, env: ValidationEnv): GraphFacts {
  const g = readGraph(graph);
  const requires = new Set<string>();
  let trigger: GraphNode | null = null;
  let triggerType: NodeType | undefined;
  for (const node of g.nodes) {
    const registered = env.nodeType(node.type);
    // An unknown type still names its plugin by prefix, so "needs <plugin>" survives a disable.
    requires.add(registered?.pluginId ?? node.type.split(".")[0] ?? "");
    if (!registered) continue;
    for (const p of extrasOf(registered.value).requires?.(node.config, env) ?? []) requires.add(p);
    if (registered.value.kind === "trigger" && !trigger) {
      trigger = node;
      triggerType = registered.value;
    }
  }
  requires.delete("core");
  requires.delete("");
  let triggerSummary = "No trigger yet";
  if (trigger && triggerType) {
    const parsed = triggerType.config.safeParse(trigger.config);
    triggerSummary =
      (parsed.success ? triggerType.summarize?.(parsed.data) : undefined) ?? triggerType.label;
  }
  return {
    trigger,
    triggerType: trigger?.type ?? "core.manual",
    requiresPlugins: [...requires].sort(),
    triggerSummary,
  };
}
