// What the modules of `createAutomations` share: its dependencies, the parts it wires (runner,
// trigger manager, schedule hub), its state, and the reads every module uses. Modules call one
// another only through `c.ops`, which the factory fills in.
import { isCodedError } from "@polvo/base";
import { getAutomation, listAgents, listWorkspaces, type Automation } from "@polvo/db";
import type {
  ActingPerson,
  AutomationGraph,
  Bundle,
  Disposable,
  Logger,
  Registered,
  SpaceRef,
} from "@polvo/kernel";

import { sourceStatus, type BundledEntry } from "../bundles.js";
import { AutomationError } from "../errors.js";
import { graphFacts, isRunnable, validateGraph } from "../graph/validate.js";
import { extrasOf, type SpaceLookup } from "../nodes/extras.js";
import type { Runner } from "../runner/runner.js";
import type { TriggerManager } from "../triggers/manager.js";
import type { ScheduleHub } from "../triggers/schedule-hub.js";
import type { AutomationView, AutomationsDeps, KernelLike } from "./types.js";

/** Which instance of a bundled automation, and the params its `$param` slots are filled from (G10). */
export interface InstanceParams {
  instance: string;
  params: Record<string, unknown>;
}

/** A bundled automation as it would be installed (`installs.ts` `sourceOf`). */
export interface BundleSource {
  entry: BundledEntry["entry"];
  graph: AutomationGraph;
  name: string;
  description: string;
  hash: string;
}

/** The entry points one module needs from another. */
export interface AutomationsOps {
  bundlesOf(space: SpaceRef): Registered<Bundle>[];
  sourceOf(
    space: SpaceRef,
    pluginId: string,
    key: string,
    inst?: InstanceParams | null,
    by?: ActingPerson,
  ): Promise<BundleSource>;
  /** `agentsBy`: the person whose act installs the agents it needs; never recorded as the saver. */
  replaceWithSource(
    space: SpaceRef,
    automation: Automation,
    params?: Record<string, unknown>,
    agentsBy?: ActingPerson,
  ): Promise<{ saved: Automation; env: SpaceLookup }>;
}

/** What `createAutomations` changes as it runs. */
export interface AutomationsState {
  interval: NodeJS.Timeout | null;
  stopped: boolean;
}

/** The parts every module reads before the runner, triggers and hub exist. */
export interface AutomationsBase {
  deps: AutomationsDeps;
  kernel: () => KernelLike;
  log: Logger;
  now: () => Date;
  /** The spaces open in this process, by id. */
  spaces: Map<string, SpaceRef>;
  subscriptions: Disposable[];
  /** Background work started by an event: `idle()` waits for it. */
  pending: Set<Promise<unknown>>;
  /** When this process last saved each automation, so its schedule starts from that moment. */
  touched: Map<string, Date>;
  state: AutomationsState;
}

export interface AutomationsCtx extends AutomationsBase {
  runner: Runner;
  triggers: TriggerManager;
  hub: ScheduleHub;
  ops: AutomationsOps;
}

/** The kernel's answer for a space that is not open: expected, so it is not logged. */
export const isClosedSpace = (err: unknown): boolean => isCodedError(err, "unknown_space");

/** What is registered in a space right now. A closed space has nothing. */
export function lookup(c: Pick<AutomationsBase, "kernel" | "log">, spaceId: string): SpaceLookup {
  const names = new Map(
    c
      .kernel()
      .manifests()
      .map((m) => [m.id, m.name]),
  );
  const registry = () => {
    try {
      return c.kernel().registry(spaceId);
    } catch (err) {
      if (!isClosedSpace(err)) c.log.warn({ err, spaceId }, "automations: registry unreadable");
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
export async function fullLookup(
  c: Pick<AutomationsBase, "kernel" | "log">,
  space: SpaceRef,
): Promise<SpaceLookup> {
  const agents = new Set((await listAgents(space)).map((a) => a.id));
  const workspaces = new Set((await listWorkspaces(space)).map((w) => w.id));
  return {
    ...lookup(c, space.id),
    agentExists: (id) => agents.has(id),
    workspaceExists: (id) => workspaces.has(id),
  };
}

export const rearm = (c: AutomationsCtx, space: SpaceRef, automationId: string): Promise<void> => {
  c.touched.set(automationId, c.now());
  return c.triggers.rearm(space, automationId);
};

export const emitChanged = (c: AutomationsCtx, space: SpaceRef, automationId: string): void =>
  c.kernel().events.emit("automation.changed", { spaceId: space.id, automationId });

/** Background work started by an event: tracked, so `idle()` waits for it. */
export function later(c: AutomationsBase, what: string, fn: () => Promise<unknown>): void {
  if (c.state.stopped) return;
  const p = fn().catch((err) => {
    c.log.error({ err, task: what }, "automations: background work failed");
  });
  c.pending.add(p);
  void p.then(() => c.pending.delete(p));
}

export function viewOf(
  c: AutomationsCtx,
  space: SpaceRef,
  automation: Automation,
  env: SpaceLookup,
): AutomationView {
  const issues = validateGraph(automation.graph, env);
  const facts = graphFacts(automation.graph, env);
  const triggerType = facts.trigger ? env.nodeType(facts.trigger.type)?.value : undefined;
  let nextRunAt: Date | null = null;
  if (automation.enabled && facts.trigger && triggerType)
    nextRunAt =
      extrasOf(triggerType).nextFire?.(facts.trigger.config, c.now(), space.timezone) ?? null;
  let bundles: Registered<Bundle>[] = [];
  try {
    bundles = c.kernel().registry(space.id).bundles();
  } catch (err) {
    // A closed space offers no bundles; the source then reads as unavailable.
    if (!isClosedSpace(err))
      c.log.warn({ err, spaceId: space.id }, "automations: registry unreadable");
  }
  return {
    automation,
    issues,
    runnable: isRunnable(issues),
    triggerSummary: facts.triggerSummary,
    nextRunAt,
    armed: c.triggers.isArmed(space.id, automation.id),
    armError: c.triggers.armError(space.id, automation.id) ?? null,
    source: sourceStatus(automation, bundles),
  };
}

export async function mustGet(space: SpaceRef, automationId: string): Promise<Automation> {
  const automation = await getAutomation(space, automationId);
  if (!automation || automation.deletedAt)
    throw new AutomationError("not_found", "That automation does not exist in this space.");
  return automation;
}

/** Stored params, read defensively: anything but a plain object reads as none. */
export function paramsOf(automation: Automation): Record<string, unknown> {
  const p = automation.sourceParams;
  return p !== null && typeof p === "object" && !Array.isArray(p)
    ? (p as Record<string, unknown>)
    : {};
}

/** The instance and params to render a copy with; null for a single copy. */
export function instanceOf(
  automation: Automation,
  params?: Record<string, unknown>,
): InstanceParams | null {
  if (automation.sourceInstance === null) return null;
  return { instance: automation.sourceInstance, params: params ?? paramsOf(automation) };
}
