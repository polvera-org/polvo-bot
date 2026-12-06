import { z } from "zod";

import { isoDate } from "./common.js";
import { automationNodeKind } from "./plugins.js";

/** A prompt step's `agentId` that asks the space's main agent when it runs (`@polvo/base`). */
export { MAIN_AGENT_REF } from "@polvo/base";

/**
 * The automations contract (frozen at `integrate-automations`). Both sides parse with these
 * schemas: the API answers them from `@polvo/automations`, the mock answers the same shapes.
 *
 * An automation is a small graph: one trigger, then steps (`packages/automations/README.md`).
 * Step types come from plugins; the editor reads them from the editor catalog
 * (`GET /automations/catalog`), which is `EditorCatalog` of `@polvo/automations` plus the space's
 * time zone and the plugins whose steps are not available here.
 *
 * Decisions (see `docs/design/contract.md`):
 * - A step's `kind` is derived from the catalog on the way out and ignored on the way in; `label`
 *   is stored (empty when the owner never named the step).
 * - The computed parts (`issues`, `runnable`, `triggerSummary`, `nextRunAt`, `source`,
 *   `disabledReason`, `lastRunId`, `lastRunSummary`, `waitingRunId`, `threadId`, `timeZone`) are
 *   computed by the API from real data and sit flat on the DTO.
 * - A refused graph is a 400 `validation_error` whose `details` is
 *   `{ reason: "invalid_graph", issues }` (`InvalidGraphDetails`).
 * - A step waiting for the owner (or for its agent) has its own state, `waiting`, with
 *   `waitingFor` saying for what.
 * - Run states keep one spelling, `canceled`; the engine's `partial` is `succeeded` with
 *   `partial: true`, and a firing that was skipped (missed, overlap, budget) is `canceled` with
 *   `skipReason` and a sentence in `missedReason`.
 * - Schedules run in the space's time zone (`timeZone`); `nextRunAt` is an instant.
 */

/** Per-step override of how a step is retried (`NodePolicy` of the kernel). */
export const nodePolicySchema = z.object({
  retries: z.number().int().min(0).max(10),
  backoffMs: z.number().int().nonnegative(),
  timeoutMs: z.number().int().positive(),
  onFailure: z.enum(["stop", "continue"]),
});
export type NodePolicy = z.infer<typeof nodePolicySchema>;

/** A step id: other steps refer to it in `{{nodes.<id>.output…}}`, so it is stable. */
export const GRAPH_NODE_ID_RE = /^[a-z][a-z0-9_]{0,31}$/;

export const automationNodeSchema = z.object({
  id: z.string().min(1).max(64),
  /** Node type id from the catalog (`core.schedule`, `research.collect`). */
  type: z.string(),
  /** Derived from the catalog when answered; a step of a type that is gone reads `action`. */
  kind: automationNodeKind,
  /** The owner's name for the step; empty when it has none. */
  label: z.string(),
  config: z.record(z.string(), z.unknown()),
  /** Canvas position; the runner ignores it. */
  position: z.object({ x: z.number(), y: z.number() }),
  /** Overrides of the step type's retry defaults. */
  policy: nodePolicySchema.partial().optional(),
});
export type AutomationNode = z.infer<typeof automationNodeSchema>;

/** A step as it is sent: `kind` is ignored (the catalog says), `label` may be left out. */
export const automationNodeInputSchema = automationNodeSchema.extend({
  kind: automationNodeKind.optional(),
  label: z.string().max(200).default(""),
});
export type AutomationNodeInput = z.input<typeof automationNodeInputSchema>;

export const automationEdgeSchema = z.object({
  id: z.string().min(1).max(64),
  source: z.string(),
  target: z.string(),
  /** The output handle it leaves from: `out` when absent; `true` / `false` on a branch. */
  sourcePort: z.string().optional(),
});
export type AutomationEdge = z.infer<typeof automationEdgeSchema>;

