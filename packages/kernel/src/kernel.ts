// Core kernel types (architecture 2.1, 2.2). The implementation is in runtime/.
import type { Bundle } from "./points/bundle.js";
import type { Channel } from "./points/channel.js";
import type { EndReason, Harness, RunState } from "./points/harness.js";
import type { NodeType } from "./points/node.js";
import type { PluginSecrets } from "./points/secrets.js";
import type { ToolDef } from "./points/tool.js";
import type { PluginFailureSink, PluginOp } from "./guard.js";
import type {
  HostContribution,
  Plugin,
  PluginFacts,
  PluginHealth,
  PluginManifest,
} from "./plugin.js";
import type { ApprovalStatus, Logger, PluginStatus } from "./types.js";

export interface Disposable {
  dispose(): void | Promise<void>;
}

/** A typed handle for one service. `_t` only carries the type; it is never set. */
export interface ServiceKey<T> {
  readonly id: string;
  readonly _t?: T;
}
export const serviceKey = <T>(id: string): ServiceKey<T> => ({ id });

export interface Services {
  /** Throws `ServiceTaken` if the key already has an implementation. Dispose to withdraw it. */
  provide<T>(key: ServiceKey<T>, impl: T): Disposable;
  /** Throws `ServiceMissing`. */
  get<T>(key: ServiceKey<T>): T;
  maybe<T>(key: ServiceKey<T>): T | undefined;
}

export interface SpaceRef {
  id: string;
  /** The space's Postgres schema, `space_<hex>`. */
  schemaName: string;
  slug: string;
  /** IANA zone. */
  timezone: string;
}

export interface EventBus {
  on<K extends keyof KernelEvents>(
    type: K,
    fn: (e: KernelEvents[K]) => void | Promise<void>,
  ): Disposable;
  /** Returns at once. Handlers run on the next microtask, each isolated from the others. */
  emit<K extends keyof KernelEvents>(type: K, e: KernelEvents[K]): void;
}

/**
 * A person whose act something else follows from: who they are, and whether they own the space.
 * Agents such an act brings in work without asking only when the space's owner acted (#390).
 */
export interface ActingPerson {
  userId: string;
  owner: boolean;
}

/**
 * Kernel events are notifications, never the source of truth: write the row first, then emit.
 * Plugins may add keys by declaration merging (`declare module "@polvo/kernel"`). Every payload
 * carries `spaceId`.
 */
export interface KernelEvents {
  "change_proposal.created": { spaceId: string; proposalId: string };
  /** `by`: the person who switched it on, when a person did (#390). */
  "plugin.enabled": { spaceId: string; pluginId: string; by?: ActingPerson };
  "plugin.disabled": { spaceId: string; pluginId: string };
  /** Settings were saved. If the plugin is enabled its scope was disposed and rebuilt. */
  "plugin.reconfigured": { spaceId: string; pluginId: string };
  /** A thread gained a segment, was cleared, or its list entry changed. */
  "thread.changed": { spaceId: string; threadId: string };
  /** An agent was deleted (soft: its row stays, with `deleted_at`), by the owner or a market undo. */
  "agent.deleted": { spaceId: string; agentId: string };
  /** `threadId` is null for a session outside any thread (a delegated child, a node's session). */
  "session.changed": { spaceId: string; sessionId: string; threadId: string | null };
  "run.started": {
    spaceId: string;
    sessionId: string;
    threadId: string | null;
    runId: string;
    agentId: string;
  };
  "run.finished": {
    spaceId: string;
    sessionId: string;
    threadId: string | null;
    runId: string;
    state: RunState;
    endReason: EndReason | null;
  };
  "approval.requested": { spaceId: string; approvalId: string };
  "approval.resolved": { spaceId: string; approvalId: string; status: ApprovalStatus };
  "automation.changed": { spaceId: string; automationId: string };
  "automation.run.changed": { spaceId: string; automationId: string; automationRunId: string };
  "page.changed": { spaceId: string; pageId: string };
  /** A review item was created in state open. */
  "review.requested": {
    spaceId: string;
    reviewItemId: string;
    childId: string;
    leadThreadId: string;
  };
}

