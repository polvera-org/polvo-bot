// Saving an automation: create, update (including switching it on or off) and soft delete.
import {
  createAutomation,
  deleteAutomation,
  listActiveAutomationRuns,
  setAutomationEnabled,
  updateAutomation,
} from "@polvo/db";
import { Sessions, canonicalJson, type AutomationGraph, type SpaceRef } from "@polvo/kernel";

import { automationHash } from "../bundles.js";
import { AutomationError, errorText } from "../errors.js";
import {
  graphFacts,
  issuesText,
  readGraph,
  validateGraph,
  type GraphIssue,
} from "../graph/validate.js";
import { emitChanged, fullLookup, mustGet, rearm, viewOf, type AutomationsCtx } from "./ctx.js";
import type { AutomationInput, AutomationPatch, AutomationView } from "./types.js";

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
    c.log.warn(
      { automationId, error: errorText(err) },
      "automations: could not open the routine's thread",
    );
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
        { automationRunId: run.id, error: errorText(err) },
        "automations: could not cancel a run of a deleted automation",
      );
    }
  }
  emitChanged(c, space, automationId);
  return true;
}