/** The graph itself, as the validate endpoint takes it. */
export const automationGraphSchema = z.object({
  nodes: z.array(automationNodeInputSchema).max(100),
  edges: z.array(automationEdgeSchema).max(200),
});
export type AutomationGraph = z.infer<typeof automationGraphSchema>;

// ---------- validation (`GraphIssue` of @polvo/automations) ----------

export const GRAPH_ISSUE_CODES = [
  "malformed",
  "too_large",
  "duplicate_id",
  "invalid_id",
  "unknown_type",
  "no_trigger",
  "many_triggers",
  "trigger_has_input",
  "bad_edge",
  "cycle",
  "unreachable",
  "invalid_config",
  "invalid_policy",
  "invalid_template",
  "not_upstream",
  "unknown_field",
  "nothing_to_do",
] as const;
export type GraphIssueCode = (typeof GRAPH_ISSUE_CODES)[number];

export const graphIssueSchema = z.object({
  code: z.enum(GRAPH_ISSUE_CODES),
  /** An error stops it from being switched on or run. A warning is advice. */
  severity: z.enum(["error", "warning"]),
  /** A sentence for the owner; show it as it is. */
  message: z.string(),
  /** The step to highlight. Absent only for problems of the whole graph. */
  nodeId: z.string().optional(),
  /** Or the connection. */
  edgeId: z.string().optional(),
  /** Dotted path into the step's config: `input.query`. */
  field: z.string().optional(),
});
export type GraphIssue = z.infer<typeof graphIssueSchema>;

/** Where an installed automation came from (`SourceStatus`). */
export const automationSourceSchema = z.object({
  plugin: z.string(),
  key: z.string(),
  installedVersion: z.number().int(),
  latestVersion: z.number().int().nullable(),
  /** The owner changed the copy since it was installed (moving steps does not count). */
  edited: z.boolean(),
  updateAvailable: z.boolean(),
});
export type AutomationSource = z.infer<typeof automationSourceSchema>;

/** Why an automation cannot run, in words for the owner. Computed by the API from the issues. */
export const disabledReasonSchema = z.object({
  /** `needs_plugin`: a step belongs to a plugin that is off here. `needs_fix`: other errors. */
  kind: z.enum(["needs_plugin", "needs_fix"]),
  /** "Needs Slack turned on", "2 things to fix". */
  text: z.string(),
  pluginId: z.string().optional(),
  pluginName: z.string().optional(),
  /** How many errors stand in the way (`needs_fix`). */
  fixes: z.number().int().nonnegative().optional(),
});
export type DisabledReason = z.infer<typeof disabledReasonSchema>;

/** Run states, one spelling. The engine's `partial` and `skipped` are told by other fields. */
export const AUTOMATION_RUN_STATES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "canceled",
] as const;
export const automationRunStatus = z.enum(AUTOMATION_RUN_STATES);
export type AutomationRunStatus = z.infer<typeof automationRunStatus>;

