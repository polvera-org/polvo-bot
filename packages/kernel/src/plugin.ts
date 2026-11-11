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
  /**
   * The kernel contract the plugin was written against, one of `KERNEL_API_VERSIONS`. Required:
   * the kernel refuses a plugin written for a contract it does not know (`invalid_manifest`).
   */
  apiVersion: number;
  /**
   * What the plugin uses from the host. The kernel hands its space scope only the declared
   * services: an undeclared one is written to the audit log (`plugin.undeclared_service`), or
   * refused when the host runs with `POLVO_PLUGIN_STRICT=1`. Advisory, not a sandbox: plugins run
   * in the host process. Absent: nothing is declared, so every service use is audited.
   */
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

/** What a plugin contributes, as inert data (the plugins page while the plugin is off). */
export interface PluginContributes {
  harnesses: {
    id: string;
    name: string;
    models: { id: string; name: string }[];
    /** False: budgets are estimates. */
    reportsCost: boolean;
  }[];
  channels: { id: string; name: string }[];
  tools: { name: string; label: string; description: string }[];
  automationNodes: {
    type: string;
    kind: "trigger" | "action";
    label: string;
    description: string;
  }[];
  /** Bundle entry keys. */
  bundles: string[];
}

/** What the plugins page shows about a plugin, including while it is off (H-06). */
export interface PluginFacts {
  /** "Your agents can…", in plain words. */
  abilities: string[];
  /** What the owner must have or do before it works. */
  needs: string[];
  /** Inert declarations of what it contributes. Must not touch the network or the database. */
  contributes?(): PluginContributes;
  /** Validated by apps/api against @polvo/shared `pluginSetupGuideSchema`. */
  setupGuide?(): unknown;
  /**
   * Market listings for the plugin's own bundle, in `@polvo/bundles`' `Listing` shape without
   * `traits` and `suggested`. Absent: the host builds listings from the bundle.
   */
  listings?: readonly unknown[];
  /**
   * The secret field that Settings › Logins fills when the owner adds a login "for" this plugin
   * (Slack's bot token). Absent: logins for this plugin are added on its own page only.
   */
  loginSlot?: string;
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
  /**
   * The host's services as this plugin may use them (design §5.2): bound to this space (another
   * space's `SpaceRef` throws `foreign_space`), `approvals` without `decide`, `tools.invoke`
   * without `plugin_slots`. No `provide`: process-wide services belong in `load`.
   */
  services: ScopedServices;
  /**
   * Already filtered to this space. Subscriptions made here end with the scope, and each handler
   * runs under the `event` deadline. `emit` takes only the keys in `manifest.uses.emits`, and its
   * `spaceId` is always this space.
   */
  events: EventBus;
  register: Registrar;
  /** Kernel-owned background work for this (space, plugin), stopped with the scope (contract G4). */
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
