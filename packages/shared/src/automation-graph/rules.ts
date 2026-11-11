// The graph rules both validators share (H-17): `@polvo/automations` (node types with zod
// schemas) and the web mock (the editor catalog's JSON Schemas). Pure and browser-safe. What
// differs between the two sides comes in through a `FieldFacts` adapter: how a node type is
// found, what its ports and label are, and how its settings and retry policy are checked.
//
// Every message is written for the person drawing the automation and names the step it is
// about. The golden file `apps/web/test/automation-validation.golden.ts` pins the sentences.
import {
  GRAPH_NODE_ID_RE,
  collectTemplates,
  graphAncestors,
  graphCycle,
  graphDescendants,
  hasTemplate,
  type GraphIssue,
  type JsonSchema,
} from "../automations.js";

/** A step as the rules read it. */
export interface RuleNode {
  id: string;
  type: string;
  label?: string;
  config: Record<string, unknown>;
  position: { x: number; y: number };
  policy?: Record<string, unknown>;
}

/** A connection as the rules read it. `id` is always set (`edge_<n>` when it was missing). */
export interface RuleEdge {
  id: string;
  source: string;
  target: string;
  sourcePort?: string;
}

export type FieldPath = (string | number)[];

/** One problem of a step's settings against its type's schema, before it becomes a sentence. */
export type ConfigProblem =
  | { kind: "value"; path: FieldPath; message: string }
  /** Keys the schema does not have. `keys` undefined: the schema did not say which. */
  | { kind: "keys"; path: FieldPath; keys: string[] | undefined };

/** A problem a node type's own save-time check found (`check` of the node's extras). */
export interface FieldProblem {
  field?: string;
  message: string;
}

/**
 * What one side knows about node types and the space (the design's `FieldFacts` adapter). `T` is
 * that side's node type: a kernel `NodeType` or the catalog's `NodeTypeInfo`.
 *
 * The settings check and the retry-policy check stay per side (zod against JSON Schema): the
 * adapter answers their problems and the rules turn them into the shared sentences.
 */
export interface FieldFacts<T> {
  limits: { nodes: number; edges: number };
  defaultPort: string;
  /** The registered type, or undefined when the space does not have it. */
  nodeType(type: string): T | undefined;
  kind(type: T): string;
  label(type: T): string;
  /** Undefined: only the default port. */
  ports(type: T): readonly string[] | undefined;
  /** Display name of a plugin that exists but is switched off. */
  pluginName?(pluginId: string): string | undefined;
  /** The settings against the type's schema, in schema order. */
  configProblems(type: T, config: Record<string, unknown>): ConfigProblem[];
  /** The title a field has in the editor form, else the field path. */
  fieldTitle(type: T, path: FieldPath): string;
  /** Why a policy is not valid, one `key: reason` per problem. Empty when it is. */
  policyProblems(policy: Record<string, unknown>): string[];
  /** The type's own save-time checks. */
  extraChecks(node: RuleNode, type: T): FieldProblem[];
  /** What a trigger of this type carries. */
  triggerOutput(type: T): JsonSchema;
  /** What one step answers: its type's output, or what its settings make of it. */
  resultSchema(node: RuleNode, type: T): JsonSchema;
}

type Issue = Omit<GraphIssue, "severity">;

/** What every rule reads: the parsed graph, the known types, and where issues go. */
export interface RuleContext<T> {
  facts: FieldFacts<T>;
  issues: GraphIssue[];
  nodes: RuleNode[];
  edges: RuleEdge[];
  byId: Map<string, RuleNode>;
  /** By node id; a node of an unknown type has none. */
  types: Map<string, T>;
  triggers: RuleNode[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const error = <T>(c: RuleContext<T>, issue: Issue): void =>
  void c.issues.push({ severity: "error", ...issue });
const warn = <T>(c: RuleContext<T>, issue: Issue): void =>
  void c.issues.push({ severity: "warning", ...issue });

/** How a step is called in a message: its label, else its type's label, else its id. */
export function nodeName(node: { id: string; label?: string }, typeLabel?: string): string {
  const label = node.label?.trim() || typeLabel;
  return label ? `"${label}"` : `"${node.id}"`;
}

function named<T>(c: RuleContext<T>, id: string): string {
  const node = c.byId.get(id);
  const type = c.types.get(id);
  return node ? nodeName(node, type === undefined ? undefined : c.facts.label(type)) : `"${id}"`;
}

function valueAt(config: unknown, field: readonly PropertyKey[]): unknown {
  let cur = config;
  for (const key of field) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<PropertyKey, unknown>)[key];
  }
  return cur;
}

