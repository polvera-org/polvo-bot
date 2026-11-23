// The package's front door. `createAutomations` wires the runner, the trigger manager, the
// schedule hub and the core node types together, and offers what `apps/api` calls: list, save,
// validate, run now, run history, the node-type catalog, bundled installs.
//
// It reaches the engine only through the kernel (`services`, `events`, `registry`) and the
// database only through `@polvo/db` repositories.
import { randomUUID } from "node:crypto";

import {
  createAutomation,
  createNodeRuns,
  deleteAutomation,
  disableAutomationsRequiring,
  findBundledCopy,
  getAutomation,
  getAutomationRun,
  getLatestAutomationRun,
  isUniqueViolation,
  listActiveAutomationRuns,
  listAgents,
  listAutomationInstances,
  listAutomationRuns,
  listAutomations,
  listNodeRuns,
  listWorkspaces,
  setAutomationEnabled,
  updateAutomation,
  updateNodeRun,
  withSpaceDb,
  type Automation,
  type AutomationNodeRun,
  type AutomationRun,
} from "@polvo/db";
import {
  Sessions,
  canonicalJson,
  type AutomationGraph,
  type Bundle,
  type Disposable,
  type EventBus,
  type HostContribution,
  type Logger,
  type NodeType,
  type PluginManifest,
  type Registered,
  type Services,
  type SpaceRef,
  type ToolDef,
} from "@polvo/kernel";

