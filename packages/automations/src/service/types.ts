// The public types of `createAutomations`: its dependencies, inputs, views and the `Automations`
// object itself. `../automations.ts` re-exports them.
import type { Automation, AutomationNodeRun, AutomationRun } from "@polvo/db";
import type {
  ActingPerson,
  AutomationGraph,
  Bundle,
  EventBus,
  HostContribution,
  Logger,
  NodeType,
  PluginManifest,
  Registered,
  Services,
  SpaceRef,
  ToolDef,
} from "@polvo/kernel";

import type { SourceStatus, graphDiff } from "../bundles.js";
import type { EditorCatalog } from "../catalog.js";
import type { GraphIssue } from "../graph/validate.js";
import type { Runner, Timers, Transition } from "../runner/runner.js";
import type { TriggerManager } from "../triggers/manager.js";
import type { ScheduleHub } from "../triggers/schedule-hub.js";

/** What this package needs of the kernel. `Kernel` satisfies it. */
export interface KernelLike {
  registry(spaceId: string): {
    nodeTypes(): Registered<NodeType>[];
    nodeType(type: string): Registered<NodeType> | undefined;
    tools(): Registered<ToolDef>[];
    tool(name: string): Registered<ToolDef> | undefined;
    bundles(): Registered<Bundle>[];
  };
  manifests(): PluginManifest[];
  services: Services;
  events: EventBus;
}

export interface BundleDepsRequest {
  pluginId: string;
  /** The bundled automation's key. */
  key: string;
  /** Agent and skill keys the automation needs installed along with it. */
  agents: string[];
  skills: string[];
  /**
   * The person whose act brings the agents in (an install, an update or reset, switching the
   * plugin on): whoever installs them decides "Work without asking" on each new one from it
   * (#390). None when no person acted.
   */
  by?: ActingPerson;
  /**
   * A prompt step of the graph asks the main agent (`MAIN_AGENT_REF`): the space needs one, and
   * it gets `skills`. Nothing in the graph is swapped for it.
   */
  mainAgent: boolean;
  /**
   * False: a look, not a write (the update preview). Finds the agents already in the space the way
   * an install would, and creates nothing. Default true.
   */
  install?: boolean;
}

/**
 * What `bundleDeps` found or installed: agent ids by bundle key. `deleted`: keys whose agent the
 * owner deleted, by the agent's name. Such an agent is left deleted (only the owner's own add from
 * the Market brings it back, #100), so its key has no id in `agents`.
 */
export interface BundleDepsResult {
  agents: Record<string, string>;
  deleted?: Record<string, string>;
}

/** The skills of one bundled automation to bring up to their source (`refreshSkills`). */
export interface SkillRefreshRequest {
  pluginId: string;
  skills: string[];
}

/** What `refreshSkills` did: the keys it updated, and the names of edited copies it left. */
export interface SkillRefreshResult {
  updated: string[];
  edited: string[];
}

export interface AutomationsDeps {
  /** A getter, because the kernel is created with `automations.host` in its host list. */
  kernel: () => KernelLike;
  log: Logger;
  now?: () => Date;
  timers?: Timers;
  /** How often `start()` ticks. Default 30 s (architecture 9.3). */
  tickMs?: number;
  /** A schedule slot missed by less than this still fires. Default 30 minutes. */
  graceMs?: number;
  /**
   * Installs the agents and skills a bundled automation needs and answers with the installed
   * agents' ids by bundle key. Owned by whoever installs bundled agents (`apps/api`). It never
   * creates an agent the owner deleted: it names it in `deleted`. Default: no install; agents
   * already in the space are found by their source key, oldest first.
   */
  bundleDeps?: (space: SpaceRef, req: BundleDepsRequest) => Promise<BundleDepsResult>;
  /**
   * Brings the installed copies of a bundled automation's skills up to their source, as the
   * Market's Update would: an untouched copy with a newer version takes it; a copy the owner
   * edited is left as it is and named in `edited`. A skill not installed is skipped. Owned by
   * whoever installs bundled skills (`apps/api`). Default: nothing is updated, nothing is named.
   * Used when a routine moves off a retired tool (#643), so it never runs under an older skill.
   */
  refreshSkills?: (space: SpaceRef, req: SkillRefreshRequest) => Promise<SkillRefreshResult>;
  /** Test hook, passed to the runner. */
  onTransition?: (t: Transition) => void;
  /** A trigger's `arm` that takes longer fails. Default `PLUGIN_DEADLINE_MS["trigger.arm"]` (10 s). */
  armTimeoutMs?: number;
}