interface Schema {
  type?: unknown;
  properties?: Record<string, Schema>;
  additionalProperties?: unknown;
  items?: Schema;
}

/**
 * Where a path stops existing in a closed output schema, or null when it can exist. Only strict
 * objects are closed; anything open (a tool's free-form output) accepts every path.
 */
export function missingInSchema(
  schema: JsonSchema,
  path: string[],
): { key: string; known: string[] } | null {
  let cur: Schema | undefined = schema;
  for (const key of path) {
    if (!cur) return null;
    if (cur.type === "array" && /^\d+$/.test(key)) {
      cur = cur.items;
      continue;
    }
    if (cur.type !== "object" || !cur.properties) return null;
    const next: Schema | undefined = cur.properties[key];
    if (!next) {
      if (cur.additionalProperties !== false) return null;
      return { key, known: Object.keys(cur.properties) };
    }
    cur = next;
  }
  return null;
}

// ---------- reading the graph ----------

function readNodes<T>(c: RuleContext<T>, raws: unknown[]): void {
  for (const [i, raw] of raws.entries()) {
    if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.type !== "string") {
      error(c, { code: "malformed", message: `Step ${i + 1} has no id or no type.` });
      continue;
    }
    const node: RuleNode = {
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
      error(c, {
        code: "invalid_id",
        nodeId: node.id,
        message: `The step id "${node.id}" is not valid. Use lowercase letters, digits and underscores, starting with a letter and at most 32 characters (for example "collect").`,
      });
    if (c.byId.has(node.id)) {
      error(c, {
        code: "duplicate_id",
        nodeId: node.id,
        message: `Two steps share the id "${node.id}". Every step needs its own id, because other steps refer to it.`,
      });
      continue;
    }
    if (raw.config !== undefined && !isRecord(raw.config))
      error(c, {
        code: "invalid_config",
        nodeId: node.id,
        message: `The settings of ${nodeName(node)} are not readable. Open the step and fill it in again.`,
      });
    c.byId.set(node.id, node);
    c.nodes.push(node);
  }
}

function readTypes<T>(c: RuleContext<T>): void {
  for (const node of c.nodes) {
    const type = c.facts.nodeType(node.type);
    if (type !== undefined) {
      c.types.set(node.id, type);
      continue;
    }
    const plugin = c.facts.pluginName?.(node.type.split(".")[0] ?? "");
    error(c, {
      code: "unknown_type",
      nodeId: node.id,
      message: plugin
        ? `${nodeName(node)} needs the ${plugin} plugin, which is switched off in this space. Switch it on in Settings, or remove the step.`
        : `${nodeName(node)} is a step of type "${node.type}", which this space does not have. Remove the step or enable the plugin that provides it.`,
    });
  }
}

const readEdge = (raw: Record<string, unknown>, i: number): RuleEdge => ({
  id: typeof raw.id === "string" && raw.id !== "" ? raw.id : `edge_${i + 1}`,
  source: raw.source as string,
  target: raw.target as string,
  ...(typeof raw.sourcePort === "string" && raw.sourcePort !== ""
    ? { sourcePort: raw.sourcePort }
    : {}),
});

