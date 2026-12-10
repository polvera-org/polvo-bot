// Instances of a bundled automation (G10): one copy per instance (a repo, say), each with its own
// params filling the source's `$param` slots.
import {
  createAutomation,
  findBundledCopy,
  isUniqueViolation,
  listAutomationInstances,
  type Automation,
} from "@polvo/db";
import { canonicalJson, type ActingPerson, type SpaceRef } from "@polvo/kernel";

import { sourceStatus } from "../bundles.js";
import { AutomationError } from "../errors.js";
import { graphFacts } from "../graph/validate.js";
import type { SpaceLookup } from "../nodes/extras.js";
import { emitChanged, fullLookup, mustGet, paramsOf, viewOf, type AutomationsCtx } from "./ctx.js";
import type { InstanceInput, InstanceView } from "./types.js";

function instanceView(
  c: AutomationsCtx,
  space: SpaceRef,
  automation: Automation,
  env: SpaceLookup,
): InstanceView {
  const view = viewOf(c, space, automation, env);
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
    copy = undefined; // ignore: a cycle or a BigInt is not JSON, and is refused just below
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

export async function installInstance(
  c: AutomationsCtx,
  space: SpaceRef,
  q: InstanceInput,
): Promise<InstanceView> {
  checkInstance(q.instance);
  const params = paramsFrom(q.params);
  const find = () => findBundledCopy(space, q.pluginId, q.key, q.instance);
  const existing = await find();
  if (existing) return instanceView(c, space, existing, await fullLookup(c, space));
  const source = await c.ops.sourceOf(
    space,
    q.pluginId,
    q.key,
    { instance: q.instance, params },
    q.by,
  );
  const env = await fullLookup(c, space);
  const facts = graphFacts(source.graph, env);
  let automation: Automation;
  try {
    automation = await createAutomation(space, {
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
    });
  } catch (err) {
    // Two installs at once: the unique index let one through; hand back that one.
    const raced = isUniqueViolation(err) ? await find() : null;
    if (!raced) throw err;
    automation = raced;
  }
  emitChanged(c, space, automation.id);
  return instanceView(c, space, automation, env);
}

export async function updateInstanceParams(
  c: AutomationsCtx,
  space: SpaceRef,
  automationId: string,
  params: Record<string, unknown>,
  o: { by?: ActingPerson } = {},
): Promise<InstanceView> {
  const next = paramsFrom(params);
  const automation = await mustGetInstance(space, automationId);
  if (sourceStatus(automation, c.ops.bundlesOf(space))?.edited)
    throw new AutomationError(
      "edited",
      `"${automation.name}" was changed by hand, so its settings are no longer the plugin's to change. Edit it in Automations, or reset it to the plugin's version.`,
    );
  // Nothing changed: nothing is written, and its trigger keeps listening undisturbed.
  if (canonicalJson(next) === canonicalJson(paramsOf(automation)))
    return instanceView(c, space, automation, await fullLookup(c, space));
  const { saved, env } = await c.ops.replaceWithSource(space, automation, next, o.by);
  return instanceView(c, space, saved, env);
}

export async function resetInstance(
  c: AutomationsCtx,
  space: SpaceRef,
  automationId: string,
  o: { params?: Record<string, unknown>; by?: ActingPerson } = {},
): Promise<InstanceView> {
  const params = o.params !== undefined ? paramsFrom(o.params) : undefined;
  const automation = await mustGetInstance(space, automationId);
  const { saved, env } = await c.ops.replaceWithSource(space, automation, params, o.by);
  return instanceView(c, space, saved, env);
}

export async function listInstances(
  c: AutomationsCtx,
  space: SpaceRef,
  q: { pluginId: string; key?: string; instance?: string },
): Promise<InstanceView[]> {
  const rows = await listAutomationInstances(space, q.pluginId, q.key);
  const env = await fullLookup(c, space);
  return rows
    .filter((a) => q.instance === undefined || a.sourceInstance === q.instance)
    .map((a) => instanceView(c, space, a, env));
}
