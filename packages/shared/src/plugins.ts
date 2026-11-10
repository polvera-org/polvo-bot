import { z } from "zod";

import { isoDate } from "./common.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`).
 *
 * Plugins are first-party bundles enabled per space. A manifest says which extension points a
 * plugin contributes to. v1 ships four: Claude and Cursor (harnesses), Slack (channel and
 * trigger), Research (automation nodes, a bundled automation and skills; data-only).
 */

export const EXTENSION_POINTS = [
  "harness",
  "tool_provider",
  "channel",
  "automation_node",
  "bundled_content",
  "ui",
] as const;
export const extensionPoint = z.enum(EXTENSION_POINTS);
export type ExtensionPoint = z.infer<typeof extensionPoint>;

export const harnessContribution = z.object({
  id: z.string(),
  name: z.string(),
  models: z.array(z.object({ id: z.string(), name: z.string() })),
  /** Whether the harness reports cost; false = budgets are estimates. */
  reportsCost: z.boolean(),
});
export type HarnessContribution = z.infer<typeof harnessContribution>;

export const automationNodeKind = z.enum(["trigger", "action"]);
export type AutomationNodeKind = z.infer<typeof automationNodeKind>;

export const automationNodeTypeSchema = z.object({
  /** Namespaced: `<pluginId>.<name>` or `core.<name>`. */
  type: z.string(),
  kind: automationNodeKind,
  label: z.string(),
  description: z.string(),
  pluginId: z.string().nullable(),
});
export type AutomationNodeType = z.infer<typeof automationNodeTypeSchema>;

export const pluginManifestSchema = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string(),
  summary: z.string(),
  description: z.string(),
  provides: z.array(extensionPoint),
  contributes: z.object({
    harnesses: z.array(harnessContribution).default([]),
    channels: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
    automationNodes: z.array(automationNodeTypeSchema).default([]),
    /** Market entry ids this plugin installs when enabled. */
    bundles: z.array(z.string()).default([]),
  }),
  /** Credential types the plugin needs before it can be enabled. */
  needsCredentials: z.array(z.string()).default([]),
});
export type PluginManifest = z.infer<typeof pluginManifestSchema>;

/** Per-space enablement. */
export const pluginStateSchema = z.object({
  pluginId: z.string(),
  enabled: z.boolean(),
  enabledAt: isoDate.nullable(),
  config: z.record(z.string(), z.unknown()),
});
export type PluginState = z.infer<typeof pluginStateSchema>;

/** `GET /plugins`: manifest joined with this space's state. */
export type PluginDto = PluginManifest & { state: PluginState };

export const pluginPatchInput = z.object({
  enabled: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});
export type PluginPatchInput = z.input<typeof pluginPatchInput>;

/** `GET /harnesses`: what a session can run on in this space (enabled harness plugins). */
export type HarnessDto = HarnessContribution & { pluginId: string };