/** One connection's checks. True when it joins the clean graph. */
function checkEdge<T>(
  c: RuleContext<T>,
  edge: RuleEdge,
  seen: { ids: Set<string>; pairs: Set<string> },
): boolean {
  if (seen.ids.has(edge.id))
    error(c, {
      code: "duplicate_id",
      edgeId: edge.id,
      nodeId: edge.source,
      message: `Two connections share the id "${edge.id}".`,
    });
  seen.ids.add(edge.id);
  const source = c.byId.get(edge.source);
  const target = c.byId.get(edge.target);
  if (!source || !target) {
    const missing = !source ? edge.source : edge.target;
    error(c, {
      code: "bad_edge",
      edgeId: edge.id,
      ...(source ? { nodeId: source.id } : target ? { nodeId: target.id } : {}),
      message: `A connection leads ${!source ? "from" : "to"} a step "${missing}" that is not in this automation. Remove the connection.`,
    });
    return false;
  }
  if (source.id === target.id) {
    error(c, {
      code: "cycle",
      edgeId: edge.id,
      nodeId: source.id,
      message: `${named(c, source.id)} is connected to itself. A step cannot feed itself: automations have no loops.`,
    });
    return false;
  }
  const sourceType = c.types.get(source.id);
  const port = edge.sourcePort ?? c.facts.defaultPort;
  const ports = (sourceType !== undefined ? c.facts.ports(sourceType) : undefined) ?? [
    c.facts.defaultPort,
  ];
  if (sourceType !== undefined && !ports.includes(port))
    error(c, {
      code: "bad_edge",
      edgeId: edge.id,
      nodeId: source.id,
      message: `A connection leaves ${named(c, source.id)} through "${port}", but that step only has ${ports.map((p) => `"${p}"`).join(" and ")}. Reconnect it.`,
    });
  const pair = `${source.id}\u0000${port}\u0000${target.id}`;
  if (seen.pairs.has(pair))
    error(c, {
      code: "bad_edge",
      edgeId: edge.id,
      nodeId: source.id,
      message: `${named(c, source.id)} is connected to ${named(c, target.id)} twice. Remove one of the two connections.`,
    });
  seen.pairs.add(pair);
  return true;
}

function readEdges<T>(c: RuleContext<T>, raws: unknown[]): void {
  const seen = { ids: new Set<string>(), pairs: new Set<string>() };
  for (const [i, raw] of raws.entries()) {
    if (!isRecord(raw) || typeof raw.source !== "string" || typeof raw.target !== "string") {
      error(c, { code: "malformed", message: `Connection ${i + 1} has no start or no end.` });
      continue;
    }
    const edge = readEdge(raw, i);
    if (checkEdge(c, edge, seen)) c.edges.push(edge);
  }
}

// ---------- rules of the whole graph ----------

type GraphRule = <T>(c: RuleContext<T>) => void;

/** Exactly one trigger, with nothing leading into it. */
const triggerRule: GraphRule = (c) => {
  const unknownCount = c.nodes.filter((n) => !c.types.has(n.id)).length;
  if (c.triggers.length === 0 && unknownCount === 0)
    error(c, {
      code: "no_trigger",
      message:
        c.nodes.length === 0
          ? "This automation is empty. Start by adding a trigger: a schedule, a manual start or a message."
          : "This automation has no trigger, so nothing would ever start it. Add one: a schedule, a manual start or a message.",
    });
  for (const extra of c.triggers.slice(1))
    error(c, {
      code: "many_triggers",
      nodeId: extra.id,
      message: `${named(c, extra.id)} is a second trigger. An automation starts from exactly one trigger (${named(c, c.triggers[0]!.id)} here). Remove one, or make a second automation.`,
    });
  for (const trigger of c.triggers) {
    const incoming = c.edges.find((e) => e.target === trigger.id);
    if (incoming)
      error(c, {
        code: "trigger_has_input",
        nodeId: trigger.id,
        edgeId: incoming.id,
        message: `${named(c, trigger.id)} starts the automation, so nothing can lead into it. Remove the connection from ${named(c, incoming.source)}.`,
      });
  }
};

/** No loops. */
const cycleRule: GraphRule = (c) => {
  const cycle = graphCycle(c);
  if (cycle)
    error(c, {
      code: "cycle",
      nodeId: cycle[0]!,
      message: `These steps form a loop: ${cycle.map((id) => named(c, id)).join(" → ")}. Automations run each step once, so remove one of those connections.`,
    });
};

/** Everything reachable from the trigger, and something after it. */
const reachRule: GraphRule = (c) => {
  const trigger = c.triggers[0];
  if (!trigger) return;
  const reachable = graphDescendants(c, trigger.id);
  for (const node of c.nodes) {
    if (node.id === trigger.id || reachable.has(node.id) || c.triggers.includes(node)) continue;
    error(c, {
      code: "unreachable",
      nodeId: node.id,
      message: `${named(c, node.id)} is not connected to the trigger, so it would never run. Connect it to an earlier step, or remove it.`,
    });
  }
  if (c.nodes.length === 1 || !c.edges.some((e) => e.source === trigger.id))
    warn(c, {
      code: "nothing_to_do",
      nodeId: trigger.id,
      message: `Nothing follows ${named(c, trigger.id)} yet, so a run would do nothing. Connect a step to it.`,
    });
};