export const automationSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  nodes: z.array(automationNodeSchema),
  edges: z.array(automationEdgeSchema),
  /** Plugin that installed it (`research`), `market` for a ready-made one of polvo's own, null if hand-made. */
  installedBy: z.string().nullable(),
  /** Ready-made entry it came from (`core/morning-summary`). */
  marketEntryId: z.string().nullable(),
  lastRunAt: isoDate.nullable(),
  lastRunStatus: automationRunStatus.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
  // Computed by the API (the mock computes the same). Optional so older fixtures type-check.
  /** Spending limit per day, in millionths of a dollar. Null: the space's default. */
  dailyCapMicrousd: z.number().int().nonnegative().nullable().optional(),
  /** Goes up when the graph changes. */
  version: z.number().int().optional(),
  /** Problems of the saved graph. */
  issues: z.array(graphIssueSchema).optional(),
  /** No error among the issues: it can be switched on and run. */
  runnable: z.boolean().optional(),
  /** "Every day at 08:00", in the space's time zone. */
  triggerSummary: z.string().optional(),
  /** When it fires next; null when off or not on a schedule. */
  nextRunAt: isoDate.nullable().optional(),
  /** The IANA time zone its schedule runs in (the space's): "America/Sao_Paulo". */
  timeZone: z.string().optional(),
  /** Set for one installed from a plugin's ready-made automations. */
  source: automationSourceSchema.nullable().optional(),
  /** Set when the saved graph cannot run, whether it is switched on or not. */
  disabledReason: disabledReasonSchema.nullable().optional(),
  /** Why it was switched off by polvo (its plugin was switched off, an update needs setting up). */
  offReason: z.string().nullable().optional(),
  /** The newest run, and one line on how it went ("5 kept, 13 dropped"; the reason if it failed). */
  lastRunId: z.uuid().nullable().optional(),
  lastRunSummary: z.string().nullable().optional(),
  /** A run of this automation that waits for the owner's OK right now. */
  waitingRunId: z.uuid().nullable().optional(),
  /** Its own thread in Chats, where runs post (opened when it is first switched on or run). */
  threadId: z.uuid().nullable().optional(),
});
export type AutomationDto = z.infer<typeof automationSchema>;

/** A routine: installed (not hand-made) and switched on. */
export const isRoutine = (a: Pick<AutomationDto, "installedBy" | "enabled">): boolean =>
  a.installedBy !== null && a.enabled;

const dailyCap = z.number().int().nonnegative().nullable();

export const automationInput = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).default(""),
  enabled: z.boolean().default(false),
  nodes: z.array(automationNodeInputSchema).max(100).default([]),
  edges: z.array(automationEdgeSchema).max(200).default([]),
  dailyCapMicrousd: dailyCap.optional(),
});
export type AutomationInput = z.input<typeof automationInput>;

export const automationPatch = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().max(2000),
    enabled: z.boolean(),
    nodes: z.array(automationNodeInputSchema).max(100),
    edges: z.array(automationEdgeSchema).max(200),
    dailyCapMicrousd: dailyCap,
  })
  .partial();
export type AutomationPatch = z.input<typeof automationPatch>;

/** `details` of a 400 that refused a graph with errors (switching on, running, saving while on). */
export interface InvalidGraphDetails {
  reason: "invalid_graph";
  issues: GraphIssue[];
}

/** `POST /automations/:id/update`: replace the copy with the plugin's version. `force` when edited. */
export const applyUpdateInput = z.object({ force: z.boolean().optional() });
export type ApplyUpdateInput = z.infer<typeof applyUpdateInput>;

// ---------- runs ----------

export const NODE_RUN_STATES = [
  "pending",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "skipped",
] as const;

/**
 * Why a step failed. `denied`: the owner said no. `expired`: nobody answered in time. `stopped`:
 * the owner stopped the run. `budget`, `restart`, `timeout`: the engine's reasons (AUTO-13,
 * AUTO-12, AUTO-11). `error`: anything else (see `error`).
 */
export const NODE_FAIL_REASONS = [
  "budget",
  "restart",
  "timeout",
  "denied",
  "expired",
  "stopped",
  "error",
] as const;

export const nodeRunSchema = z.object({
  nodeId: z.string(),
  status: z.enum(NODE_RUN_STATES),
  startedAt: isoDate.nullable(),
  finishedAt: isoDate.nullable(),
  /** Short human summary ("12 stories, 3 kept"; the question while it waits for your OK). */
  summary: z.string().nullable(),
  error: z.string().nullable(),
  /** The conversation an agent step worked in, to read the transcript. */
  sessionId: z.uuid().nullable(),
  /** Set while `waiting`: the owner's OK, or the agent's answer. */
  waitingFor: z.enum(["approval", "agent"]).nullable().optional(),
  /** The step's result (plain JSON), for "see what it made". */
  output: z.unknown().optional(),
  /** What the step cost, in millionths of a dollar (agent steps and paid tools). */
  costMicrousd: z.number().int().nonnegative().nullable().optional(),
  reason: z.enum(NODE_FAIL_REASONS).nullable().optional(),
  /** The step's type and name in the graph the run executed (a snapshot: the step may be gone since). */
  type: z.string().optional(),
  label: z.string().optional(),
});
export type NodeRunDto = z.infer<typeof nodeRunSchema>;

