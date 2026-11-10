// Graph validation (architecture 9.1, AUTO-2 to AUTO-4). Pure: the API, the editor's server
// check and the runner all call the same function. Every message is written for the person
// drawing the automation and names the step it is about.
import {
  DEFAULT_PORT,
  GRAPH_LIMITS,
  GRAPH_NODE_ID_RE,
  nodePolicySchema,
  type AutomationGraph,
  type GraphEdge,
  type GraphNode,
  type NodeType,
} from "@polvo/kernel";
import { z } from "zod";

import { extrasOf, type SpaceLookup } from "../nodes/extras.js";
import { collectTemplates, hasTemplate, valueAt } from "./templates.js";
import { ancestorsOf, descendantsOf, findCycle } from "./topology.js";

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

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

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
    own = undefined;
  }
  if (!own) return nodeSchemas(type).output;
  try {
    return z.toJSONSchema(own, { io: "output", unrepresentable: "any" }) as JsonSchema;
  } catch {
    return {};
  }
}

/** The title a field has in the editor form, else the field path. */
function fieldTitle(type: NodeType, path: readonly PropertyKey[]): string {
  let schema: JsonSchema | undefined = nodeSchemas(type).config;
  for (const key of path) schema = schema?.properties?.[String(key)];
  return schema?.title ?? path.map(String).join(".");
}

/**
 * Where a path stops existing in a closed output schema, or null when it can exist. Only strict
 * objects are closed; anything open (a tool's free-form output) accepts every path.
 */
function missingInSchema(
  schema: JsonSchema,
  path: string[],
): { key: string; known: string[] } | null {
  let cur: JsonSchema | undefined = schema;
  for (const key of path) {
    if (!cur) return null;
    if (cur.type === "array" && /^\d+$/.test(key)) {
      cur = cur.items;
      continue;
    }
    if (cur.type !== "object" || !cur.properties) return null;
    const next: JsonSchema | undefined = cur.properties[key];
    if (!next) {
      if (cur.additionalProperties !== false) return null;
      return { key, known: Object.keys(cur.properties) };
    }
    cur = next;
  }
  return null;
}

// ---------- validation ----------

/**
 * Every problem of a graph. An empty list (or warnings only) means it can run. `graph` is
 * unknown on purpose: this is the first thing that looks at what the editor sent.
 */