/** The rules of the whole graph, in the order their issues are listed. */
export const GRAPH_RULES: readonly (readonly [string, GraphRule])[] = [
  ["trigger", triggerRule],
  ["cycle", cycleRule],
  ["reach", reachRule],
];

// ---------- rules of one step ----------

/** One step of a known type. `name` is how messages call it. */
export interface StepAt<T> {
  node: RuleNode;
  type: T;
  name: string;
}

type NodeRule = <T>(c: RuleContext<T>, s: StepAt<T>) => void;

function configMessage<T>(c: RuleContext<T>, s: StepAt<T>, p: ConfigProblem): string {
  if (p.kind === "keys")
    return `${s.name} has a setting this step does not know: ${p.keys?.map((k) => `"${k}"`).join(", ") ?? "unknown"}. Remove it.`;
  const value = valueAt(s.node.config, p.path);
  const empty = value === undefined || value === null || value === "";
  if (empty && p.path.length > 0)
    return `${s.name} needs a value for "${c.facts.fieldTitle(s.type, p.path)}".`;
  if (p.path.length === 0) return `${s.name}: ${p.message}`;
  return `${s.name}: "${c.facts.fieldTitle(s.type, p.path)}" is not valid. ${p.message}`;
}

/** The settings against the type's schema. A reference is checked when the run fills it in. */
const configRule: NodeRule = (c, s) => {
  for (const p of c.facts.configProblems(s.type, s.node.config)) {
    if (hasTemplate(valueAt(s.node.config, p.path))) continue;
    const field = p.path.map(String).join(".");
    error(c, {
      code: "invalid_config",
      nodeId: s.node.id,
      ...(field ? { field } : {}),
      message: configMessage(c, s, p),
    });
  }
};

const policyRule: NodeRule = (c, s) => {
  if (s.node.policy === undefined) return;
  const bad = c.facts.policyProblems(s.node.policy);
  if (bad.length > 0)
    error(c, {
      code: "invalid_policy",
      nodeId: s.node.id,
      message: `${s.name} has retry settings that are not valid: ${bad.join("; ")}. Retries go from 0 to 10.`,
    });
};

const extrasRule: NodeRule = (c, s) => {
  for (const problem of c.facts.extraChecks(s.node, s.type))
    error(c, {
      code: "invalid_config",
      nodeId: s.node.id,
      ...(problem.field ? { field: problem.field } : {}),
      message: `${s.name}: ${problem.message}`,
    });
};

type Template = ReturnType<typeof collectTemplates>[number];

/** A reference to the trigger names a field it carries (a warning: payloads can vary). */
function triggerRef<T>(c: RuleContext<T>, s: StepAt<T>, t: Template, path: string[]): void {
  const trigger = c.triggers[0];
  if (!trigger) return;
  const triggerType = c.types.get(trigger.id);
  const miss =
    triggerType !== undefined ? missingInSchema(c.facts.triggerOutput(triggerType), path) : null;
  if (miss)
    warn(c, {
      code: "unknown_field",
      nodeId: s.node.id,
      field: t.field.map(String).join("."),
      message: `${s.name} uses ${t.raw}, but ${named(c, trigger.id)} carries no "${miss.key}". It offers: ${miss.known.join(", ")}.`,
    });
}