export interface AutomationInput {
  name: string;
  description?: string;
  /** Default: an empty graph. */
  graph?: unknown;
  /** Default false. An automation with errors cannot be switched on. */
  enabled?: boolean;
  /** Micro-USD per day. Null: the space's default. */
  dailyCapMicrousd?: number | null;
  /**
   * The person saving it. Recorded as `updatedBy` (and `enabledBy` when it switches on); none
   * records null, so a routine saved without one never gets the agent's computer.
   */
  by?: { userId: string };
}
export type AutomationPatch = Partial<AutomationInput>;

export interface AutomationView {
  automation: Automation;
  /** Problems of the saved graph, each pointing at a node where it can. */
  issues: GraphIssue[];
  /** No error among the issues: it can be switched on and run. */
  runnable: boolean;
  /** One line about the trigger: "Every day at 08:00" (AUTO-18). */
  triggerSummary: string;
  /** When it fires next. Null when it is off or its trigger has no known next time. */
  nextRunAt: Date | null;
  /** The trigger is listening in this process. */
  armed: boolean;
  /** Set when it is switched on but its trigger could not be armed. */
  armError: string | null;
  /** Where it came from, for one installed from a plugin. */
  source: SourceStatus | null;
}

export interface RunDetail {
  run: AutomationRun;
  /** One row per node of the run's graph snapshot, in creation order. */
  nodes: AutomationNodeRun[];
  /** The graph the run executes: a snapshot, not the automation's current graph. */
  graph: AutomationGraph;
  /** The output of the last step that succeeded: what the run produced. */
  result: { nodeId: string; output: unknown } | null;
  /** Approvals the run is waiting on, as node id and approval id. */
  waitingOn: { nodeId: string; kind: string; ref: string }[];
}

export interface BundledView {
  pluginId: string;
  key: string;
  version: number;
  name: string;
  summary: string;
  tags: string[];
  /** The installed copy's id, when there is one. */
  installedId: string | null;
}

/** Which instance of a bundled automation to install, and what fills its `$param` slots (G10). */
export interface InstanceInput {
  pluginId: string;
  /** The bundled automation's key, e.g. `github/review-prs`. */
  key: string;
  /** One copy per instance, e.g. a repo's full name. 1 to 200 characters, no outer spaces. */
  instance: string;
  /** Values for the entry's `{ "$param": name }` slots. Stored with the copy. */
  params: Record<string, unknown>;
  /** The person whose act installs it: handed to `bundleDeps` only, never recorded as a save. */
  by?: ActingPerson;
}

/** An installed instance of a bundled automation (G10). */
export interface InstanceView extends AutomationView {
  instance: string;
  /** The params its slots were last filled from. */
  params: Record<string, unknown>;
  /**
   * The owner changed it since it was installed, re-parameterised or reset (`source.edited`).
   * A customised instance is never re-rendered without `resetInstance`.
   */
  customised: boolean;
}

export interface UpdatePreview {
  source: SourceStatus;
  current: { name: string; description: string; graph: AutomationGraph };
  incoming: { name: string; description: string; graph: AutomationGraph };
  /** Step ids that the update adds, removes or changes. */
  diff: ReturnType<typeof graphDiff>;
}

export interface Automations {
  /** Hand this to `createKernel({ host: [...] })`: it registers the `core.*` node types. */
  host: HostContribution;
  /** After `kernel.openSpace(space)`: recovers runs left open, then arms the triggers. */
  openSpace(space: SpaceRef): Promise<void>;
  closeSpace(spaceId: string): Promise<void>;
  /** Starts the 30 s tick. */
  start(): void;
  /** Stops ticking and listening. Runs in flight are left for the next boot to recover. */
  stop(): Promise<void>;
  /** One pass by hand: schedules, then recovery and upkeep of every open space. */
  tick(): Promise<void>;
  /** Resolves when nothing is in flight. For tests and a graceful shutdown. */
  idle(): Promise<void>;

  /** The node-type catalog the editor renders. */
  catalog(space: SpaceRef): EditorCatalog;
  /** Checks a graph without saving it. */
  validate(space: SpaceRef, graph: unknown): Promise<GraphIssue[]>;