export const automationRunSchema = z.object({
  id: z.uuid(),
  automationId: z.uuid(),
  status: automationRunStatus,
  /** What started it: `schedule`, `manual`, or the plugin of its trigger (`slack`). */
  trigger: z.string(),
  nodes: z.array(nodeRunSchema),
  startedAt: isoDate,
  finishedAt: isoDate.nullable(),
  /**
   * Set on a firing that never ran: its time passed while polvo was not running (more than 30
   * minutes late), the previous run was still going, or the week's budget was spent. Status is
   * `canceled`; every step is `skipped`. The sentence says so, in plain words.
   */
  missedReason: z.string().nullable().optional(),
  skipReason: z.enum(["missed", "overlap", "budget"]).nullable().optional(),
  /** `succeeded`, but a step that was allowed to fail did. */
  partial: z.boolean().optional(),
  /** The note given with "Run it now". */
  note: z.string().nullable().optional(),
  /** What the whole run cost, in millionths of a dollar. */
  costMicrousd: z.number().int().nonnegative().optional(),
  /** The run this one retried. */
  retryOf: z.uuid().nullable().optional(),
});
export type AutomationRunDto = z.infer<typeof automationRunSchema>;

export const runNowInput = z.object({ note: z.string().max(500).optional() });
export type RunNowInput = z.input<typeof runNowInput>;

export const stepDecisionInput = z.object({ decision: z.enum(["approve", "deny"]) });
export type StepDecisionInput = z.infer<typeof stepDecisionInput>;

// ---------- the editor catalog (`EditorCatalog` of @polvo/automations, exactly) ----------

/** JSON Schema (draft 2020-12) as zod writes it, plus field hints: `title`, `description`,
 * `examples`, `enum`, `advanced`, `widget`. */
export type JsonSchema = Record<string, unknown>;

export type NodeCategory = "trigger" | "agent" | "tool" | "logic" | "message";

/** A field hint: how the editor draws a config field. */
export type FieldWidget =
  "agent" | "workspace" | "tool" | "tool_input" | "textarea" | "schedule" | "harness" | "model";

const jsonSchema = z.record(z.string(), z.unknown());
const nodeCategory = z.enum(["trigger", "agent", "tool", "logic", "message"]);

export const outputFieldSchema = z.object({
  /** Dotted path under the step's output: `text`, `counts.items`. */
  path: z.string(),
  type: z.string(),
  description: z.string().optional(),
});
export type OutputField = z.infer<typeof outputFieldSchema>;

export const nodeTypeInfoSchema = z.object({
  type: z.string(),
  kind: z.enum(["trigger", "action"]),
  pluginId: z.string(),
  pluginName: z.string(),
  label: z.string(),
  description: z.string(),
  category: nodeCategory,
  /** Output handles: `["out"]`, or `["true", "false"]` for a branch. */
  ports: z.array(z.string()),
  policy: nodePolicySchema,
  configSchema: jsonSchema,
  outputSchema: jsonSchema,
  outputs: z.array(outputFieldSchema),
  mayAskApproval: z.boolean(),
});
export type NodeTypeInfo = z.infer<typeof nodeTypeInfoSchema>;

export const toolInfoSchema = z.object({
  name: z.string(),
  title: z.string(),
  description: z.string(),
  effect: z.enum(["read", "write", "outward"]),
  pluginId: z.string(),
  needsApproval: z.boolean(),
  paid: z.boolean(),
  inputSchema: jsonSchema,
  outputSchema: jsonSchema,
  outputs: z.array(outputFieldSchema),
});
export type ToolInfo = z.infer<typeof toolInfoSchema>;

