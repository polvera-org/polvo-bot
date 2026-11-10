import { z } from "zod";

import { isoDate } from "./common.js";
import { automationNodeKind } from "./plugins.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`).
 *
 * An automation is a small DAG of nodes: triggers (schedule, incoming Slack message, …) start it,
 * actions (run an agent prompt, research digest, post to Slack, …) do the work. Node types come
 * from plugins (`GET /automations/node-types`).
 *
 * A routine is an automation that was installed (by a plugin or from the market) and switched on;
 * see `isRoutine`. The Research plugin's morning digest is the canonical example.
 */

export const automationNodeSchema = z.object({
  id: z.string().min(1).max(64),
  /** Node type id from the registry (`core.schedule`, `research.digest`). */
  type: z.string(),
  kind: automationNodeKind,
  label: z.string(),
  config: z.record(z.string(), z.unknown()),
  /** Canvas position; the runner ignores it. */
  position: z.object({ x: z.number(), y: z.number() }),
});
export type AutomationNode = z.infer<typeof automationNodeSchema>;

export const automationEdgeSchema = z.object({
  id: z.string().min(1).max(64),
  source: z.string(),
  target: z.string(),
});
export type AutomationEdge = z.infer<typeof automationEdgeSchema>;

export const automationSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  nodes: z.array(automationNodeSchema),
  edges: z.array(automationEdgeSchema),
  /** Plugin that installed it (`research`), `market` for a market install, null if hand-made. */
  installedBy: z.string().nullable(),
  /** Market entry it came from. */
  marketEntryId: z.string().nullable(),
  lastRunAt: isoDate.nullable(),
  lastRunStatus: z.enum(["queued", "running", "succeeded", "failed", "canceled"]).nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type AutomationDto = z.infer<typeof automationSchema>;

/** A routine: installed (not hand-made) and switched on. */
export const isRoutine = (a: Pick<AutomationDto, "installedBy" | "enabled">): boolean =>
  a.installedBy !== null && a.enabled;

export const automationInput = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).default(""),
  enabled: z.boolean().default(false),
  nodes: z.array(automationNodeSchema).max(100).default([]),
  edges: z.array(automationEdgeSchema).max(200).default([]),
});
export type AutomationInput = z.input<typeof automationInput>;

export const automationPatch = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().max(2000),
    enabled: z.boolean(),
    nodes: z.array(automationNodeSchema).max(100),
    edges: z.array(automationEdgeSchema).max(200),
  })
  .partial();
export type AutomationPatch = z.input<typeof automationPatch>;

export const AUTOMATION_RUN_STATES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "canceled",
] as const;
export const NODE_RUN_STATES = ["pending", "running", "succeeded", "failed", "skipped"] as const;

export const nodeRunSchema = z.object({
  nodeId: z.string(),
  status: z.enum(NODE_RUN_STATES),
  startedAt: isoDate.nullable(),
  finishedAt: isoDate.nullable(),
  /** Short human summary of the output ("12 stories, 3 kept"). */
  summary: z.string().nullable(),
  error: z.string().nullable(),
  /** Session a node opened (an agent prompt action), to jump into the transcript. */
  sessionId: z.uuid().nullable(),
});
export type NodeRunDto = z.infer<typeof nodeRunSchema>;

export const automationRunSchema = z.object({
  id: z.uuid(),
  automationId: z.uuid(),
  status: z.enum(AUTOMATION_RUN_STATES),
  /** What started it: `schedule`, `manual`, `slack`. */
  trigger: z.string(),
  nodes: z.array(nodeRunSchema),
  startedAt: isoDate,
  finishedAt: isoDate.nullable(),
});
export type AutomationRunDto = z.infer<typeof automationRunSchema>;
