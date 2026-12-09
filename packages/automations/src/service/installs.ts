// Automations that plugins bundle: installing a copy, updating it from its source, and what a
// plugin being switched on or off does to them.
import {
  createAutomation,
  disableAutomationsRequiring,
  findBundledCopy,
  isUniqueViolation,
  listAgents,
  setAutomationEnabled,
  updateAutomation,
  type Automation,
} from "@polvo/db";
import type { ActingPerson, Bundle, Registered, SpaceRef } from "@polvo/kernel";

import {
  agentKeysIn,
  asksMainAgent,
  automationHash,
  bundledAutomations,
  graphDiff,
  instanceName,
  renderParams,
  sourceStatus,
  withAgentIds,
} from "../bundles.js";
import { AutomationError, deletedAgentsMessage } from "../errors.js";
import { graphFacts, isRunnable, readGraph, validateGraph } from "../graph/validate.js";
import type { SpaceLookup } from "../nodes/extras.js";
import {
  emitChanged,
  fullLookup,
  instanceOf,
  isClosedSpace,
  lookup,
  mustGet,
  rearm,
  viewOf,
  type AutomationsCtx,
  type BundleSource,
  type InstanceParams,
} from "./ctx.js";
import type { AutomationView, AutomationsDeps, UpdatePreview } from "./types.js";

export async function pluginDisabled(
  c: AutomationsCtx,
  space: SpaceRef,
  pluginId: string,
): Promise<void> {
  const name = lookup(c, space.id).pluginName?.(pluginId) ?? pluginId;
  const rows = await disableAutomationsRequiring(
    space,
    pluginId,
    `Switched off because the ${name} plugin was switched off. Switch the plugin on, then switch this automation on again.`,
  );
  for (const row of rows) {
    await rearm(c, space, row.id);
    emitChanged(c, space, row.id);
  }
}

/** `by`: who switched the plugin on. Its routines, and the agents they bring, are their act. */
export async function pluginEnabled(
  c: AutomationsCtx,
  space: SpaceRef,
  pluginId: string,
  by?: ActingPerson,
): Promise<void> {
  const entries = bundledAutomations(c.kernel().registry(space.id).bundles()).filter(
    (b) => b.pluginId === pluginId && b.entry.installOnEnable,
  );
  // Switching a plugin on is not adding an agent the owner deleted: the copy comes without it,
  // switched off, its step saying the agent is gone (#100).
  for (const b of entries) await install(c, space, pluginId, b.entry.key, { leaveDeleted: true, ...(by ? { by } : {}) });
}

const defaultBundleDeps: NonNullable<AutomationsDeps["bundleDeps"]> = async (space, req) => {
  // Oldest first, as the API's install resolves a key (`findAgentBySource`): the preview and the
  // install must name the same agent.
  const installed = (await listAgents(space)).sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  );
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
export function bundlesOf(c: AutomationsCtx, space: SpaceRef): Registered<Bundle>[] {
  try {
    return c.kernel().registry(space.id).bundles();
  } catch (err) {
    if (!isClosedSpace(err))
      c.log.warn({ err, spaceId: space.id }, "automations: registry unreadable");
    return [];
  }
}

/**
 * A bundled automation as it would be installed: `$param` slots filled (an instance's params
 * over the entry's `paramDefaults`, or none for the single copy), then agent keys swapped for ids (G10). A step that asks
 * the main agent keeps `MAIN_AGENT_REF`: the copy is the same in every space. `install: false` (a look,
 * not a write) only finds agents already in the space, as an install would: a key with none stays a
 * key. An agent the owner deleted is never added back (#100): a write whose steps need one throws
 * `agent_deleted` before anything is written, unless `leaveDeleted` (its key then stays a key).
 */
