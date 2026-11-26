// The node-type catalog the automation editor renders (architecture 9.2:
// `GET /api/automations/node-types`). Plain JSON: the web app gets no code from the server.
import {
  DEFAULT_NODE_POLICY,
  DEFAULT_PORT,
  GRAPH_LIMITS,
  type NodePolicy,
  type NodeType,
  type Registered,
  type ToolDef,
  type ToolEffect,
} from "@polvo/kernel";
import { z } from "zod";

import { nodeSchemas } from "./graph/validate.js";
import { BRANCH_OPS } from "./nodes/actions.js";
import { extrasOf, type SpaceLookup } from "./nodes/extras.js";

/** JSON Schema (draft 2020-12) as `z.toJSONSchema` writes it, plus this package's field hints. */
export type JsonSchema = Record<string, unknown>;

export interface OutputField {
  /** Dotted path under the node's output: `text`, `counts.items`. */
  path: string;
  /** JSON type: string, number, integer, boolean, object, array, or `any`. */
  type: string;
  description?: string;
}

export interface NodeTypeInfo {
  /** `core.prompt_agent`. What goes in `GraphNode.type`. */
  type: string;
  kind: "trigger" | "action";
  /** `core` for the app's own nodes. */
  pluginId: string;
  pluginName: string;
  label: string;
  description: string;
  /** Where it sits in the palette. */
  category: "trigger" | "agent" | "tool" | "logic" | "message";
  /** Output handles, in drawing order. `["out"]` unless the node branches. */
  ports: string[];
  /** The defaults a node of this type runs with; `GraphNode.policy` overrides per node. */
  policy: NodePolicy;
  /**
   * The form. An object schema; each property may carry `title`, `description`, `examples`,
   * `widget` (`agent`, `workspace`, `tool`, `tool_input`, `textarea`, `schedule`, `harness`,
   * `model`, `limit`) and `advanced: true` (hide behind "More"). `limit`: an optional number
   * behind a switch; `limitLabel` names the number, `examples[0]` is filled in when switched on.
   */
  configSchema: JsonSchema;
  outputSchema: JsonSchema;
  /** What `{{nodes.<id>.output.<path>}}` can name. Empty when the output is free-form. */
  outputs: OutputField[];
  /** True when the node may pause for the owner's approval. */
  mayAskApproval: boolean;
}

export interface ToolInfo {
  name: string;
  title: string;
  description: string;
  effect: ToolEffect;
  pluginId: string;
  /** Outward tools always ask for approval before they act. */
  needsApproval: boolean;
  paid: boolean;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  outputs: OutputField[];
}

/** A ready-made step for the palette: a node type with its config filled in. */
export interface NodePreset {
  id: string;
  label: string;
  description: string;
  category: NodeTypeInfo["category"];
  type: string;
  config: Record<string, unknown>;
}

export interface EditorCatalog {
  nodeTypes: NodeTypeInfo[];
  /** The tools `core.call_tool` can run, for its tool picker and its input form. */
  tools: ToolInfo[];
  presets: NodePreset[];
  /** What a `{{ }}` reference can start with, for the reference picker. */
  references: { syntax: string; description: string }[];
  branchOps: readonly string[];
  limits: { nodes: number; edges: number; outputBytes: number; maxParallel: number };
  defaultPort: string;
}

interface Schema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, Schema>;
}

/** The fields of an object schema, two levels deep: enough for a picker. */
export function outputFields(schema: JsonSchema, depth = 2): OutputField[] {
  const out: OutputField[] = [];
  const walk = (s: Schema, prefix: string, left: number): void => {
    for (const [key, child] of Object.entries(s.properties ?? {})) {
      const path = prefix ? `${prefix}.${key}` : key;
      const type = Array.isArray(child.type) ? child.type.join(" | ") : (child.type ?? "any");
      out.push({ path, type, ...(child.description ? { description: child.description } : {}) });
      if (left > 1 && child.properties) walk(child, path, left - 1);
    }
  };
  walk(schema, "", depth);
  return out;
}