import {
  automationHash,
  bundledAutomations,
  graphDiff,
  instanceName,
  renderParams,
  sourceStatus,
  withAgentIds,
  type SourceStatus,
} from "./bundles.js";
import { editorCatalog, type EditorCatalog } from "./catalog.js";
import { AutomationError, errorText } from "./errors.js";
import { topoOrder, topology } from "./graph/topology.js";
import {
  graphFacts,
  isRunnable,
  issuesText,
  readGraph,
  validateGraph,
  type GraphIssue,
} from "./graph/validate.js";
import { createCoreNodes } from "./nodes/index.js";
import { extrasOf, type NodeWithExtras, type SpaceLookup } from "./nodes/extras.js";
import { MAX_PARALLEL } from "./runner/plan.js";
import {
  OUTPUT_LIMIT_BYTES,
  createRunner,
  realTimers,
  type Runner,
  type Timers,
  type Transition,
} from "./runner/runner.js";
import { createTriggerManager, type TriggerManager } from "./triggers/manager.js";
import { createScheduleHub, type ScheduleHub } from "./triggers/schedule-hub.js";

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
   * agents' ids by bundle key. Owned by whoever installs bundled agents (`apps/api`). Default:
   * no install; agents already in the space are found by their source key.
   */
  bundleDeps?: (
    space: SpaceRef,
    req: BundleDepsRequest,
  ) => Promise<{ agents: Record<string, string> }>;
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
  /** Installs a bundled automation, switched off. Returns the existing copy if there is one. */
  install(space: SpaceRef, pluginId: string, key: string): Promise<AutomationView>;
  /** What replacing an installed copy with its source would change. */
  previewUpdate(space: SpaceRef, automationId: string): Promise<UpdatePreview>;
  /**
   * Replaces an installed copy with its source. An edited copy needs `force` (PLG-7). An
   * instance is re-rendered with its stored params.
   */
  updateFromSource(
    space: SpaceRef,
    automationId: string,
    o?: { force?: boolean },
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
    o?: { params?: Record<string, unknown> },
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

const tenantOf = (space: SpaceRef) => ({ spaceId: space.id, schemaName: space.schemaName });
const EMPTY_GRAPH: AutomationGraph = { nodes: [], edges: [] };
const RETRYABLE_RUNS: readonly string[] = ["failed", "partial", "cancelled"];

export function createAutomations(deps: AutomationsDeps): Automations {
  const now = deps.now ?? (() => new Date());
  const log = deps.log;
  const kernel = deps.kernel;
  const spaces = new Map<string, SpaceRef>();
  const subscriptions: Disposable[] = [];
  const pending = new Set<Promise<unknown>>();
  let interval: NodeJS.Timeout | null = null;
  let stopped = false;

  /** What is registered in a space right now. A closed space has nothing. */
  function lookup(spaceId: string): SpaceLookup {
    const names = new Map(
      kernel()
        .manifests()
        .map((m) => [m.id, m.name]),
    );
    const registry = () => {
      try {
        return kernel().registry(spaceId);
      } catch {
        return null;
      }
    };
    return {
      nodeType: (type) => registry()?.nodeType(type),
      tool: (name) => registry()?.tool(name),
      pluginName: (id) => names.get(id),
    };
  }

  /** The lookup plus what only the database knows: which agents and workspaces exist. */
  async function fullLookup(space: SpaceRef): Promise<SpaceLookup> {
    const { agents, workspaces } = await withSpaceDb(tenantOf(space), async (db) => ({
      agents: new Set((await listAgents(db)).map((a) => a.id)),
      workspaces: new Set((await listWorkspaces(db)).map((w) => w.id)),
    }));
    return {
      ...lookup(space.id),
      agentExists: (id) => agents.has(id),
      workspaceExists: (id) => workspaces.has(id),
    };
  }

  /** When this process last saved each automation, so its schedule starts from that moment. */
  const touched = new Map<string, Date>();
  const rearm = (space: SpaceRef, automationId: string): Promise<void> => {
    touched.set(automationId, now());
    return triggers.rearm(space, automationId);
  };

  const hub = createScheduleHub({
    now,
    log,
    ...(deps.graceMs !== undefined ? { graceMs: deps.graceMs } : {}),
    // After a restart a schedule continues from its last recorded slot, but never from before
    // the owner last changed the automation: switching it on does not replay the past.
    cursor: (space, automationId) =>
      withSpaceDb(tenantOf(space), async (db) => {
        const automation = await getAutomation(db, automationId);
        if (!automation) return null;
        const last = await getLatestAutomationRun(db, automationId, {
          triggerType: "core.schedule",
        });
        const slot = last ? new Date(last.triggerKey) : null;
        // Changed in this process: by this process's clock. Otherwise by the row.
        const since = touched.get(automationId) ?? automation.updatedAt;
        return slot && !Number.isNaN(slot.getTime()) && slot > since ? slot : since;
      }),
  });
  const coreNodes: NodeWithExtras[] = createCoreNodes({ hub });

  const runner = createRunner({
    get services() {
      return kernel().services;
    },
    get events() {
      return kernel().events;
    },
    lookup,
    log,
    now,
    timers: deps.timers ?? realTimers,
    ...(deps.onTransition ? { onTransition: deps.onTransition } : {}),
  });
  const triggers = createTriggerManager({
    get services() {
      return kernel().services;
    },
    get events() {
      return kernel().events;
    },
    lookup,
    runner,
    log,
    now,
    ...(deps.armTimeoutMs !== undefined ? { armTimeoutMs: deps.armTimeoutMs } : {}),
  });

  const emitChanged = (space: SpaceRef, automationId: string): void =>
    kernel().events.emit("automation.changed", { spaceId: space.id, automationId });

  /** Background work started by an event: tracked, so `idle()` waits for it. */
  function later(what: string, fn: () => Promise<unknown>): void {
    if (stopped) return;
    const p = fn().catch((err) => {
      log.error({ error: errorText(err) }, `automations: ${what} failed`);
    });
    pending.add(p);
    void p.then(() => pending.delete(p));
  }

  function wire(): void {
    if (subscriptions.length > 0) return;
    const events = kernel().events;
    const inSpace =
      <E extends { spaceId: string }>(
        what: string,
        fn: (space: SpaceRef, e: E) => Promise<unknown>,
      ) =>
      (e: E) => {
        const space = spaces.get(e.spaceId);
        if (space) later(what, () => fn(space, e));
      };
    subscriptions.push(
      // Shortcuts only: `tick()` finds the same things from the rows.
      events.on(
        "run.finished",
        inSpace("waking a step after its agent run", (space, e) =>
          runner.wakeBy(space, "run", e.runId),
        ),
      ),
      events.on(
        "approval.resolved",
        inSpace("waking a step after its approval", (space, e) =>
          runner.wakeBy(space, "approval", e.approvalId),
        ),
      ),
      events.on(
        "plugin.disabled",
        inSpace("switching off automations of a disabled plugin", (space, e) =>
          pluginDisabled(space, e.pluginId),
        ),
      ),
      events.on(
        "plugin.enabled",
        inSpace("installing a plugin's automations", (space, e) =>
          pluginEnabled(space, e.pluginId),
        ),
      ),
      events.on(
        "plugin.reconfigured",
        inSpace("re-arming triggers of a reconfigured plugin", (space, e) =>
          triggers.rearmPlugin(space, e.pluginId),
        ),
      ),
    );
  }

  // ---------- views ----------

  function viewOf(space: SpaceRef, automation: Automation, env: SpaceLookup): AutomationView {
    const issues = validateGraph(automation.graph, env);
    const facts = graphFacts(automation.graph, env);
    const triggerType = facts.trigger ? env.nodeType(facts.trigger.type)?.value : undefined;
    let nextRunAt: Date | null = null;
    if (automation.enabled && facts.trigger && triggerType)
      nextRunAt =
        extrasOf(triggerType).nextFire?.(facts.trigger.config, now(), space.timezone) ?? null;
    let bundles: Registered<Bundle>[] = [];
    try {
      bundles = kernel().registry(space.id).bundles();
    } catch {
      // A closed space offers no bundles; the source then reads as unavailable.
    }
    return {
      automation,
      issues,
      runnable: isRunnable(issues),
      triggerSummary: facts.triggerSummary,
      nextRunAt,
      armed: triggers.isArmed(space.id, automation.id),
      armError: triggers.armError(space.id, automation.id) ?? null,
      source: sourceStatus(automation, bundles),
    };
  }

  async function mustGet(space: SpaceRef, automationId: string): Promise<Automation> {
    const automation = await withSpaceDb(tenantOf(space), (db) => getAutomation(db, automationId));
    if (!automation || automation.deletedAt)
      throw new AutomationError("not_found", "That automation does not exist in this space.");
    return automation;
  }

  // ---------- saving ----------

  function checkInput(patch: AutomationPatch): void {
    if (patch.name !== undefined && (patch.name.trim() === "" || patch.name.length > 120))
      throw new AutomationError(
        "invalid_input",
        "An automation needs a name of 1 to 120 characters.",
      );
    if (patch.description !== undefined && patch.description.length > 2000)
      throw new AutomationError("invalid_input", "The description holds at most 2000 characters.");
    const cap = patch.dailyCapMicrousd;
    if (cap !== undefined && cap !== null && (!Number.isInteger(cap) || cap < 0))
      throw new AutomationError(
        "invalid_input",
        "The daily budget is a whole number of millionths of a dollar, zero or more.",
      );
  }

  /** A graph that is not even a graph is never stored; everything else may be saved as a draft. */
  function refuseUnreadable(issues: GraphIssue[]): void {
    const fatal = issues.filter((i) => i.code === "malformed" || i.code === "too_large");
    if (fatal.length > 0) throw new AutomationError("invalid_graph", issuesText(fatal), fatal);
  }

  function refuseIfOn(name: string, issues: GraphIssue[]): void {
    const errors = issues.filter((i) => i.severity === "error");
    if (errors.length === 0) return;
    throw new AutomationError(
      "invalid_graph",
      `"${name}" cannot be switched on yet. ${issuesText(errors)} You can save it as a draft while it is switched off.`,
      errors,
    );
  }

  async function ensureThread(space: SpaceRef, automationId: string): Promise<void> {
    try {
      // So the routine shows in the chat list the moment it is switched on (AUTO-14).
      await kernel().services.get(Sessions).routineThread(space, automationId);
    } catch (err) {
      log.warn(
        { automationId, error: errorText(err) },
        "automations: could not open the routine's thread",
      );
    }
  }

  async function create(space: SpaceRef, input: AutomationInput): Promise<AutomationView> {
    checkInput(input);
    const env = await fullLookup(space);
    const graph = input.graph ?? EMPTY_GRAPH;
    const issues = validateGraph(graph, env);
    refuseUnreadable(issues);
    if (input.enabled) refuseIfOn(input.name, issues);
    const facts = graphFacts(graph, env);
    const name = input.name.trim();
    const description = input.description ?? "";
    const automation = await withSpaceDb(tenantOf(space), (db) =>
      createAutomation(db, {
        name,
        description,
        enabled: input.enabled ?? false,
        graph: readGraph(graph),
        triggerType: facts.triggerType,
        requiresPlugins: facts.requiresPlugins,
        dailyCapMicrousd: input.dailyCapMicrousd ?? null,
        contentHash: automationHash({ name, description, graph }),
        updatedBy: input.by?.userId ?? null,
        enabledBy: input.enabled ? (input.by?.userId ?? null) : null,
      }),
    );
    if (automation.enabled) await ensureThread(space, automation.id);
    await rearm(space, automation.id);
    emitChanged(space, automation.id);
    return viewOf(space, automation, env);
  }

  async function update(
    space: SpaceRef,
    automationId: string,
    patch: AutomationPatch,
  ): Promise<AutomationView> {
    checkInput(patch);
    // Slots that came due under the old settings fire before the settings change.
    await hub.tick();
    const current = await mustGet(space, automationId);
    const env = await fullLookup(space);
    const graph = patch.graph ?? current.graph;
    const name = patch.name?.trim() ?? current.name;
    const description = patch.description ?? current.description;
    const enabled = patch.enabled ?? current.enabled;
    const issues = validateGraph(graph, env);
    refuseUnreadable(issues);
    if (enabled) refuseIfOn(name, issues);
    const facts = graphFacts(graph, env);
    const stored = readGraph(graph);
    const graphChanged = canonicalJson(stored) !== canonicalJson(readGraph(current.graph));
    const saved = await withSpaceDb(tenantOf(space), async (db) => {
      let row = await updateAutomation(db, automationId, {
        name,
        description,
        // Only a real change of the graph bumps the version (9.6).
        ...(graphChanged ? { graph: stored } : {}),
        triggerType: facts.triggerType,
        requiresPlugins: facts.requiresPlugins,
        ...(patch.dailyCapMicrousd !== undefined
          ? { dailyCapMicrousd: patch.dailyCapMicrousd }
          : {}),
        contentHash: automationHash({ name, description, graph: stored }),
        updatedBy: patch.by?.userId ?? null,
      });
      // A save by a named person with the routine on stamps them as its switcher-on too, so an
      // owner's save of an existing routine restores its computer without an off/on toggle.
      if (row && (enabled !== current.enabled || (enabled && patch.by)))
        row = await setAutomationEnabled(db, automationId, enabled, null, patch.by?.userId ?? null);
      return row;
    });
    if (!saved)
      throw new AutomationError("not_found", "That automation does not exist in this space.");
    if (saved.enabled && !current.enabled) await ensureThread(space, saved.id);
    await rearm(space, saved.id);
    emitChanged(space, saved.id);
    return viewOf(space, saved, env);
  }

  async function remove(
    space: SpaceRef,
    automationId: string,
    by: { userId: string },
  ): Promise<boolean> {
    const { removed, active } = await withSpaceDb(tenantOf(space), async (db) => ({
      active: await listActiveAutomationRuns(db, automationId),
      removed: await deleteAutomation(db, automationId),
    }));
    if (!removed) return false;
    await rearm(space, automationId);
    for (const run of active) {
      try {
        await runner.cancel(space, run.id, by);
      } catch (err) {
        log.warn(
          { automationRunId: run.id, error: errorText(err) },
          "automations: could not cancel a run of a deleted automation",
        );
      }
    }
    emitChanged(space, automationId);
    return true;
  }

  // ---------- runs ----------

  async function runNow(
    space: SpaceRef,
    automationId: string,
    by: { userId: string; note?: string },
  ): Promise<AutomationRun> {
    const automation = await mustGet(space, automationId);
    const env = await fullLookup(space);
    const errors = validateGraph(automation.graph, env).filter((i) => i.severity === "error");
    if (errors.length > 0)
      throw new AutomationError(
        "invalid_graph",
        `"${automation.name}" cannot run yet. ${issuesText(errors)}`,
        errors,
      );
    const { trigger } = graphFacts(automation.graph, env);
    const triggerType = trigger ? env.nodeType(trigger.type)?.value : undefined;
    const at = now();
    // The trigger's own fields first, so references to them still resolve on a run by hand.
    const payload = {
      ...(trigger && triggerType
        ? (extrasOf(triggerType).manualPayload?.(trigger.config, at) ?? {})
        : {}),
      by: by.userId,
      ...(by.note ? { note: by.note } : {}),
      text: by.note ?? "",
      firedAt: at.toISOString(),
      manual: true,
    };
    const fired = await triggers.fire(space, automationId, {
      triggerType: "core.manual",
      key: `manual:${randomUUID()}`,
      payload,
      onBusy: "refuse",
      evenIfDisabled: true,
      firedBy: by.userId,
    });
    if (!fired)
      throw new AutomationError("not_found", "That automation does not exist in this space.");
    return fired.run;
  }

  async function getRun(space: SpaceRef, automationRunId: string): Promise<RunDetail | null> {
    const loaded = await withSpaceDb(tenantOf(space), async (db) => {
      const run = await getAutomationRun(db, automationRunId);
      return run ? { run, nodes: await listNodeRuns(db, automationRunId) } : null;
    });
    if (!loaded) return null;
    const graph = readGraph(loaded.run.graph);
    const targets = new Set(graph.edges.map((e) => e.target));
    // The last step that succeeded, in the order the graph runs.
    const succeeded = new Map(
      loaded.nodes.filter((n) => n.status === "succeeded").map((n) => [n.nodeId, n]),
    );
    const last = topoOrder(graph)
      .order.filter((id) => targets.has(id) && succeeded.has(id))
      .map((id) => succeeded.get(id)!)
      .at(-1);
    return {
      ...loaded,
      graph,
      result: last ? { nodeId: last.nodeId, output: last.output } : null,
      waitingOn: loaded.nodes
        .filter((n) => n.status === "waiting" && n.waitKind && n.waitRef)
        .map((n) => ({ nodeId: n.nodeId, kind: n.waitKind!, ref: n.waitRef! })),
    };
  }

  async function retryRun(
    space: SpaceRef,
    automationRunId: string,
    by: { userId: string },
  ): Promise<AutomationRun> {
    const old = await withSpaceDb(tenantOf(space), async (db) => {
      const run = await getAutomationRun(db, automationRunId);
      return run ? { run, nodes: await listNodeRuns(db, automationRunId) } : null;
    });
    if (!old) throw new AutomationError("not_found", "That run does not exist.");
    if (!RETRYABLE_RUNS.includes(old.run.status))
      throw new AutomationError(
        "wrong_state",
        old.run.status === "succeeded"
          ? "That run succeeded, so there is nothing to retry. Use Run now for a fresh run."
          : `That run is ${old.run.status}; only a failed, partial or cancelled run can be retried.`,
      );
    const automation = await mustGet(space, old.run.automationId);
    const env = await fullLookup(space);
    const errors = validateGraph(automation.graph, env).filter((i) => i.severity === "error");
    if (errors.length > 0)
      throw new AutomationError(
        "invalid_graph",
        `"${automation.name}" cannot run as it is now. ${issuesText(errors)}`,
        errors,
      );

    const oldGraph = readGraph(old.run.graph);
    const oldRows = new Map(old.nodes.map((n) => [n.nodeId, n]));
    const definition = (graph: AutomationGraph, id: string): string => {
      const node = graph.nodes.find((n) => n.id === id);
      const incoming = graph.edges
        .filter((e) => e.target === id)
        .map((e) => `${e.source}:${e.sourcePort ?? "out"}`)
        .sort();
      return canonicalJson({
        type: node?.type ?? null,
        config: node?.config ?? null,
        policy: node?.policy ?? null,
        incoming,
      });
    };
    const fired = await triggers.fire(space, automation.id, {
      triggerType: old.run.triggerType,
      key: `retry:${old.run.id}:${randomUUID()}`,
      payload: old.run.triggerPayload,
      onBusy: "refuse",
      evenIfDisabled: true,
      retryOf: old.run.id,
      // The retrier, not whoever started the first run (its payload's `by`), is recorded.
      firedBy: by.userId,
      async seed(db, run) {
        // The new run executes the automation as it is now. A step keeps its earlier result
        // when it succeeded, it is unchanged, and so is everything that leads into it.
        const graph = readGraph(run.graph);
        const { parents } = topology(graph);
        const reused = new Set<string>();
        await createNodeRuns(
          db,
          run.id,
          graph.nodes.map((n) => n.id),
        );
        for (const id of topoOrder(graph).order) {
          const before = oldRows.get(id);
          if (before?.status !== "succeeded") continue;
          if (definition(graph, id) !== definition(oldGraph, id)) continue;
          if (!(parents.get(id) ?? []).every((p) => reused.has(p))) continue;
          reused.add(id);
          await updateNodeRun(db, run.id, id, {
            status: "succeeded",
            attempt: before.attempt,
            input: before.input,
            output: before.output,
            port: before.port,
            startedAt: before.startedAt,
            finishedAt: before.finishedAt,
          });
        }
      },
    });
    if (!fired)
      throw new AutomationError("not_found", "That automation does not exist in this space.");
    return fired.run;
  }

  // ---------- plugins and bundles ----------

  async function pluginDisabled(space: SpaceRef, pluginId: string): Promise<void> {
    const name = lookup(space.id).pluginName?.(pluginId) ?? pluginId;
    const rows = await withSpaceDb(tenantOf(space), (db) =>
      disableAutomationsRequiring(
        db,
        pluginId,
        `Switched off because the ${name} plugin was switched off. Switch the plugin on, then switch this automation on again.`,
      ),
    );
    for (const row of rows) {
      await rearm(space, row.id);
      emitChanged(space, row.id);
    }
  }

  async function pluginEnabled(space: SpaceRef, pluginId: string): Promise<void> {
    const entries = bundledAutomations(kernel().registry(space.id).bundles()).filter(
      (b) => b.pluginId === pluginId && b.entry.installOnEnable,
    );
    for (const b of entries) await install(space, pluginId, b.entry.key);
  }

  const defaultBundleDeps: NonNullable<AutomationsDeps["bundleDeps"]> = async (space, req) => {
    const installed = await withSpaceDb(tenantOf(space), (db) => listAgents(db));
    const agents: Record<string, string> = {};
    for (const key of req.agents) {
      const match =
        installed.find((a) => a.sourcePlugin === req.pluginId && a.sourceKey === key) ??
        installed.find((a) => a.sourceKey === key);
      if (match) agents[key] = match.id;
    }
    return { agents };
  };

  /** The space's bundles; none for a closed space. */
  function bundlesOf(space: SpaceRef): Registered<Bundle>[] {
    try {
      return kernel().registry(space.id).bundles();
    } catch {
      return [];
    }
  }

  /**
   * A bundled automation as it would be installed: `$param` slots filled (an instance's params,
   * or none for the single copy), then agent keys swapped for ids (G10).
   */
  async function sourceOf(
    space: SpaceRef,
    pluginId: string,
    key: string,
    inst: { instance: string; params: Record<string, unknown> } | null = null,
  ) {
    const found = bundledAutomations(bundlesOf(space)).find(
      (b) => b.pluginId === pluginId && b.entry.key === key,
    );
    if (!found)
      throw new AutomationError(
        "not_found",
        `The plugin "${pluginId}" offers no automation "${key}" in this space. Is the plugin switched on?`,
      );
    const rendered = renderParams(found.entry.graph, inst?.params ?? {});
    if (rendered.missing.length > 0)
      throw new AutomationError(
        "invalid_input",
        inst
          ? `"${found.entry.name}" for ${inst.instance} needs a value for ${rendered.missing.join(", ")}.`
          : `"${found.entry.name}" is installed once per instance with its own settings (${rendered.missing.join(", ")}), not on its own.`,
      );
    const { agents } = await (deps.bundleDeps ?? defaultBundleDeps)(space, {
      pluginId,
      key,
      agents: found.entry.agents ?? [],
      skills: found.entry.skills ?? [],
    });
    const graph = withAgentIds(rendered.graph, agents);
    const name = inst ? instanceName(found.entry.name, inst.instance) : found.entry.name;
    const description = found.entry.summary;
    return {
      entry: found.entry,
      graph,
      name,
      description,
      hash: automationHash({ name, description, graph }),
    };
  }

  const findInstalled = (space: SpaceRef, pluginId: string, key: string) =>
    withSpaceDb(tenantOf(space), (db) => findBundledCopy(db, pluginId, key, null));

  async function install(space: SpaceRef, pluginId: string, key: string): Promise<AutomationView> {
    const existing = await findInstalled(space, pluginId, key);
    if (existing) return viewOf(space, existing, await fullLookup(space));
    const source = await sourceOf(space, pluginId, key);
    const env = await fullLookup(space);
    const facts = graphFacts(source.graph, env);
    let automation: Automation;
    try {
      automation = await withSpaceDb(tenantOf(space), (db) =>
        createAutomation(db, {
          name: source.name,
          description: source.description,
          // Installed switched off, so nothing spends money until the owner says so (AUTO-19).
          enabled: false,
          graph: source.graph,
          triggerType: facts.triggerType,
          requiresPlugins: facts.requiresPlugins,
          sourcePlugin: pluginId,
          sourceKey: key,
          sourceVersion: String(source.entry.version),
          sourceHash: source.hash,
          contentHash: source.hash,
        }),
      );
    } catch (err) {
      // Two installs at once: the unique index let one through; hand back that one.
      const raced = isUniqueViolation(err) ? await findInstalled(space, pluginId, key) : undefined;
      if (!raced) throw err;
      automation = raced;
    }
    emitChanged(space, automation.id);
    return viewOf(space, automation, env);
  }

  async function previewUpdate(space: SpaceRef, automationId: string): Promise<UpdatePreview> {
    const automation = await mustGet(space, automationId);
    const status = sourceStatus(automation, bundlesOf(space));
    if (!status || status.latestVersion === null)
      throw new AutomationError(
        "not_found",
        status
          ? `The plugin "${status.plugin}" is switched off or no longer offers this automation, so there is nothing to update from.`
          : "This automation was made by hand; it has no source to update from.",
      );
    const source = await sourceOf(space, status.plugin, status.key, instanceOf(automation));
    return {
      source: status,
      current: {
        name: automation.name,
        description: automation.description,
        graph: readGraph(automation.graph),
      },
      incoming: { name: source.name, description: source.description, graph: source.graph },
      diff: graphDiff(automation.graph, source.graph),
    };
  }

  async function updateFromSource(
    space: SpaceRef,
    automationId: string,
    o: { force?: boolean } = {},
  ): Promise<AutomationView> {
    const automation = await mustGet(space, automationId);
    const preview = await previewUpdate(space, automationId);
    if (preview.source.edited && !o.force)
      throw new AutomationError(
        "edited",
        `"${automation.name}" was changed after it was installed. Updating replaces those changes with the plugin's version. Look at the difference first, then update on purpose.`,
      );
    const { saved, env } = await replaceWithSource(space, automation);
    return viewOf(space, saved, env);
  }

  /**
   * Writes the source's current version over an installed copy: the latest bundled graph, an
   * instance's slots filled from `params` (default: its stored params). The caller has decided
   * the owner's edits may go.
   */
  async function replaceWithSource(
    space: SpaceRef,
    automation: Automation,
    params?: Record<string, unknown>,
  ): Promise<{ saved: Automation; env: SpaceLookup }> {
    if (!automation.sourcePlugin || !automation.sourceKey)
      throw new AutomationError(
        "not_found",
        "This automation was made by hand; it has no source to update from.",
      );
    const inst = instanceOf(automation, params);
    const source = await sourceOf(space, automation.sourcePlugin, automation.sourceKey, inst);
    const env = await fullLookup(space);
    const facts = graphFacts(source.graph, env);
    const runnable = isRunnable(validateGraph(source.graph, env));
    const saved = await withSpaceDb(tenantOf(space), async (db) => {
      let row = await updateAutomation(db, automation.id, {
        name: source.name,
        description: source.description,
        graph: source.graph,
        triggerType: facts.triggerType,
        requiresPlugins: facts.requiresPlugins,
        sourceVersion: String(source.entry.version),
        sourceHash: source.hash,
        contentHash: source.hash,
        ...(inst ? { sourceParams: inst.params } : {}),
      });
      // An update never leaves something running that can no longer run.
      if (row?.enabled && !runnable)
        row = await setAutomationEnabled(
          db,
          automation.id,
          false,
          "Switched off after an update: the new version needs setting up before it can run.",
        );
      return row;
    });
    if (!saved)
      throw new AutomationError("not_found", "That automation does not exist in this space.");
    await rearm(space, saved.id);
    emitChanged(space, saved.id);
    return { saved, env };
  }

  // ---------- instances (G10) ----------

  /** Stored params, read defensively: anything but a plain object reads as none. */
  function paramsOf(automation: Automation): Record<string, unknown> {
    const p = automation.sourceParams;
    return p !== null && typeof p === "object" && !Array.isArray(p)
      ? (p as Record<string, unknown>)
      : {};
  }

  /** The instance and params to render a copy with; null for a single copy. */
  function instanceOf(
    automation: Automation,
    params?: Record<string, unknown>,
  ): { instance: string; params: Record<string, unknown> } | null {
    if (automation.sourceInstance === null) return null;
    return { instance: automation.sourceInstance, params: params ?? paramsOf(automation) };
  }

  function instanceView(space: SpaceRef, automation: Automation, env: SpaceLookup): InstanceView {
    const view = viewOf(space, automation, env);
    return {
      ...view,
      instance: automation.sourceInstance ?? "",
      params: paramsOf(automation),
      customised: view.source?.edited ?? false,
    };
  }

  function checkInstance(instance: unknown): asserts instance is string {
    if (
      typeof instance !== "string" ||
      instance.length === 0 ||
      instance.length > 200 ||
      instance.trim() !== instance
    )
      throw new AutomationError(
        "invalid_input",
        "An instance is named by 1 to 200 characters, with no spaces at either end.",
      );
  }

  /**
   * Params as they will be stored: a JSON object, copied through JSON so the rendered graph,
   * the stored row and the hash all see the same values (undefined dropped, dates as strings).
   */
  function paramsFrom(params: unknown): Record<string, unknown> {
    let copy: unknown;
    try {
      copy = params === undefined ? undefined : JSON.parse(JSON.stringify(params));
    } catch {
      copy = undefined; // a cycle or a BigInt
    }
    if (copy === null || typeof copy !== "object" || Array.isArray(copy))
      throw new AutomationError(
        "invalid_input",
        "An instance's parameters are a JSON object of names and values.",
      );
    return copy as Record<string, unknown>;
  }

  async function mustGetInstance(space: SpaceRef, automationId: string): Promise<Automation> {
    const automation = await mustGet(space, automationId);
    if (automation.sourceInstance === null)
      throw new AutomationError(
        "invalid_input",
        `"${automation.name}" is not an instance of a plugin's automation.`,
      );
    return automation;
  }

  async function installInstance(space: SpaceRef, q: InstanceInput): Promise<InstanceView> {
    checkInstance(q.instance);
    const params = paramsFrom(q.params);
    const find = () =>
      withSpaceDb(tenantOf(space), (db) => findBundledCopy(db, q.pluginId, q.key, q.instance));
    const existing = await find();
    if (existing) return instanceView(space, existing, await fullLookup(space));
    const source = await sourceOf(space, q.pluginId, q.key, { instance: q.instance, params });
    const env = await fullLookup(space);
    const facts = graphFacts(source.graph, env);
    let automation: Automation;
    try {
      automation = await withSpaceDb(tenantOf(space), (db) =>
        createAutomation(db, {
          name: source.name,
          description: source.description,
          // Switched off: installing is not consent to run (design §6.7, AUTO-19).
          enabled: false,
          graph: source.graph,
          triggerType: facts.triggerType,
          requiresPlugins: facts.requiresPlugins,
          sourcePlugin: q.pluginId,
          sourceKey: q.key,
          sourceVersion: String(source.entry.version),
          sourceHash: source.hash,
          contentHash: source.hash,
          sourceInstance: q.instance,
          sourceParams: params,
        }),
      );
    } catch (err) {
      // Two installs at once: the unique index let one through; hand back that one.
      const raced = isUniqueViolation(err) ? await find() : null;
      if (!raced) throw err;
      automation = raced;
    }
    emitChanged(space, automation.id);
    return instanceView(space, automation, env);
  }

  async function updateInstanceParams(
    space: SpaceRef,
    automationId: string,
    params: Record<string, unknown>,
  ): Promise<InstanceView> {
    const next = paramsFrom(params);
    const automation = await mustGetInstance(space, automationId);
    if (sourceStatus(automation, bundlesOf(space))?.edited)
      throw new AutomationError(
        "edited",
        `"${automation.name}" was changed by hand, so its settings are no longer the plugin's to change. Edit it in Automations, or reset it to the plugin's version.`,
      );
    // Nothing changed: nothing is written, and its trigger keeps listening undisturbed.
    if (canonicalJson(next) === canonicalJson(paramsOf(automation)))
      return instanceView(space, automation, await fullLookup(space));
    const { saved, env } = await replaceWithSource(space, automation, next);
    return instanceView(space, saved, env);
  }

  async function resetInstance(
    space: SpaceRef,
    automationId: string,
    o: { params?: Record<string, unknown> } = {},
  ): Promise<InstanceView> {
    const params = o.params !== undefined ? paramsFrom(o.params) : undefined;
    const automation = await mustGetInstance(space, automationId);
    const { saved, env } = await replaceWithSource(space, automation, params);
    return instanceView(space, saved, env);
  }

  async function listInstances(
    space: SpaceRef,
    q: { pluginId: string; key?: string; instance?: string },
  ): Promise<InstanceView[]> {
    const rows = await withSpaceDb(tenantOf(space), (db) =>
      listAutomationInstances(db, q.pluginId, q.key),
    );
    const env = await fullLookup(space);
    return rows
      .filter((a) => q.instance === undefined || a.sourceInstance === q.instance)
      .map((a) => instanceView(space, a, env));
  }

  // ---------- lifecycle ----------

  async function tick(): Promise<void> {
    if (stopped) return;
    await hub.tick();
    for (const space of [...spaces.values()]) {
      try {
        await runner.tick(space);
      } catch (err) {
        log.error(
          { spaceId: space.id, error: errorText(err) },
          "automations: tick failed for a space",
        );
      }
    }
  }

  return {
    host: {
      enable(ctx) {
        for (const node of coreNodes) ctx.register.node(node);
      },
    },
    runner,
    triggers,
    hub,

    async openSpace(space) {
      spaces.set(space.id, space);
      wire();
      // Recovery before arming (9.4): open runs are settled before a trigger can add a new one.
      // Waiting nodes resume in the background: one can be a fix running its checks for minutes,
      // and boot (compose → spaces.open → here) must not hold the API's listen on it.
      await runner.recover(space);
      await triggers.openSpace(space);
    },
    async closeSpace(spaceId) {
      spaces.delete(spaceId);
      await triggers.closeSpace(spaceId);
    },
    start() {
      if (interval || stopped) return;
      wire();
      interval = setInterval(() => later("the tick", tick), deps.tickMs ?? 30_000);
      interval.unref();
    },
    async stop() {
      stopped = true;
      if (interval) clearInterval(interval);
      interval = null;
      for (const s of subscriptions.splice(0)) await s.dispose();
      for (const spaceId of [...spaces.keys()]) await triggers.closeSpace(spaceId);
      spaces.clear();
      runner.kill();
    },
    tick,
    async idle() {
      for (;;) {
        await runner.idle();
        if (pending.size === 0) return;
        await Promise.allSettled([...pending]);
      }
    },

    catalog(space) {
      const registry = kernel().registry(space.id);
      return editorCatalog(registry.nodeTypes(), registry.tools(), lookup(space.id), {
        outputBytes: OUTPUT_LIMIT_BYTES,
        maxParallel: MAX_PARALLEL,
      });
    },
    async validate(space, graph) {
      return validateGraph(graph, await fullLookup(space));
    },

    async list(space) {
      const env = await fullLookup(space);
      const rows = await withSpaceDb(tenantOf(space), (db) => listAutomations(db));
      return rows.map((a) => viewOf(space, a, env));
    },
    async get(space, automationId) {
      const automation = await withSpaceDb(tenantOf(space), (db) =>
        getAutomation(db, automationId),
      );
      if (!automation || automation.deletedAt) return null;
      return viewOf(space, automation, await fullLookup(space));
    },
    create,
    update,
    remove,

    runNow,
    listRuns: (space, automationId, limit = 50) =>
      withSpaceDb(tenantOf(space), (db) => listAutomationRuns(db, automationId, limit)),
    getRun,
    cancelRun: (space, automationRunId, by) => runner.cancel(space, automationRunId, by),
    retryRun: (space, automationRunId, by) => retryRun(space, automationRunId, by),

    async bundled(space) {
      const installed = await withSpaceDb(tenantOf(space), (db) => listAutomations(db));
      return bundledAutomations(kernel().registry(space.id).bundles()).map((b) => ({
        pluginId: b.pluginId,
        key: b.entry.key,
        version: b.entry.version,
        name: b.entry.name,
        summary: b.entry.summary,
        tags: b.entry.tags ?? [],
        // The single copy; instances are listed by `listInstances`.
        installedId:
          installed.find(
            (a) =>
              a.sourcePlugin === b.pluginId &&
              a.sourceKey === b.entry.key &&
              a.sourceInstance === null,
          )?.id ?? null,
      }));
    },
    install,
    previewUpdate,
    updateFromSource,
    installInstance,
    updateInstanceParams,
    listInstances,
    resetInstance,
    setEnabled: (space, automationId, enabled) => update(space, automationId, { enabled }),
    async requiredBy(space, pluginId) {
      const rows = await withSpaceDb(tenantOf(space), (db) => listAutomations(db));
      return rows.filter((a) => a.requiresPlugins.includes(pluginId)).map((a) => a.id);
    },
  };
}
