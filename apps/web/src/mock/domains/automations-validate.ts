// The mock's `validateGraph`. The graph rules are shared with `packages/automations` through
// `@polvo/shared/automation-graph` (H-17); this file is the mock's adapter to them, which reads
// the editor catalog's JSON Schemas instead of zod. Same codes, same fields, same sentences; the
// test `automation-validate.test.ts` checks it against what the real validator answers.
//
// Two checks stay on this side, because they read the schema itself: the settings check (a JSON
// Schema checker for the subset zod writes) and the retry-policy check. The real side does both
// with zod; the shared rules turn either side's problems into the same sentences.
import {
  MAIN_AGENT_REF,
  SCHEDULE_HELP,
  hasTemplate,
  isSchedule,
  type EditorCatalog,
  type GraphIssue,
  type JsonSchema,
  type NodeTypeInfo,
  type ToolInfo,
} from "@polvo/shared";
import {
  isRunnable as sharedIsRunnable,
  nodeName as sharedNodeName,
  runGraphRules,
  type FieldFacts,
  type FieldProblem,
  type RuleNode,
} from "@polvo/shared/automation-graph";

export interface ValidationEnv {
  catalog: EditorCatalog;
  /** Display name of a plugin that exists but is switched off. */
  pluginName?: (pluginId: string) => string | undefined;
  agentExists?: (agentId: string) => boolean;
  workspaceExists?: (workspaceId: string) => boolean;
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
  return sharedNodeName(node, type?.label);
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

// ---------- the extras' save-time checks (`check` of each core node) ----------

const NEEDS_RIGHT = ["eq", "ne", "contains", "gt", "lt"];

function extraChecks(node: RuleNode, env: ValidationEnv): FieldProblem[] {
  const c = node.config;
  switch (node.type) {
    case "core.prompt_agent": {
      const problems: FieldProblem[] = [];
      const agentId = c.agentId;
      if (
        typeof agentId === "string" &&
        agentId !== "" &&
        agentId !== MAIN_AGENT_REF &&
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
      if (c.thread === "chat" && (typeof c.threadId !== "string" || c.threadId === ""))
        problems.push({ field: "threadId", message: "Pick the chat this step posts in." });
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

/** The catalog as the shared graph rules read it (the JSON-Schema `FieldFacts` adapter). */
function catalogFacts(env: ValidationEnv): FieldFacts<NodeTypeInfo> {
  const { catalog } = env;
  return {
    limits: LIMITS,
    defaultPort: catalog.defaultPort,
    nodeType: (t) => catalog.nodeTypes.find((n) => n.type === t),
    kind: (type) => type.kind,
    label: (type) => type.label,
    ports: (type) => type.ports,
    ...(env.pluginName ? { pluginName: env.pluginName } : {}),
    configProblems: (type, config) =>
      schemaProblems(type.configSchema, config).map((p) =>
        p.kind === "keys"
          ? { kind: "keys", path: p.path, keys: p.keys }
          : { kind: "value", path: p.path, message: p.message },
      ),
    fieldTitle: (type, path) => fieldTitle(type.configSchema, path),
    policyProblems: (policy) =>
      Object.entries(policy)
        .map(([k, v]) => {
          const check = POLICY_KEYS[k];
          const why = check ? check(v) : "not a setting";
          return why ? `${k}: ${why}` : null;
        })
        .filter((x): x is string => x !== null),
    extraChecks: (node) => extraChecks(node, env),
    triggerOutput: (type) => type.outputSchema,
    resultSchema: (node, type) => outputSchemaOf(node, type, catalog.tools),
  };
}

/** Every problem of a graph. Empty (or warnings only) means it can run. */
export function validateGraph(graph: unknown, env: ValidationEnv): GraphIssue[] {
  return runGraphRules(graph, catalogFacts(env));
}

export const isRunnable = (issues: GraphIssue[]): boolean => sharedIsRunnable(issues);
