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
  /** The kernel contract the plugin was written against, one of `KERNEL_API_VERSIONS`. Optional for now. */
  apiVersion?: number;
  /** What the plugin uses from the host. Advisory for now. */
  uses?: PluginUses;
  /** Phosphor icon name, e.g. "github-logo". */
  icon?: string;
}

/** Kernel contract versions this kernel accepts in `PluginManifest.apiVersion`. */
export const KERNEL_API_VERSIONS = [1] as const;

export interface PluginUses {
  /** ServiceKey ids, e.g. "runs", "approvals", "managed-workspaces". */
  services: string[];
  /** Secret field keys of its own settings. */
  secrets?: string[];
  /** Hosts it talks to: shown on the plugin page, advisory. */
  hosts?: string[];
  /** Kernel event keys it emits (it may always listen). */
  emits?: string[];
}

/** What the plugins page shows about a plugin, including while it is off. */
export interface PluginFacts {
  abilities: string[];
  needs: string[];
  /** Inert declarations of what it contributes, for the plugins page while it is off. */
  contributes?(): {
    harnesses: string[];
    channels: string[];
    tools: { name: string; label: string; description: string }[];
    automationNodes: { type: string; kind: string; label: string; description: string }[];
    bundles: string[];
  };
  /** Validated by apps/api against @polvo/shared `pluginSetupGuideSchema`. */
  setupGuide?(): unknown;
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
  /** What the plugins page shows: abilities, needs, contributions, setup guide. */
  facts?: PluginFacts;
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
  /** Still the full `Services` type for now; it narrows to `ScopedServices`. */
  services: Services;
  /** Already filtered to this space. Subscriptions made here end with the scope. */
  events: EventBus;
  register: Registrar;
  /** Kernel-owned background work for this (space, plugin). Not implemented yet: throws `not_implemented`. */
  jobs: JobRegistrar;
  log: Logger;
  /** Runs when the plugin is disabled in this space, in reverse order of registration. */
  onDispose(d: Disposable | (() => void | Promise<void>)): void;
}

/** What a plugin's space scope will see of `Services`: no `provide`. */
export type ScopedServices = Omit<Services, "provide">;

export interface JobRegistrar {
  /** Kernel-owned repeating work for this (space, plugin). Also disposed with the plugin's scope. */
  poller(spec: PollerSpec): Disposable;
  /** One-off background work: timeout, error boundary, single-flight by key. */
  run(key: string, fn: (signal: AbortSignal) => Promise<void>, opts?: { timeoutMs?: number }): void;
}

export interface PollerSpec {
  /** Unique within the plugin's scope; a duplicate throws. */
  id: string;
  /** Minimum 15_000. */
  intervalMs: number;
  /** ±fraction, default 0.2; also staggers first ticks. */
  jitter?: number;
  /** Applied on throw; reset on success. */
  backoff?: { baseMs: number; maxMs: number; factor?: number };
  /** Per tick, default intervalMs; the signal aborts. */
  timeoutMs?: number;
  tick(
    signal: AbortSignal,
    info: { lastRunAt: Date | null; overdueBy: number },
  ): Promise<void | { nextInMs?: number }>;
}

/** Each call returns a disposer; the scope also disposes it. A duplicate id or name in the space throws. */
export interface Registrar {
  harness(h: Harness): Disposable;
  tool(t: ToolDef): Disposable;
  channel(c: Channel): Disposable;
  node(n: NodeType): Disposable;
}