export interface Kernel {
  /** Once per process. Rejects duplicate ids, the reserved id `core`, unknown `requires` and cycles. */
  load(plugins: Plugin[]): Promise<void>;
  manifests(): PluginManifest[];
  /** Reads the space's plugin state and enables what is enabled. New plugins get `defaultEnabled`. */
  openSpace(space: SpaceRef): Promise<void>;
  /** Disposes every scope of the space. Stored state is untouched. */
  closeSpace(spaceId: string): Promise<void>;
  /**
   * Persists `enabled`, then runs the plugin's `enable`. A throwing `enable` is recorded in `status`, not thrown.
   * `by`, the person switching it on, rides on `plugin.enabled`: what that brings in (a routine and
   * its agents) is their act.
   */
  enable(spaceId: string, pluginId: string, o?: { by?: ActingPerson }): Promise<void>;
  /** Disposes the scope and persists. Enabled plugins that `require` this one are disabled first. */
  disable(spaceId: string, pluginId: string): Promise<void>;
  /** Validates against the manifest's settings (throws `PluginConfigError`), persists, then restarts the scope. */
  reconfigure(spaceId: string, pluginId: string, config: Record<string, unknown>): Promise<void>;
  status(spaceId: string): PluginStatus[];
  /** Runs the plugin's `health` in this space and caches the result for `status`. Never throws for a plugin failure. */
  health(spaceId: string, pluginId: string): Promise<PluginHealth>;
  /**
   * The plugin's `settingLocks` in this space: by field key, why that toggle cannot be on now.
   * Empty when nothing is locked or the plugin has no locks. When they could not be read, every
   * toggle of the plugin, with a reason that says so.
   */
  settingLocks(spaceId: string, pluginId: string): Promise<Record<string, string>>;
  /** Runs a settings-panel button (`manifest.settings.actions`). */
  action(
    spaceId: string,
    pluginId: string,
    actionId: string,
  ): Promise<{ ok: boolean; message: string }>;
  registry(spaceId: string): Registry;
  /** What the plugins page shows about a loaded plugin, from `plugin.facts` (H-06). */
  facts(pluginId: string): PluginFacts | undefined;
  /**
   * The failure ledger (H-04). The host provides it as the `PluginFailures` service, so the tool
   * pipeline, the node runner and the intake report into the same `status`.
   */
  failures: PluginFailureSink;
  /** Counts for leak checks (the conformance suite): nothing may grow across enable/disable cycles. */
  diagnostics(): KernelDiagnostics;
  services: Services;
  events: EventBus;
  dispose(): Promise<void>;
}

export interface KernelDiagnostics {
  /** Event-bus subscriptions, all spaces. */
  listeners: number;
  /** Live scopes (plugins and host), all spaces. */
  scopes: number;
  /** Harnesses, tools, channels and node types registered, all spaces. */
  registrations: number;
  /** Pollers and one-off jobs running or scheduled, all spaces. */
  jobs: number;
}

/** Time and timers for `ctx.jobs`, injectable for tests. */
export interface JobClock {
  now(): number;
  /** The returned handle is passed back to `clearTimeout`. Real timers are `unref`'d. */
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** In [0, 1). */
  random(): number;
}

export interface Registered<T> {
  /** `core` for a host contribution. */
  pluginId: string;
  value: T;
}

/** What is registered in one space right now. A disabled plugin's contributions are not found. */
export interface Registry {
  harnesses(): Registered<Harness>[];
  harness(id: string): Harness | undefined;
  tools(): Registered<ToolDef>[];
  tool(name: string): Registered<ToolDef> | undefined;
  channels(): Registered<Channel>[];
  channel(id: string): Channel | undefined;
  nodeTypes(): Registered<NodeType>[];
  nodeType(type: string): Registered<NodeType> | undefined;
  bundles(): Registered<Bundle>[];
}

export interface StoredPluginState {
  pluginId: string;
  enabled: boolean;
  /** Non-secret settings only. Secret fields are credential rows. */
  config: Record<string, unknown>;
  /** What the plugin keeps for itself (`SpaceContext.data`). Absent: nothing. */
  data?: Record<string, unknown>;
}

/** Persistence is injected, so the kernel never imports the database. */
export interface PluginStateStore {
  list(space: SpaceRef): Promise<StoredPluginState[]>;
  /** Toggle and settings. Leaves `data` as it is. */
  save(space: SpaceRef, s: Omit<StoredPluginState, "data">): Promise<void>;
  /** Replaces the plugin's own data (`SpaceContext.data`). Leaves the rest as it is. */
  saveData(space: SpaceRef, pluginId: string, data: Record<string, unknown>): Promise<void>;
}

export interface KernelDeps {
  store: PluginStateStore;
  log: Logger;
  /** Secret access scoped to one (space, plugin). */
  secrets: (space: SpaceRef, pluginId: string) => PluginSecrets;
  /**
   * Host contributions, registered under the reserved plugin id `core` in every open space
   * (architecture 3.6: `delegate`, `wait`, `page_*`, the `core.*` nodes). Enabled before any
   * plugin, disposed after all of them, never disabled.
   */
  host?: HostContribution[];
  /** What plugins see as `HostContext.env`. Default: empty. The composition root decides what to pass. */
  env?: Readonly<Record<string, string | undefined>>;
  /**
   * Refuse (instead of only auditing) a plugin's use of a service it did not declare in
   * `manifest.uses.services`. The host sets it from `POLVO_PLUGIN_STRICT=1`.
   */
  strictPlugins?: boolean;
  /** Overrides of `PLUGIN_DEADLINE_MS` (tests use short ones). */
  deadlines?: Partial<Record<PluginOp, number>>;
  /** The clock behind `ctx.jobs`. Default: real time, `unref`'d timers. */
  jobClock?: JobClock;
}