export const nodePresetSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string(),
  category: nodeCategory,
  type: z.string(),
  config: z.record(z.string(), z.unknown()),
});
export type NodePreset = z.infer<typeof nodePresetSchema>;

/** A plugin whose steps cannot be used in this space, and why. */
export const unavailablePluginSchema = z.object({
  pluginId: z.string(),
  pluginName: z.string(),
  /** "Switch Slack on in Settings, under Plugins, to use its steps." */
  reason: z.string(),
});
export type UnavailablePlugin = z.infer<typeof unavailablePluginSchema>;

export const editorCatalogSchema = z.object({
  nodeTypes: z.array(nodeTypeInfoSchema),
  tools: z.array(toolInfoSchema),
  presets: z.array(nodePresetSchema),
  references: z.array(z.object({ syntax: z.string(), description: z.string() })),
  branchOps: z.array(z.string()).readonly(),
  limits: z.object({
    nodes: z.number().int(),
    edges: z.number().int(),
    outputBytes: z.number().int(),
    maxParallel: z.number().int(),
  }),
  defaultPort: z.string(),
  /** The space's time zone: schedules run in it. */
  timeZone: z.string().optional(),
  /** Plugins that bring steps but are off here. */
  unavailable: z.array(unavailablePluginSchema).optional(),
});
export type EditorCatalog = z.infer<typeof editorCatalogSchema>;

// ---------- ready-made automations (plugin bundles) ----------

/** A ready-made automation a plugin offers (`BundledView`, plus what the editor shows). */
export const bundledAutomationSchema = z.object({
  pluginId: z.string(),
  key: z.string(),
  version: z.number().int(),
  name: z.string(),
  summary: z.string(),
  /** What happens when it is on, in plain words. */
  whenOn: z.string(),
  /** The installed copy's id, when there is one. */
  installedId: z.string().nullable(),
  /** It has `{ "$param": name }` slots: it is set up per repository, not installed from here. */
  needsSetup: z.boolean(),
  tags: z.array(z.string()).optional(),
  /** The graph as the plugin ships it; agents written by key (`core/juno`). */
  nodes: z.array(automationNodeSchema),
  edges: z.array(automationEdgeSchema),
});
export type BundledAutomationDto = z.infer<typeof bundledAutomationSchema>;

export const installBundledInput = z.object({
  key: z.string().min(1),
  /** The plugin offering it; needed only when two plugins use the same key. */
  pluginId: z.string().min(1).optional(),
});

const graphPart = z.object({
  name: z.string(),
  description: z.string(),
  nodes: z.array(automationNodeSchema),
  edges: z.array(automationEdgeSchema),
});

/**
 * What taking the plugin's version would change (`UpdatePreview`): `current` is the copy as it
 * is, `incoming` the plugin's version now, `diff` the steps that taking it adds, removes or changes.
 */
export const automationUpdatePreviewSchema = z.object({
  source: automationSourceSchema,
  current: graphPart,
  incoming: graphPart,
  diff: z.object({
    added: z.array(z.string()),
    removed: z.array(z.string()),
    changed: z.array(z.string()),
    edgesChanged: z.boolean(),
  }),
});
export type AutomationUpdatePreview = z.infer<typeof automationUpdatePreviewSchema>;

// ---------- the grammar both sides speak (ported from @polvo/automations, pure) ----------

/** What a `{{ }}` reference points at (`TemplateRef`). */
export type TemplateRef =
  | { kind: "trigger"; path: string[] }
  | { kind: "node"; nodeId: string; path: string[] }
  | { kind: "automation"; path: string[] }
  | { kind: "run"; path: string[] }
  | { kind: "now" };