export function validateGraph(graph: unknown, env: ValidationEnv): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const error = (issue: Omit<GraphIssue, "severity">) =>
    void issues.push({ severity: "error", ...issue });

  if (!isRecord(graph) || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    error({
      code: "malformed",
      message:
        "This automation has no steps and connections to read. Open it in the editor and save it again.",
    });
    return issues;
  }
  if (graph.nodes.length > GRAPH_LIMITS.nodes)
    error({
      code: "too_large",
      message: `An automation holds at most ${GRAPH_LIMITS.nodes} steps; this one has ${graph.nodes.length}.`,
    });
  if (graph.edges.length > GRAPH_LIMITS.edges)
    error({
      code: "too_large",
      message: `An automation holds at most ${GRAPH_LIMITS.edges} connections; this one has ${graph.edges.length}.`,
    });

  // Steps: shape, ids, types.
  const nodes: GraphNode[] = [];
  const byId = new Map<string, GraphNode>();
  for (const [i, raw] of (graph.nodes as unknown[]).entries()) {
    if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.type !== "string") {
      error({ code: "malformed", message: `Step ${i + 1} has no id or no type.` });
      continue;
    }
    const node: GraphNode = {
      id: raw.id,
      type: raw.type,
      ...(typeof raw.label === "string" ? { label: raw.label } : {}),
      config: isRecord(raw.config) ? raw.config : {},
      position: isRecord(raw.position)
        ? { x: Number(raw.position.x) || 0, y: Number(raw.position.y) || 0 }
        : { x: 0, y: 0 },
      ...(isRecord(raw.policy) ? { policy: raw.policy } : {}),
    };
    if (!GRAPH_NODE_ID_RE.test(node.id))
      error({
        code: "invalid_id",
        nodeId: node.id,
        message: `The step id "${node.id}" is not valid. Use lowercase letters, digits and underscores, starting with a letter and at most 32 characters (for example "collect").`,
      });
    if (byId.has(node.id)) {
      error({
        code: "duplicate_id",
        nodeId: node.id,
        message: `Two steps share the id "${node.id}". Every step needs its own id, because other steps refer to it.`,
      });
      continue;
    }
    if (raw.config !== undefined && !isRecord(raw.config))
      error({
        code: "invalid_config",
        nodeId: node.id,
        message: `The settings of ${nodeName(node)} are not readable. Open the step and fill it in again.`,
      });
    byId.set(node.id, node);
    nodes.push(node);
  }

  const types = new Map<string, NodeType>();
  for (const node of nodes) {
    const registered = env.nodeType(node.type);
    if (registered) {
      types.set(node.id, registered.value);
      continue;
    }
    const pluginId = node.type.split(".")[0] ?? "";
    const plugin = env.pluginName?.(pluginId);
    error({
      code: "unknown_type",
      nodeId: node.id,
      message: plugin
        ? `${nodeName(node)} needs the ${plugin} plugin, which is switched off in this space. Switch it on in Settings, or remove the step.`
        : `${nodeName(node)} is a step of type "${node.type}", which this space does not have. Remove the step or enable the plugin that provides it.`,
    });
  }
  const named = (id: string) => {
    const node = byId.get(id);
    return node ? nodeName(node, types.get(id)) : `"${id}"`;
  };

  // Connections.
  const edges: GraphEdge[] = [];
  const edgeIds = new Set<string>();
  const pairs = new Set<string>();
  for (const [i, raw] of (graph.edges as unknown[]).entries()) {
    if (!isRecord(raw) || typeof raw.source !== "string" || typeof raw.target !== "string") {
      error({ code: "malformed", message: `Connection ${i + 1} has no start or no end.` });
      continue;
    }
    const edge: GraphEdge = {
      id: typeof raw.id === "string" && raw.id !== "" ? raw.id : `edge_${i + 1}`,
      source: raw.source,
      target: raw.target,
      ...(typeof raw.sourcePort === "string" && raw.sourcePort !== ""
        ? { sourcePort: raw.sourcePort }
        : {}),
    };
    if (edgeIds.has(edge.id))
      error({
        code: "duplicate_id",
        edgeId: edge.id,
        nodeId: edge.source,
        message: `Two connections share the id "${edge.id}".`,
      });
    edgeIds.add(edge.id);
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    if (!source || !target) {
      const missing = !source ? edge.source : edge.target;
      error({
        code: "bad_edge",
        edgeId: edge.id,
        ...(source ? { nodeId: source.id } : target ? { nodeId: target.id } : {}),
        message: `A connection leads ${!source ? "from" : "to"} a step "${missing}" that is not in this automation. Remove the connection.`,
      });
      continue;
    }
    if (source.id === target.id) {
      error({
        code: "cycle",
        edgeId: edge.id,
        nodeId: source.id,
        message: `${named(source.id)} is connected to itself. A step cannot feed itself: automations have no loops.`,
      });
      continue;
    }
    const sourceType = types.get(source.id);
    const port = edge.sourcePort ?? DEFAULT_PORT;
    const ports = sourceType?.ports ?? [DEFAULT_PORT];
    if (sourceType && !ports.includes(port))
      error({
        code: "bad_edge",
        edgeId: edge.id,
        nodeId: source.id,
        message: `A connection leaves ${named(source.id)} through "${port}", but that step only has ${ports.map((p) => `"${p}"`).join(" and ")}. Reconnect it.`,
      });
    const pair = `${source.id}\u0000${port}\u0000${target.id}`;
    if (pairs.has(pair))
      error({
        code: "bad_edge",
        edgeId: edge.id,
        nodeId: source.id,
        message: `${named(source.id)} is connected to ${named(target.id)} twice. Remove one of the two connections.`,
      });
    pairs.add(pair);
    edges.push(edge);
  }
  const clean: AutomationGraph = { nodes, edges };

  // Exactly one trigger, with nothing leading into it.
  const triggers = nodes.filter((n) => types.get(n.id)?.kind === "trigger");
  const unknownCount = nodes.filter((n) => !types.has(n.id)).length;
  if (triggers.length === 0 && unknownCount === 0)
    error({
      code: "no_trigger",
      message:
        nodes.length === 0
          ? "This automation is empty. Start by adding a trigger: a schedule, a manual start or a message."
          : "This automation has no trigger, so nothing would ever start it. Add one: a schedule, a manual start or a message.",
    });
  for (const extra of triggers.slice(1))
    error({
      code: "many_triggers",
      nodeId: extra.id,
      message: `${named(extra.id)} is a second trigger. An automation starts from exactly one trigger (${named(triggers[0]!.id)} here). Remove one, or make a second automation.`,
    });
  for (const trigger of triggers) {
    const incoming = edges.find((e) => e.target === trigger.id);
    if (incoming)
      error({
        code: "trigger_has_input",
        nodeId: trigger.id,
        edgeId: incoming.id,
        message: `${named(trigger.id)} starts the automation, so nothing can lead into it. Remove the connection from ${named(incoming.source)}.`,
      });
  }

  // No loops.
  const cycle = findCycle(clean);
  if (cycle)
    error({
      code: "cycle",
      nodeId: cycle[0]!,
      message: `These steps form a loop: ${cycle.map(named).join(" → ")}. Automations run each step once, so remove one of those connections.`,
    });

  // Everything reachable from the trigger.
  const trigger = triggers[0];
  if (trigger) {
    const reachable = descendantsOf(clean, trigger.id);
    for (const node of nodes) {
      if (node.id === trigger.id || reachable.has(node.id) || triggers.includes(node)) continue;
      error({
        code: "unreachable",
        nodeId: node.id,
        message: `${named(node.id)} is not connected to the trigger, so it would never run. Connect it to an earlier step, or remove it.`,
      });
    }
    if (nodes.length === 1 || !edges.some((e) => e.source === trigger.id))
      issues.push({
        code: "nothing_to_do",
        severity: "warning",
        nodeId: trigger.id,
        message: `Nothing follows ${named(trigger.id)} yet, so a run would do nothing. Connect a step to it.`,
      });
  }

  // Per step: settings, policy, references.
  for (const node of nodes) {
    const type = types.get(node.id);
    if (!type) continue;
    const name = nodeName(node, type);

    const parsed = type.config.safeParse(node.config);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const value = valueAt(node.config, issue.path);
        // A reference is filled in when the run gets there; the result is checked then.
        if (hasTemplate(value)) continue;
        const field = issue.path.map(String).join(".");
        const title = fieldTitle(type, issue.path);
        const empty = value === undefined || value === null || value === "";
        let message: string;
        if (issue.code === "unrecognized_keys")
          message = `${name} has a setting this step does not know: ${(issue as { keys?: string[] }).keys?.map((k) => `"${k}"`).join(", ") ?? "unknown"}. Remove it.`;
        else if (empty && issue.path.length > 0) message = `${name} needs a value for "${title}".`;
        else if (issue.path.length === 0) message = `${name}: ${issue.message}`;
        else message = `${name}: "${title}" is not valid. ${issue.message}`;
        error({
          code: "invalid_config",
          nodeId: node.id,
          ...(field ? { field } : {}),
          message,
        });
      }
    }

    if (node.policy !== undefined) {
      const policy = nodePolicySchema.partial().safeParse(node.policy);
      if (!policy.success)
        error({
          code: "invalid_policy",
          nodeId: node.id,
          message: `${name} has retry settings that are not valid: ${policy.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}. Retries go from 0 to 10.`,
        });
    }

    for (const problem of extrasOf(type).check?.(node.config, env) ?? [])
      error({
        code: "invalid_config",
        nodeId: node.id,
        ...(problem.field ? { field: problem.field } : {}),
        message: `${name}: ${problem.message}`,
      });

    const templates = collectTemplates(node.config);
    if (templates.length === 0) continue;
    if (type.kind === "trigger") {
      error({
        code: "invalid_template",
        nodeId: node.id,
        field: templates[0]!.field.map(String).join("."),
        message: `${name} starts the automation, so there is nothing earlier it could refer to. Remove ${templates[0]!.raw}.`,
      });
      continue;
    }
    const upstream = ancestorsOf(clean, node.id);
    for (const t of templates) {
      const field = t.field.map(String).join(".");
      if (!t.ref) {
        error({
          code: "invalid_template",
          nodeId: node.id,
          field,
          message: `${name}: ${t.raw} is not a reference. ${t.problem ?? ""}`.trim(),
        });
        continue;
      }
      if (t.ref.kind === "trigger" && trigger) {
        const triggerType = types.get(trigger.id);
        const miss = triggerType
          ? missingInSchema(nodeSchemas(triggerType).output, t.ref.path)
          : null;
        if (miss)
          issues.push({
            code: "unknown_field",
            severity: "warning",
            nodeId: node.id,
            field,
            message: `${name} uses ${t.raw}, but ${named(trigger.id)} carries no "${miss.key}". It offers: ${miss.known.join(", ")}.`,
          });
      }
      if (t.ref.kind !== "node") continue;
      const target = byId.get(t.ref.nodeId);
      if (!target) {
        error({
          code: "not_upstream",
          nodeId: node.id,
          field,
          message: `${name} uses ${t.raw}, but there is no step with the id "${t.ref.nodeId}". Steps here: ${nodes.map((n) => n.id).join(", ")}.`,
        });
        continue;
      }
      if (target.id === node.id) {
        error({
          code: "not_upstream",
          nodeId: node.id,
          field,
          message: `${name} uses ${t.raw}, which is its own result. A step can only use results of steps that run before it.`,
        });
        continue;
      }
      if (!upstream.has(target.id)) {
        error({
          code: "not_upstream",
          nodeId: node.id,
          field,
          message: `${name} uses ${t.raw}, but ${named(target.id)} does not run before it. A step can only use results of steps that lead into it: connect ${named(target.id)} so it comes first.`,
        });
        continue;
      }
      const targetType = types.get(target.id);
      const miss = targetType
        ? missingInSchema(outputSchemaOf(target, targetType, env), t.ref.path)
        : null;
      if (miss)
        error({
          code: "unknown_field",
          nodeId: node.id,
          field,
          message: `${name} uses ${t.raw}, but the result of ${named(target.id)} has no "${miss.key}". It offers: ${miss.known.join(", ")}.`,
        });
    }
  }

  return issues;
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
