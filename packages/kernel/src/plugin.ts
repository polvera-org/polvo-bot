// Manifest, plugin and the contexts a plugin is handed (architecture 2.2).
import type { Disposable, EventBus, Services, SpaceRef } from "./kernel.js";
import type { Bundle } from "./points/bundle.js";
import type { Channel } from "./points/channel.js";
import type { Harness } from "./points/harness.js";
import type { NodeType } from "./points/node.js";
import type { PluginSecrets } from "./points/secrets.js";
import type { ToolDef } from "./points/tool.js";
import type { SettingsSchema } from "./points/ui.js";
import type { Logger } from "./types.js";

export const EXTENSION_POINTS = [
  "harness",
  "tool_provider",
  "channel",
  "automation_node",
  "bundled_content",
  "ui",
] as const;
export type ExtensionPoint = (typeof EXTENSION_POINTS)[number];

/** `core` matches the pattern but is reserved for the host. */
export const PLUGIN_ID_RE = /^[a-z][a-z0-9-]{1,30}$/;
export const HOST_PLUGIN_ID = "core";

export interface PluginManifest {
  /** `^[a-z][a-z0-9-]{1,30}$`. `core` is reserved for the host. */
  id: string;
  name: string;
  version: string;
  /** One line for lists. */
  summary: string;
  /** A paragraph for the plugin's page. */
  description: string;
  /** What the plugin contributes. Shown on the plugins page (PLG-1); checked by the plugin conformance suite. */
  provides: ExtensionPoint[];
  /** Plugin ids that must be enabled in the same space. */
  requires?: string[];
  /** Applied the first time a space sees this plugin (space creation, or the plugin is new to the app). */
  defaultEnabled?: boolean;
  /** The settings panel, as data (architecture 2.4). */
  settings?: SettingsSchema;
}

export interface PluginHealth {
  status: "ok" | "degraded" | "unavailable";
  message: string;
  detail?: Record<string, string>;
}

export interface Plugin {
  manifest: PluginManifest;
  /** Data: agents, skills, automations. Visible in the catalog while the plugin is enabled. */
  bundle?: Bundle;
  /** Once per process, at boot. May check a binary or provide a process-wide service. No registrations. */
  load?(host: HostContext): void | Promise<void>;
  /** Once per (space, plugin) while enabled. Everything registered here is removed on disable. */
  enable?(ctx: SpaceContext): void | Promise<void>;
  /** Shown in the settings panel (HAR-6, DEP-4). */
  health?(ctx: SpaceContext): Promise<PluginHealth>;
  /** A settings-panel button from `manifest.settings.actions`. */
  action?(ctx: SpaceContext, id: string): Promise<{ ok: boolean; message: string }>;
}

/** Identity helper that types a plugin. The manifest is validated by `kernel.load`. */
export const definePlugin = (p: Plugin): Plugin => p;

/** Host code that registers under the plugin id `core` (see `KernelDeps.host`). */
export interface HostContribution {
  load?(host: HostContext): void | Promise<void>;
  enable?(ctx: SpaceContext): void | Promise<void>;
}

export interface HostContext {
  services: Services;
  events: EventBus;
  log: Logger;
  env: Readonly<Record<string, string | undefined>>;
}

export interface SpaceContext {
  space: SpaceRef;
  pluginId: string;
  /** Validated non-secret settings with defaults applied. A frozen snapshot: a settings save rebuilds the scope. */
  config: Readonly<Record<string, unknown>>;
  /** Secret settings, by field key (architecture 7.5). */
  secrets: PluginSecrets;
  services: Services;
  /** Already filtered to this space. Subscriptions made here end with the scope. */
  events: EventBus;
  register: Registrar;
  log: Logger;
  /** Runs when the plugin is disabled in this space, in reverse order of registration. */
  onDispose(d: Disposable | (() => void | Promise<void>)): void;
}

/** Each call returns a disposer; the scope also disposes it. A duplicate id or name in the space throws. */
export interface Registrar {
  harness(h: Harness): Disposable;
  tool(t: ToolDef): Disposable;
  channel(c: Channel): Disposable;
  node(n: NodeType): Disposable;
}