export interface TemplatePart {
  /** The text as written, braces included. */
  raw: string;
  /** What is between the braces, trimmed. */
  expr: string;
  ref: TemplateRef | null;
  /** Why `expr` is not a reference. Set exactly when `ref` is null. */
  problem?: string;
  /** Where it starts in the string. */
  index: number;
}

const TEMPLATE_RE = /\{\{([^{}]*)\}\}/g;
const SEGMENT_RE = /^(?:[A-Za-z_][A-Za-z0-9_-]*|\d+)$/;
const FORBIDDEN_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);
const REF_ROOTS = "trigger, nodes.<step>.output, automation.name, run.id or now";

/** Parses what is between `{{` and `}}` (`parseRef`). */
export function parseTemplateRef(expr: string): { ref: TemplateRef } | { problem: string } {
  const text = expr.trim();
  if (text === "") return { problem: "It is empty." };
  const segments = text.split(".").map((s) => s.trim());
  for (const s of segments) {
    if (!SEGMENT_RE.test(s))
      return {
        problem: `"${s}" is not a valid name. A reference is names joined by dots, like nodes.collect.output.count.`,
      };
    if (FORBIDDEN_SEGMENTS.has(s)) return { problem: `"${s}" cannot be used in a reference.` };
  }
  const [root, ...rest] = segments as [string, ...string[]];
  switch (root) {
    case "trigger":
      return { ref: { kind: "trigger", path: rest } };
    case "now":
      return rest.length === 0
        ? { ref: { kind: "now" } }
        : { problem: "{{now}} takes nothing after it." };
    case "automation":
      return rest.length === 1 && rest[0] === "name"
        ? { ref: { kind: "automation", path: rest } }
        : { problem: "Only {{automation.name}} exists." };
    case "run":
      return rest.length === 1 && rest[0] === "id"
        ? { ref: { kind: "run", path: rest } }
        : { problem: "Only {{run.id}} exists." };
    case "nodes": {
      const [nodeId, output, ...path] = rest;
      if (!nodeId || output !== "output")
        return { problem: "Write it as nodes.<step id>.output, optionally followed by a field." };
      return { ref: { kind: "node", nodeId, path } };
    }
    default:
      if (rest[0] === "output") return { ref: { kind: "node", nodeId: root, path: rest.slice(1) } };
      return { problem: `It has to start with ${REF_ROOTS}.` };
  }
}

/** Every `{{...}}` in a string, in order (`findTemplates`). */
export function findTemplates(text: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  for (const m of text.matchAll(TEMPLATE_RE)) {
    const parsed = parseTemplateRef(m[1] ?? "");
    const base = { raw: m[0], expr: (m[1] ?? "").trim(), index: m.index };
    parts.push(
      "ref" in parsed
        ? { ...base, ref: parsed.ref }
        : { ...base, ref: null, problem: parsed.problem },
    );
  }
  return parts;
}

export const hasTemplate = (value: unknown): boolean =>
  typeof value === "string" && value.includes("{{") && findTemplates(value).length > 0;

/** Every template in every string of a config value, with the field it sits in. */
export function collectTemplates(
  config: unknown,
): (TemplatePart & { field: (string | number)[] })[] {
  const out: (TemplatePart & { field: (string | number)[] })[] = [];
  const walk = (value: unknown, field: (string | number)[]): void => {
    if (typeof value === "string") {
      for (const part of findTemplates(value)) out.push({ ...part, field });
    } else if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, [...field, i]));
    } else if (value !== null && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) walk(v, [...field, k]);
    }
  };
  walk(config, []);
  return out;
}

/** The written form of a reference to a step's result: `{{nodes.<id>.output.<path>}}`. */
export const nodeRef = (nodeId: string, path: string): string =>
  `{{nodes.${nodeId}.output${path ? `.${path}` : ""}}}`;

// Schedules: `daily HH:MM`, `mon,wed HH:MM`, `every Nh` (N 1 to 24, from local midnight).