const toSchema = (schema: z.ZodType, io: "input" | "output"): JsonSchema => {
  try {
    return z.toJSONSchema(schema, { io, unrepresentable: "any" });
  } catch {
    // ignore: a schema JSON Schema cannot express shows as an open form
    return {};
  }
};

const defaultCategory = (node: NodeType): NodeTypeInfo["category"] =>
  node.kind === "trigger" ? "trigger" : "tool";

export function nodeTypeInfo(registered: Registered<NodeType>, lookup: SpaceLookup): NodeTypeInfo {
  const node = registered.value;
  const schemas = nodeSchemas(node);
  const extras = extrasOf(node);
  return {
    type: node.type,
    kind: node.kind,
    pluginId: registered.pluginId,
    pluginName:
      registered.pluginId === "core"
        ? "polvo"
        : (lookup.pluginName?.(registered.pluginId) ?? registered.pluginId),
    label: node.label,
    description: node.description,
    category: extras.category ?? defaultCategory(node),
    ports: node.ports ?? [DEFAULT_PORT],
    policy: { ...DEFAULT_NODE_POLICY, ...(node.policy ?? {}) },
    configSchema: schemas.config as JsonSchema,
    outputSchema: schemas.output as JsonSchema,
    outputs: outputFields(schemas.output as JsonSchema),
    mayAskApproval: node.kind === "action" && typeof node.resume === "function",
  };
}

export function toolInfo(registered: Registered<ToolDef>): ToolInfo {
  const tool = registered.value;
  const outputSchema = toSchema(tool.output, "output");
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    effect: tool.effect,
    pluginId: registered.pluginId,
    needsApproval: tool.effect === "outward",
    paid: typeof tool.estimateCost === "function",
    inputSchema: toSchema(tool.input, "input"),
    outputSchema,
    outputs: outputFields(outputSchema),
  };
}

export const TEMPLATE_REFERENCES: EditorCatalog["references"] = [
  {
    syntax: "{{trigger.<field>}}",
    description: "What started the run: the schedule time, the note, the message.",
  },
  {
    syntax: "{{nodes.<step id>.output.<field>}}",
    description: "The result of an earlier step. Only steps that lead into this one.",
  },
  { syntax: "{{automation.name}}", description: "This automation's name." },
  { syntax: "{{run.id}}", description: "The id of this run." },
  { syntax: "{{now}}", description: "The time this step started (ISO)." },
];

/** Everything the editor needs to draw the palette, the forms and the reference picker. */
export function editorCatalog(
  nodeTypes: Registered<NodeType>[],
  tools: Registered<ToolDef>[],
  lookup: SpaceLookup,
  o: { outputBytes: number; maxParallel: number },
): EditorCatalog {
  const offered = tools.filter((t) => !t.value.surface || t.value.surface.includes("automation"));
  const presets: NodePreset[] = [];
  const publish = offered.find((t) => t.value.name === "page_publish");
  if (publish && nodeTypes.some((n) => n.value.type === "core.call_tool"))
    presets.push({
      id: "preset.publish_page",
      label: "Publish a page",
      description: "Makes a version of a page live. Always asks for your approval first.",
      category: "tool",
      type: "core.call_tool",
      config: { tool: "page_publish", input: {} },
    });
  return {
    nodeTypes: nodeTypes
      .map((n) => nodeTypeInfo(n, lookup))
      .sort((a, b) => a.kind.localeCompare(b.kind) * -1 || a.type.localeCompare(b.type)),
    tools: offered.map(toolInfo).sort((a, b) => a.name.localeCompare(b.name)),
    presets,
    references: TEMPLATE_REFERENCES,
    branchOps: BRANCH_OPS,
    limits: { ...GRAPH_LIMITS, ...o },
    defaultPort: DEFAULT_PORT,
  };
}