  list(space: SpaceRef): Promise<AutomationView[]>;
  get(space: SpaceRef, automationId: string): Promise<AutomationView | null>;
  create(space: SpaceRef, input: AutomationInput): Promise<AutomationView>;
  /** Saves any of name, description, graph, enabled, cap. Throws `invalid_graph` with the issues. */
  update(space: SpaceRef, automationId: string, patch: AutomationPatch): Promise<AutomationView>;
  /** Soft delete. Cancels its runs in progress. */
  remove(space: SpaceRef, automationId: string, by: { userId: string }): Promise<boolean>;

  /** Starts a run by hand, whatever the trigger and whether or not it is switched on (AUTO-9). */
  runNow(
    space: SpaceRef,
    automationId: string,
    by: { userId: string; note?: string },
  ): Promise<AutomationRun>;
  /** Newest first. */
  listRuns(space: SpaceRef, automationId: string, limit?: number): Promise<AutomationRun[]>;
  getRun(space: SpaceRef, automationRunId: string): Promise<RunDetail | null>;
  cancelRun(
    space: SpaceRef,
    automationRunId: string,
    by: { userId: string },
  ): Promise<AutomationRun>;
  /** A new run that reuses what succeeded and starts again from what did not (AUTO-12). */
  retryRun(
    space: SpaceRef,
    automationRunId: string,
    by: { userId: string },
  ): Promise<AutomationRun>;

  /** Bundled automations the space's enabled plugins offer, and which are installed. */
  bundled(space: SpaceRef): Promise<BundledView[]>;
  /**
   * Installs a bundled automation, switched off. Returns the existing copy if there is one. `by`:
   * the person installing it, handed to `bundleDeps` with the agents it needs.
   */
  install(
    space: SpaceRef,
    pluginId: string,
    key: string,
    o?: { by?: ActingPerson },
  ): Promise<AutomationView>;
  /** What replacing an installed copy with its source would change. */
  previewUpdate(space: SpaceRef, automationId: string): Promise<UpdatePreview>;
  /**
   * Replaces an installed copy with its source. An edited copy needs `force` (PLG-7). An
   * instance is re-rendered with its stored params. `by`: the person updating, recorded as
   * `updatedBy` (none: null), as for any save, and handed to `bundleDeps`.
   */
  updateFromSource(
    space: SpaceRef,
    automationId: string,
    o?: { force?: boolean; by?: ActingPerson },
  ): Promise<AutomationView>;

  /**
   * Installs one instance of a bundled automation, switched off, with its `$param` slots filled
   * from `params` and then its agent keys swapped for ids. It starts unedited. When the instance
   * exists already (on or off) it is returned unchanged: re-parameterise it with
   * `updateInstanceParams`. A slot with no value in `params` is `invalid_input` (G10).
   */
  installInstance(space: SpaceRef, q: InstanceInput): Promise<InstanceView>;
  /**
   * Re-renders an instance from its source with new params, keeping it on or off (switched off
   * if the result cannot run). Unchanged params write nothing. Throws `edited` when the owner
   * customised it: they keep their changes until `resetInstance`.
   */
  updateInstanceParams(
    space: SpaceRef,
    automationId: string,
    params: Record<string, unknown>,
    o?: { by?: ActingPerson },
  ): Promise<InstanceView>;
  /** Installed instances of a plugin, on and off, filtered by key and instance. */
  listInstances(
    space: SpaceRef,
    q: { pluginId: string; key?: string; instance?: string },
  ): Promise<InstanceView[]>;
  /**
   * Back to the plugin's version: discards the owner's edits and re-renders from the source
   * with the stored params, or with `params` when given. Keeps it on or off, unless the result
   * cannot run.
   */
  resetInstance(
    space: SpaceRef,
    automationId: string,
    o?: { params?: Record<string, unknown>; by?: ActingPerson },
  ): Promise<InstanceView>;
  /**
   * Switches an automation on (it must be runnable) or off, and re-arms its trigger. Nothing is
   * ever deleted this way: an instance switched off keeps its history and its edits.
   */
  setEnabled(space: SpaceRef, automationId: string, enabled: boolean): Promise<AutomationView>;
  /** Ids of the automations that need this plugin, for `PluginStatus.requiredBy`. */
  requiredBy(space: SpaceRef, pluginId: string): Promise<string[]>;

  /** The parts, for tests and for callers that need more than the front door. */
  runner: Runner;
  triggers: TriggerManager;
  hub: ScheduleHub;
}