export const SCHEDULE_DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type ScheduleDay = (typeof SCHEDULE_DAYS)[number];
const DAY_LIST = "(?:mon|tue|wed|thu|fri|sat|sun)";
const AT_RE = new RegExp(`^(daily|${DAY_LIST}(?:,${DAY_LIST})*) ([01]\\d|2[0-3]):([0-5]\\d)$`);
const EVERY_RE = /^every ([1-9]|1\d|2[0-4])h$/;

export const SCHEDULE_HELP =
  'Use "daily 08:00", "mon,wed 08:00" (days from mon to sun, 24-hour time) or "every 6h" (1 to 24 hours, counted from midnight).';

export interface ParsedSchedule {
  /** 0 = Sunday. Sorted, unique. */
  days: number[];
  times: { hour: number; minute: number }[];
  /** Set for `every Nh`. */
  everyHours?: number;
}

/** Reads a schedule, or null when it is not one (`parseAt`). */
export function parseSchedule(at: string): ParsedSchedule | null {
  const text = String(at).trim().toLowerCase().replace(/\s+/g, " ");
  const every = EVERY_RE.exec(text);
  if (every) {
    const n = Number(every[1]);
    const times: ParsedSchedule["times"] = [];
    for (let hour = 0; hour < 24; hour += n) times.push({ hour, minute: 0 });
    return { days: [0, 1, 2, 3, 4, 5, 6], times, everyHours: n };
  }
  const m = AT_RE.exec(text);
  if (!m) return null;
  const days =
    m[1] === "daily"
      ? [0, 1, 2, 3, 4, 5, 6]
      : [...new Set(m[1]!.split(",").map((d) => SCHEDULE_DAYS.indexOf(d as ScheduleDay)))].sort(
          (a, b) => a - b,
        );
  return { days, times: [{ hour: Number(m[2]), minute: Number(m[3]) }] };
}

export const isSchedule = (at: string): boolean => parseSchedule(at) !== null;

/** One line for lists: "Every day at 08:00", "Mon, Wed at 08:00", "Every 6 hours". */
export function describeSchedule(at: string): string {
  const text = String(at).trim().toLowerCase().replace(/\s+/g, " ");
  const every = EVERY_RE.exec(text);
  if (every) return every[1] === "1" ? "Every hour" : `Every ${every[1]} hours`;
  const m = AT_RE.exec(text);
  if (!m) return "Not scheduled yet";
  const time = `${m[2]}:${m[3]}`;
  if (m[1] === "daily") return `Every day at ${time}`;
  const names = m[1]!.split(",").map((d) => d[0]!.toUpperCase() + d.slice(1));
  return `${[...new Set(names)].join(", ")} at ${time}`;
}

/** The next time a schedule fires after `now`, in the runtime's local time zone. */
export function nextScheduleSlot(at: string, now: Date): Date | null {
  const s = parseSchedule(at);
  if (!s) return null;
  for (let k = 0; k <= 8; k++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + k);
    if (!s.days.includes(day.getDay())) continue;
    for (const t of s.times) {
      const slot = new Date(day.getFullYear(), day.getMonth(), day.getDate(), t.hour, t.minute);
      if (slot.getTime() > now.getTime()) return slot;
    }
  }
  return null;
}

// Topology: who leads into whom. Never throws on a malformed graph.

type Linked = { nodes: { id: string }[]; edges: { source: string; target: string }[] };

function links(graph: Linked) {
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

/** Every step with a path into `nodeId`: the steps whose results it may use. */
export const graphAncestors = (graph: Linked, nodeId: string): Set<string> =>
  closure(nodeId, links(graph).parents);

/** Every step reachable from `nodeId`. */
export const graphDescendants = (graph: Linked, nodeId: string): Set<string> =>
  closure(nodeId, links(graph).children);

/** One loop as a path that ends where it starts, or null. */
export function graphCycle(graph: Linked): string[] | null {
  const { children } = links(graph);
  const state = new Map<string, 1 | 2>();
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
