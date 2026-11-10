// The mock's `validateGraph`: a port of `packages/automations/src/graph/validate.ts` that reads
// the editor catalog's JSON Schemas instead of zod. Same codes, same fields, same sentences; the
// test `automation-validate.test.ts` checks it against what the real validator answers.
import {
  GRAPH_NODE_ID_RE,
  SCHEDULE_HELP,
  collectTemplates,
  graphAncestors,
  graphCycle,
  graphDescendants,
  hasTemplate,
  isSchedule,
  type EditorCatalog,
  type GraphIssue,
  type JsonSchema,
  type NodeTypeInfo,
  type ToolInfo,
} from "@polvo/shared";

export interface ValidationEnv {
  catalog: EditorCatalog;
  /** Display name of a plugin that exists but is switched off. */
  pluginName?: (pluginId: string) => string | undefined;
  agentExists?: (agentId: string) => boolean;
  workspaceExists?: (workspaceId: string) => boolean;
}

interface Node {
  id: string;
  type: string;
  label?: string;
  config: Record<string, unknown>;
  policy?: Record<string, unknown>;
}
interface Edge {
  id: string;
  source: string;
  target: string;
  sourcePort?: string;
}

const LIMITS = { nodes: 100, edges: 200 };
const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

interface Schema {
  type?: string | string[];
  title?: string;
  description?: string;
  widget?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  enum?: unknown[];
  anyOf?: Schema[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
}

/** How a step is called in a message: its label, else its type's label, else its id. */
export function nodeName(node: { id: string; label?: string }, type?: { label: string }): string {
  const label = node.label?.trim() || type?.label;
  return label ? `"${label}"` : `"${node.id}"`;
}

function valueAt(config: unknown, field: readonly (string | number)[]): unknown {
  let cur = config;
  for (const key of field) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string | number, unknown>)[key];
  }
  return cur;
}

// ---------- JSON Schema check, the subset zod writes for step settings ----------

type Problem =
  | { kind: "value"; path: (string | number)[]; message: string; empty?: boolean }
  | { kind: "keys"; path: (string | number)[]; keys: string[] };

const typeName = (v: unknown): string =>
  v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "number" ? "number" : typeof v;

function typeOk(type: string, v: unknown): boolean {
  switch (type) {
    case "string":
      return typeof v === "string";
    case "number":
      return typeof v === "number" && Number.isFinite(v);
    case "integer":
      return typeof v === "number" && Number.isInteger(v);
    case "boolean":
      return typeof v === "boolean";
    case "object":
      return isRecord(v);
    case "array":
      return Array.isArray(v);
    case "null":
      return v === null;
    default:
      return true;
  }
}

function checkValue(schema: Schema, value: unknown, path: (string | number)[], out: Problem[]) {
  if (schema.anyOf) {
    const fits = schema.anyOf.some((s) => {
      const p: Problem[] = [];
      checkValue(s, value, path, p);
      return p.length === 0;
    });
    if (!fits) out.push({ kind: "value", path, message: "Invalid input" });
    return;
  }
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type && !typeOk(type, value)) {
    out.push({
      kind: "value",
      path,
      message: `Invalid input: expected ${type}, received ${typeName(value)}`,
    });
    return;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    out.push({
      kind: "value",
      path,
      message: `Invalid option: expected one of ${schema.enum.map((e) => JSON.stringify(e)).join("|")}`,
    });
    return;
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength)
      out.push({
        kind: "value",
        path,
        message: `Too small: expected string to have >=${schema.minLength} characters`,
      });
    else if (schema.maxLength !== undefined && value.length > schema.maxLength)
      out.push({
        kind: "value",
        path,
        message: `Too big: expected string to have <=${schema.maxLength} characters`,
      });
    else if (schema.pattern && !new RegExp(schema.pattern).test(value))
      out.push({
        kind: "value",
        path,
        message: `Invalid string: must match pattern /${schema.pattern}/`,
      });
    else if (schema.widget === "schedule" && !isSchedule(value.trim()))
      out.push({ kind: "value", path, message: SCHEDULE_HELP });
    return;
  }
  if (typeof value === "number") {
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum)
      out.push({
        kind: "value",
        path,
        message: `Too small: expected number to be >${schema.exclusiveMinimum}`,
      });
    else if (schema.minimum !== undefined && value < schema.minimum)
      out.push({
        kind: "value",
        path,
        message: `Too small: expected number to be >=${schema.minimum}`,
      });
    else if (schema.maximum !== undefined && value > schema.maximum)
      out.push({
        kind: "value",
        path,
        message: `Too big: expected number to be <=${schema.maximum}`,
      });
    return;
  }
  if (isRecord(value) && (schema.properties || schema.required)) {
    const props = schema.properties ?? {};
    for (const [key, child] of Object.entries(props)) {
      const v = value[key];
      if (v === undefined) {
        if (schema.required?.includes(key))
          out.push({
            kind: "value",
            path: [...path, key],
            message: `Invalid input: expected ${String(child.type ?? "value")}, received undefined`,
            empty: true,
          });
        continue;
      }
      checkValue(child, v, [...path, key], out);
    }
    if (schema.additionalProperties === false) {
      const extra = Object.keys(value).filter((k) => !(k in props));
      if (extra.length > 0) out.push({ kind: "keys", path, keys: extra });
    }
  }
}

