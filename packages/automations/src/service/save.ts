// Saving an automation: create, update (including switching it on or off) and soft delete.
import { MAIN_AGENT_REF } from "@polvo/base";
import {
  createAutomation,
  deleteAutomation,
  listActiveAutomationRuns,
  listAutomations,
  setAutomationEnabled,
  updateAutomation,
} from "@polvo/db";
import {
  Sessions,
  canonicalJson,
  type AutomationGraph,
  type GraphNode,
  type SpaceRef,
} from "@polvo/kernel";

import { automationHash } from "../bundles.js";
import { AutomationError } from "../errors.js";
import {
  graphFacts,
  issuesText,
  readGraph,
  validateGraph,
  type GraphIssue,
} from "../graph/validate.js";
import { emitChanged, fullLookup, mustGet, rearm, viewOf, type AutomationsCtx } from "./ctx.js";
import type { AgentSteps, AutomationInput, AutomationPatch, AutomationView } from "./types.js";

const EMPTY_GRAPH: AutomationGraph = { nodes: [], edges: [] };

export function checkInput(patch: AutomationPatch): void {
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
export function refuseUnreadable(issues: GraphIssue[]): void {
  const fatal = issues.filter((i) => i.code === "malformed" || i.code === "too_large");
  if (fatal.length > 0) throw new AutomationError("invalid_graph", issuesText(fatal), fatal);
}

export function refuseIfOn(name: string, issues: GraphIssue[]): void {
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length === 0) return;
  throw new AutomationError(
    "invalid_graph",
    `"${name}" cannot be switched on yet. ${issuesText(errors)} You can save it as a draft while it is switched off.`,
    errors,
  );
}

export async function ensureThread(
  c: AutomationsCtx,
  space: SpaceRef,
  automationId: string,
): Promise<void> {
  try {
    // So the routine shows in the chat list the moment it is switched on (AUTO-14).
    await c.kernel().services.get(Sessions).routineThread(space, automationId);
  } catch (err) {
    c.log.warn({ automationId, err }, "automations: could not open the routine's thread");
  }
}

export async function create(
  c: AutomationsCtx,
  space: SpaceRef,
  input: AutomationInput,
): Promise<AutomationView> {
  checkInput(input);
  const env = await fullLookup(c, space);
  const graph = input.graph ?? EMPTY_GRAPH;
  const issues = validateGraph(graph, env);
  refuseUnreadable(issues);
  if (input.enabled) refuseIfOn(input.name, issues);
  const facts = graphFacts(graph, env);
  const name = input.name.trim();
  const description = input.description ?? "";
  const automation = await createAutomation(space, {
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
  });
  if (automation.enabled) await ensureThread(c, space, automation.id);
  await rearm(c, space, automation.id);
  emitChanged(c, space, automation.id);
  return viewOf(c, space, automation, env);
}

export async function update(
  c: AutomationsCtx,
  space: SpaceRef,
  automationId: string,
  patch: AutomationPatch,
): Promise<AutomationView> {
  checkInput(patch);
  // Slots that came due under the old settings fire before the settings change.
  await c.hub.tick();
  const current = await mustGet(space, automationId);
  const env = await fullLookup(c, space);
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
  let saved = await updateAutomation(space, automationId, {
    name,
    description,
    // Only a real change of the graph bumps the version (9.6).
    ...(graphChanged ? { graph: stored } : {}),
    triggerType: facts.triggerType,
    requiresPlugins: facts.requiresPlugins,
    ...(patch.dailyCapMicrousd !== undefined ? { dailyCapMicrousd: patch.dailyCapMicrousd } : {}),
    contentHash: automationHash({ name, description, graph: stored }),
    updatedBy: patch.by?.userId ?? null,
  });
  // A save by a named person with the routine on stamps them as its switcher-on too, so an
  // owner's save of an existing routine restores its computer without an off/on toggle.
  if (saved && (enabled !== current.enabled || (enabled && patch.by)))
    saved = await setAutomationEnabled(
      space,
      automationId,
      enabled,
      null,
      patch.by?.userId ?? null,
    );
  if (!saved)
    throw new AutomationError("not_found", "That automation does not exist in this space.");
  if (saved.enabled && !current.enabled) await ensureThread(c, space, saved.id);
  await rearm(c, space, saved.id);
  emitChanged(c, space, saved.id);
  return viewOf(c, space, saved, env);
}

/** A step that asks `agentId` by id. A step that asks the main agent by reference never does. */
const asksAgent = (n: GraphNode, agentId: string): boolean =>
  agentId !== MAIN_AGENT_REF && n.config.agentId === agentId;

/** The steps of every routine of the space that ask `agentId` by id, by routine name. */
export async function agentSteps(space: SpaceRef, agentId: string): Promise<AgentSteps> {
  const out: AgentSteps = [];
  for (const a of await listAutomations(space)) {
    const nodeIds = readGraph(a.graph)
      .nodes.filter((n) => asksAgent(n, agentId))
      .map((n) => n.id);
    if (nodeIds.length > 0) out.push({ automationId: a.id, nodeIds });
  }
  return out;
}

/**
 * Each step that asks `from` asks `to` instead (an agent merge, and its undo). `only` limits it to
 * those steps; one that no longer asks `from` is left alone. The content hash is recomputed, and an
 * unedited copy keeps its source hash in step, so the move does not read as the owner's edit. A
 * routine switched on stays on. Answers the steps it changed; run again, it changes none.
 */
export async function repointAgent(
  c: AutomationsCtx,
  space: SpaceRef,
  o: { from: string; to: string; only?: AgentSteps },
): Promise<AgentSteps> {
  const changed: AgentSteps = [];
  for (const a of await listAutomations(space)) {
    const allowed = o.only
      ? new Set(o.only.filter((s) => s.automationId === a.id).flatMap((s) => s.nodeIds))
      : null;
    if (allowed?.size === 0) continue;
    const graph = readGraph(a.graph);
    const nodeIds: string[] = [];
    const nodes = graph.nodes.map((n) => {
      if (!asksAgent(n, o.from) || (allowed && !allowed.has(n.id))) return n;
      nodeIds.push(n.id);
      return { ...n, config: { ...n.config, agentId: o.to } };
    });
    if (nodeIds.length === 0) continue;
    const next = { ...graph, nodes };
    const hash = automationHash({ name: a.name, description: a.description, graph: next });
    const unedited = a.sourceHash !== null && a.contentHash === a.sourceHash;
    await updateAutomation(space, a.id, {
      graph: next,
      contentHash: hash,
      ...(unedited ? { sourceHash: hash } : {}),
    });
    emitChanged(c, space, a.id);
    changed.push({ automationId: a.id, nodeIds });
  }
  return changed;
}

export async function remove(
  c: AutomationsCtx,
  space: SpaceRef,
  automationId: string,
  by: { userId: string },
): Promise<boolean> {
  const active = await listActiveAutomationRuns(space, automationId);
  const removed = await deleteAutomation(space, automationId);
  if (!removed) return false;
  await rearm(c, space, automationId);
  for (const run of active) {
    try {
      await c.runner.cancel(space, run.id, by);
    } catch (err) {
      c.log.warn(
        { automationRunId: run.id, err },
        "automations: could not cancel a run of a deleted automation",
      );
    }
  }
  emitChanged(c, space, automationId);
  return true;
}