/** A reference to a step's result: that step exists, runs before this one, and has the field. */
function nodeRef<T>(
  c: RuleContext<T>,
  s: StepAt<T>,
  t: Template,
  ref: { nodeId: string; path: string[] },
  upstream: Set<string>,
): void {
  const field = t.field.map(String).join(".");
  const at = { code: "not_upstream" as const, nodeId: s.node.id, field };
  const target = c.byId.get(ref.nodeId);
  if (!target)
    return error(c, {
      ...at,
      message: `${s.name} uses ${t.raw}, but there is no step with the id "${ref.nodeId}". Steps here: ${c.nodes.map((n) => n.id).join(", ")}.`,
    });
  if (target.id === s.node.id)
    return error(c, {
      ...at,
      message: `${s.name} uses ${t.raw}, which is its own result. A step can only use results of steps that run before it.`,
    });
  if (!upstream.has(target.id))
    return error(c, {
      ...at,
      message: `${s.name} uses ${t.raw}, but ${named(c, target.id)} does not run before it. A step can only use results of steps that lead into it: connect ${named(c, target.id)} so it comes first.`,
    });
  const targetType = c.types.get(target.id);
  const miss =
    targetType !== undefined
      ? missingInSchema(c.facts.resultSchema(target, targetType), ref.path)
      : null;
  if (miss)
    error(c, {
      code: "unknown_field",
      nodeId: s.node.id,
      field,
      message: `${s.name} uses ${t.raw}, but the result of ${named(c, target.id)} has no "${miss.key}". It offers: ${miss.known.join(", ")}.`,
    });
}

/** Every `{{ }}` in the settings is a reference to something that will exist. */
const templateRule: NodeRule = (c, s) => {
  const templates = collectTemplates(s.node.config);
  if (templates.length === 0) return;
  if (c.facts.kind(s.type) === "trigger")
    return error(c, {
      code: "invalid_template",
      nodeId: s.node.id,
      field: templates[0]!.field.map(String).join("."),
      message: `${s.name} starts the automation, so there is nothing earlier it could refer to. Remove ${templates[0]!.raw}.`,
    });
  const upstream = graphAncestors(c, s.node.id);
  for (const t of templates) {
    if (!t.ref) {
      error(c, {
        code: "invalid_template",
        nodeId: s.node.id,
        field: t.field.map(String).join("."),
        message: `${s.name}: ${t.raw} is not a reference. ${t.problem ?? ""}`.trim(),
      });
      continue;
    }
    if (t.ref.kind === "trigger") triggerRef(c, s, t, t.ref.path);
    if (t.ref.kind === "node") nodeRef(c, s, t, t.ref, upstream);
  }
};

/** The rules of one step, in the order their issues are listed. */
export const NODE_RULES: readonly (readonly [string, NodeRule])[] = [
  ["config", configRule],
  ["policy", policyRule],
  ["extras", extrasRule],
  ["templates", templateRule],
];

// ---------- the whole check ----------

/**
 * Every problem of a graph. An empty list (or warnings only) means it can run. `graph` is
 * unknown on purpose: this is the first thing that looks at what the editor sent.
 */
export function runGraphRules<T>(graph: unknown, facts: FieldFacts<T>): GraphIssue[] {
  const c: RuleContext<T> = {
    facts,
    issues: [],
    nodes: [],
    edges: [],
    byId: new Map(),
    types: new Map(),
    triggers: [],
  };
  if (!isRecord(graph) || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    error(c, {
      code: "malformed",
      message:
        "This automation has no steps and connections to read. Open it in the editor and save it again.",
    });
    return c.issues;
  }
  if (graph.nodes.length > facts.limits.nodes)
    error(c, {
      code: "too_large",
      message: `An automation holds at most ${facts.limits.nodes} steps; this one has ${graph.nodes.length}.`,
    });
  if (graph.edges.length > facts.limits.edges)
    error(c, {
      code: "too_large",
      message: `An automation holds at most ${facts.limits.edges} connections; this one has ${graph.edges.length}.`,
    });

  readNodes(c, graph.nodes as unknown[]);
  readTypes(c);
  readEdges(c, graph.edges as unknown[]);
  c.triggers = c.nodes.filter((n) => {
    const type = c.types.get(n.id);
    return type !== undefined && facts.kind(type) === "trigger";
  });

  for (const [, rule] of GRAPH_RULES) rule(c);
  for (const node of c.nodes) {
    const type = c.types.get(node.id);
    if (type === undefined) continue;
    const step: StepAt<T> = { node, type, name: nodeName(node, facts.label(type)) };
    for (const [, rule] of NODE_RULES) rule(c, step);
  }
  return c.issues;
}

/** True when the graph has no error (warnings do not count). */
export const isRunnable = (issues: readonly Pick<GraphIssue, "severity">[]): boolean =>
  !issues.some((i) => i.severity === "error");