/** The problems of a value against a JSON Schema, in schema order (like zod's issues). */
export function schemaProblems(schema: JsonSchema, value: unknown): Problem[] {
  const out: Problem[] = [];
  checkValue(schema, value, [], out);
  return out;
}

function fieldTitle(schema: JsonSchema, path: readonly (string | number)[]): string {
  let s: Schema | undefined = schema;
  for (const key of path) s = s?.properties?.[String(key)];
  return s?.title ?? path.map(String).join(".");
}

function missingInSchema(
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

// ---------- the extras' save-time checks (`check` of each core node) ----------

interface FieldProblem {
  field?: string;
  message: string;
}

const NEEDS_RIGHT = ["eq", "ne", "contains", "gt", "lt"];

function extraChecks(node: Node, env: ValidationEnv): FieldProblem[] {
  const c = node.config;
  switch (node.type) {
    case "core.prompt_agent": {
      const problems: FieldProblem[] = [];
      const agentId = c.agentId;
      if (
        typeof agentId === "string" &&
        agentId !== "" &&
        !hasTemplate(agentId) &&
        env.agentExists &&
        !env.agentExists(agentId)
      )
        problems.push({
          field: "agentId",
          message: "The agent it should ask no longer exists. Pick another agent.",
        });
      const workspaceId = c.workspaceId;
      if (
        typeof workspaceId === "string" &&
        !hasTemplate(workspaceId) &&
        env.workspaceExists &&
        !env.workspaceExists(workspaceId)
      )
        problems.push({
          field: "workspaceId",
          message: "The workspace it should work in no longer exists. Pick another one.",
        });
      return problems;
    }
    case "core.call_tool": {
      const name = c.tool;
      if (typeof name !== "string" || name === "") return [];
      const tool = env.catalog.tools.find((t) => t.name === name);
      if (!tool)
        return [
          {
            field: "tool",
            message: `The tool "${name}" is not available in this space. Its plugin may be switched off. Pick another tool or enable the plugin.`,
          },
        ];
      const input = isRecord(c.input) ? c.input : {};
      const problems: FieldProblem[] = [];
      for (const p of schemaProblems(tool.inputSchema, input)) {
        if (p.kind === "keys") {
          problems.push({
            field: "input",
            message: `"input" is not valid for the tool "${tool.title}". Unrecognized key${p.keys.length > 1 ? "s" : ""}: ${p.keys.map((k) => `"${k}"`).join(", ")}`,
          });
          continue;
        }
        const value = valueAt(input, p.path);
        if (hasTemplate(value)) continue;
        const path = p.path.map(String).join(".");
        problems.push({
          field: path ? `input.${path}` : "input",
          message:
            value === undefined || value === ""
              ? `The tool "${tool.title}" needs a value for "${path || "input"}".`
              : `"${path || "input"}" is not valid for the tool "${tool.title}". ${p.message}`,
        });
      }
      return problems;
    }
    case "core.branch": {
      const op = c.op;
      if (
        typeof op === "string" &&
        NEEDS_RIGHT.includes(op) &&
        (c.right === undefined || c.right === "")
      )
        return [
          { field: "right", message: `The condition "${op}" needs a value to compare with.` },
        ];
      return [];
    }
    default:
      return [];
  }
}

/** The output schema of one step: its type's, or (Call a tool) the chosen tool's. */
export function outputSchemaOf(
  node: { type: string; config: Record<string, unknown> },
  type: NodeTypeInfo,
  tools: ToolInfo[],
): JsonSchema {
  if (node.type === "core.call_tool") {
    const tool = tools.find((t) => t.name === node.config.tool);
    if (tool) return tool.outputSchema;
  }
  return type.outputSchema;
}

const POLICY_KEYS: Record<string, (v: unknown) => string | null> = {
  retries: (v) =>
    typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 10 ? null : "between 0 and 10",
  backoffMs: (v) =>
    typeof v === "number" && Number.isInteger(v) && v >= 0 ? null : "a whole number, 0 or more",
  timeoutMs: (v) =>
    typeof v === "number" && Number.isInteger(v) && v > 0 ? null : "a whole number above 0",
  onFailure: (v) => (v === "stop" || v === "continue" ? null : 'expected "stop" or "continue"'),
};

// ---------- validation ----------

/** Every problem of a graph. Empty (or warnings only) means it can run. */
export function validateGraph(graph: unknown, env: ValidationEnv): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const error = (issue: Omit<GraphIssue, "severity">) =>
    void issues.push({ severity: "error", ...issue });
  const typeInfo = (t: string) => env.catalog.nodeTypes.find((n) => n.type === t);

  if (!isRecord(graph) || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    error({
      code: "malformed",
      message:
        "This automation has no steps and connections to read. Open it in the editor and save it again.",
    });
    return issues;
  }
  if (graph.nodes.length > LIMITS.nodes)
    error({
      code: "too_large",
      message: `An automation holds at most ${LIMITS.nodes} steps; this one has ${graph.nodes.length}.`,
    });
  if (graph.edges.length > LIMITS.edges)
    error({
      code: "too_large",
      message: `An automation holds at most ${LIMITS.edges} connections; this one has ${graph.edges.length}.`,
    });

  const nodes: Node[] = [];
  const byId = new Map<string, Node>();
  for (const [i, raw] of (graph.nodes as unknown[]).entries()) {
    if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.type !== "string") {
      error({ code: "malformed", message: `Step ${i + 1} has no id or no type.` });
      continue;
    }
    const node: Node = {
      id: raw.id,
      type: raw.type,
      ...(typeof raw.label === "string" ? { label: raw.label } : {}),
      config: isRecord(raw.config) ? raw.config : {},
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

  const types = new Map<string, NodeTypeInfo>();
  for (const node of nodes) {
    const info = typeInfo(node.type);
    if (info) {
      types.set(node.id, info);
      continue;
    }
    const plugin = env.pluginName?.(node.type.split(".")[0] ?? "");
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

  const edges: Edge[] = [];
  const edgeIds = new Set<string>();
  const pairs = new Set<string>();
  for (const [i, raw] of (graph.edges as unknown[]).entries()) {
    if (!isRecord(raw) || typeof raw.source !== "string" || typeof raw.target !== "string") {
      error({ code: "malformed", message: `Connection ${i + 1} has no start or no end.` });
      continue;
    }
    const edge: Edge = {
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
    const port = edge.sourcePort ?? env.catalog.defaultPort;
    const ports = sourceType?.ports ?? [env.catalog.defaultPort];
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
  const clean = { nodes, edges };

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

  const cycle = graphCycle(clean);
  if (cycle)
    error({
      code: "cycle",
      nodeId: cycle[0]!,
      message: `These steps form a loop: ${cycle.map(named).join(" → ")}. Automations run each step once, so remove one of those connections.`,
    });

  const trigger = triggers[0];
  if (trigger) {
    const reachable = graphDescendants(clean, trigger.id);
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

  for (const node of nodes) {
    const type = types.get(node.id);
    if (!type) continue;
    const name = nodeName(node, type);

    for (const p of schemaProblems(type.configSchema, node.config)) {
      if (p.kind === "keys") {
        error({
          code: "invalid_config",
          nodeId: node.id,
          ...(p.path.length > 0 ? { field: p.path.join(".") } : {}),
          message: `${name} has a setting this step does not know: ${p.keys.map((k) => `"${k}"`).join(", ")}. Remove it.`,
        });
        continue;
      }
      const value = valueAt(node.config, p.path);
      if (hasTemplate(value)) continue;
      const field = p.path.map(String).join(".");
      const title = fieldTitle(type.configSchema, p.path);
      const empty = value === undefined || value === null || value === "";
      const message =
        empty && p.path.length > 0
          ? `${name} needs a value for "${title}".`
          : p.path.length === 0
            ? `${name}: ${p.message}`
            : `${name}: "${title}" is not valid. ${p.message}`;
      error({ code: "invalid_config", nodeId: node.id, ...(field ? { field } : {}), message });
    }

    if (node.policy !== undefined) {
      const bad = Object.entries(node.policy)
        .map(([k, v]) => {
          const check = POLICY_KEYS[k];
          const why = check ? check(v) : "not a setting";
          return why ? `${k}: ${why}` : null;
        })
        .filter((x): x is string => x !== null);
      if (bad.length > 0)
        error({
          code: "invalid_policy",
          nodeId: node.id,
          message: `${name} has retry settings that are not valid: ${bad.join("; ")}. Retries go from 0 to 10.`,
        });
    }

    for (const problem of extraChecks(node, env))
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
    const upstream = graphAncestors(clean, node.id);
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
        const miss = triggerType ? missingInSchema(triggerType.outputSchema, t.ref.path) : null;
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
        ? missingInSchema(outputSchemaOf(target, targetType, env.catalog.tools), t.ref.path)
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

export const isRunnable = (issues: GraphIssue[]): boolean =>
  !issues.some((i) => i.severity === "error");