export async function sourceOf(
  c: AutomationsCtx,
  space: SpaceRef,
  pluginId: string,
  key: string,
  inst: InstanceParams | null = null,
  o: { install?: boolean; leaveDeleted?: boolean; by?: ActingPerson } = {},
): Promise<BundleSource> {
  const found = bundledAutomations(bundlesOf(c, space)).find(
    (b) => b.pluginId === pluginId && b.entry.key === key,
  );
  if (!found)
    throw new AutomationError(
      "not_found",
      `The plugin "${pluginId}" offers no automation "${key}" in this space. Is the plugin switched on?`,
    );
  // An instance's params under the entry's defaults: a copy installed before a slot existed has
  // no value for it, and still updates and resets (G10).
  const params = inst ? { ...found.entry.paramDefaults, ...inst.params } : {};
  const rendered = renderParams(found.entry.graph, params);
  if (rendered.missing.length > 0)
    throw new AutomationError(
      "invalid_input",
      inst
        ? `"${found.entry.name}" for ${inst.instance} needs a value for ${rendered.missing.join(", ")}.`
        : `"${found.entry.name}" is installed once per instance with its own settings (${rendered.missing.join(", ")}), not on its own.`,
    );
  const install = o.install !== false;
  const { agents, deleted = {} } = await (c.deps.bundleDeps ?? defaultBundleDeps)(space, {
    pluginId,
    key,
    ...(o.by ? { by: { userId: o.by.userId, owner: o.by.owner } } : {}),
    agents: found.entry.agents ?? [],
    skills: found.entry.skills ?? [],
    mainAgent: asksMainAgent(rendered.graph),
    install,
  });
  const gone = agentKeysIn(rendered.graph, Object.keys(deleted)).filter(
    (k) => !Object.hasOwn(agents, k),
  );
  if (install && !o.leaveDeleted && gone.length > 0)
    throw new AutomationError("agent_deleted", deletedAgentsMessage(gone.map((k) => deleted[k]!)));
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
  findBundledCopy(space, pluginId, key, null);

export async function install(
  c: AutomationsCtx,
  space: SpaceRef,
  pluginId: string,
  key: string,
  o: { leaveDeleted?: boolean; by?: ActingPerson } = {},
): Promise<AutomationView> {
  const existing = await findInstalled(space, pluginId, key);
  if (existing) return viewOf(c, space, existing, await fullLookup(c, space));
  const source = await sourceOf(c, space, pluginId, key, null, o);
  const env = await fullLookup(c, space);
  const facts = graphFacts(source.graph, env);
  let automation: Automation;
  try {
    automation = await createAutomation(space, {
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
    });
  } catch (err) {
    // Two installs at once: the unique index let one through; hand back that one.
    const raced = isUniqueViolation(err) ? await findInstalled(space, pluginId, key) : undefined;
    if (!raced) throw err;
    automation = raced;
  }
  emitChanged(c, space, automation.id);
  return viewOf(c, space, automation, env);
}

export async function previewUpdate(
  c: AutomationsCtx,
  space: SpaceRef,
  automationId: string,
): Promise<UpdatePreview> {
  const automation = await mustGet(space, automationId);
  const status = sourceStatus(automation, bundlesOf(c, space));
  if (!status || status.latestVersion === null)
    throw new AutomationError(
      "not_found",
      status
        ? `The plugin "${status.plugin}" is switched off or no longer offers this automation, so there is nothing to update from.`
        : "This automation was made by hand; it has no source to update from.",
    );
  // A preview is a read (the editor asks for it on opening a bundled copy): it installs nothing.
  const source = await sourceOf(c, space, status.plugin, status.key, instanceOf(automation), {
    install: false,
  });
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

export async function updateFromSource(
  c: AutomationsCtx,
  space: SpaceRef,
  automationId: string,
  o: { force?: boolean; by?: ActingPerson } = {},
): Promise<AutomationView> {
  const automation = await mustGet(space, automationId);
  const preview = await previewUpdate(c, space, automationId);
  if (preview.source.edited && !o.force)
    throw new AutomationError(
      "edited",
      `"${automation.name}" was changed after it was installed. Updating replaces those changes with the plugin's version. Look at the difference first, then update on purpose.`,
    );
  const { saved, env } = await replaceWithSource(c, space, automation, undefined, o.by, o.by);
  return viewOf(c, space, saved, env);
}

/**
 * Writes the source's current version over an installed copy: the latest bundled graph, an
 * instance's slots filled from `params` (default: its stored params). The caller has decided
 * the owner's edits may go. It is a save: recorded as `by`, else null (the system), so a copy
 * replaced by anyone but the owner loses the agent's computer until the owner saves it.
 * `agentsBy`: the person whose act installs the agents it needs (`bundleDeps`); an instance's
 * reset hands it without `by`, as its copy stays the plugin's.
 */
export async function replaceWithSource(
  c: AutomationsCtx,
  space: SpaceRef,
  automation: Automation,
  params?: Record<string, unknown>,
  by?: { userId: string },
  agentsBy?: ActingPerson,
): Promise<{ saved: Automation; env: SpaceLookup }> {
  if (!automation.sourcePlugin || !automation.sourceKey)
    throw new AutomationError(
      "not_found",
      "This automation was made by hand; it has no source to update from.",
    );
  const inst = instanceOf(automation, params);
  const source = await sourceOf(
    c,
    space,
    automation.sourcePlugin,
    automation.sourceKey,
    inst,
    agentsBy ? { by: agentsBy } : {},
  );
  const env = await fullLookup(c, space);
  const facts = graphFacts(source.graph, env);
  const runnable = isRunnable(validateGraph(source.graph, env));
  let saved = await updateAutomation(space, automation.id, {
    name: source.name,
    description: source.description,
    graph: source.graph,
    triggerType: facts.triggerType,
    requiresPlugins: facts.requiresPlugins,
    sourceVersion: String(source.entry.version),
    sourceHash: source.hash,
    contentHash: source.hash,
    ...(inst ? { sourceParams: inst.params } : {}),
    updatedBy: by?.userId ?? null,
  });
  // An update never leaves something running that can no longer run.
  if (saved?.enabled && !runnable)
    saved = await setAutomationEnabled(
      space,
      automation.id,
      false,
      "Switched off after an update: the new version needs setting up before it can run.",
    );
  if (!saved)
    throw new AutomationError("not_found", "That automation does not exist in this space.");
  await rearm(c, space, saved.id);
  emitChanged(c, space, saved.id);
  return { saved, env };
}
