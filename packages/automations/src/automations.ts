// The package's front door. `createAutomations` wires the runner, the trigger manager, the
// schedule hub and the core node types together, and offers what `apps/api` calls: list, save,
// validate, run now, run history, the node-type catalog, bundled installs.
//
// It reaches the engine only through the kernel (`services`, `events`, `registry`) and the
// database only through `@polvo/db` repositories.
//
// The work is split by area under `service/`: `save.ts`, `runs.ts`, `installs.ts` (bundled
// automations) and `instances.ts` (G10). They share one `AutomationsCtx` (`service/ctx.ts`).
import {
  getAutomation,
  getLatestAutomationRun,
  listAutomationRuns,
  listAutomations,
} from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";

import { bundledAutomations } from "./bundles.js";
import { editorCatalog } from "./catalog.js";
import { validateGraph } from "./graph/validate.js";
import { createCoreNodes } from "./nodes/index.js";
import type { NodeWithExtras } from "./nodes/extras.js";
import { MAX_PARALLEL } from "./runner/plan.js";
import { OUTPUT_LIMIT_BYTES, createRunner, realTimers } from "./runner/runner.js";
import { createTriggerManager } from "./triggers/manager.js";
import { createScheduleHub } from "./triggers/schedule-hub.js";
import {
  fullLookup,
  later,
  lookup,
  viewOf,
  type AutomationsBase,
  type AutomationsCtx,
} from "./service/ctx.js";
import {
  bundlesOf,
  install,
  pluginDisabled,
  pluginEnabled,
  previewUpdate,
  replaceWithSource,
  sourceOf,
  updateFromSource,
} from "./service/installs.js";
import {
  installInstance,
  listInstances,
  resetInstance,
  updateInstanceParams,
} from "./service/instances.js";
import { migrateRetiredTools } from "./service/migrate.js";
import { getRun, retryRun, runNow } from "./service/runs.js";
import { create, remove, update } from "./service/save.js";
import type { Automations, AutomationsDeps } from "./service/types.js";

export type {
  AutomationInput,
  AutomationPatch,
  AutomationView,
  Automations,
  AutomationsDeps,
  BundleDepsRequest,
  BundleDepsResult,
  BundledView,
  InstanceInput,
  InstanceView,
  KernelLike,
  RunDetail,
  SkillRefreshRequest,
  SkillRefreshResult,
  UpdatePreview,
} from "./service/types.js";

export function createAutomations(deps: AutomationsDeps): Automations {
  const base: AutomationsBase = {
    deps,
    kernel: deps.kernel,
    log: deps.log,
    now: deps.now ?? (() => new Date()),
    spaces: new Map(),
    subscriptions: [],
    pending: new Set(),
    touched: new Map(),
    state: { interval: null, stopped: false },
  };
  const { kernel, log, now, spaces, subscriptions, pending, touched, state } = base;

  const hub = createScheduleHub({
    now,
    log,
    ...(deps.graceMs !== undefined ? { graceMs: deps.graceMs } : {}),
    // After a restart a schedule continues from its last recorded slot, but never from before
    // the owner last changed the automation: switching it on does not replay the past.
    cursor: async (space, automationId) => {
      const automation = await getAutomation(space, automationId);
      if (!automation) return null;
      const last = await getLatestAutomationRun(space, automationId, {
        triggerType: "core.schedule",
      });
      const slot = last ? new Date(last.triggerKey) : null;
      // Changed in this process: by this process's clock. Otherwise by the row.
      const since = touched.get(automationId) ?? automation.updatedAt;
      return slot && !Number.isNaN(slot.getTime()) && slot > since ? slot : since;
    },
  });
  const coreNodes: NodeWithExtras[] = createCoreNodes({ hub, now });

  const spaceLookup = (spaceId: string) => lookup(base, spaceId);
  const runner = createRunner({
    get services() {
      return kernel().services;
    },
    get events() {
      return kernel().events;
    },
    lookup: spaceLookup,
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
    lookup: spaceLookup,
    runner,
    log,
    now,
    ...(deps.armTimeoutMs !== undefined ? { armTimeoutMs: deps.armTimeoutMs } : {}),
  });

  const c: AutomationsCtx = {
    ...base,
    runner,
    triggers,
    hub,
    ops: {
      bundlesOf: (space) => bundlesOf(c, space),
      sourceOf: (space, pluginId, key, inst, by) =>
        sourceOf(c, space, pluginId, key, inst, by ? { by } : {}),
      replaceWithSource: (space, automation, params, agentsBy) =>
        replaceWithSource(c, space, automation, params, undefined, agentsBy),
    },
  };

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
        if (space) later(c, what, () => fn(space, e));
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
          pluginDisabled(c, space, e.pluginId),
        ),
      ),
      events.on(
        "plugin.enabled",
        inSpace("installing a plugin's automations", (space, e) =>
          pluginEnabled(c, space, e.pluginId, e.by),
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

  async function tick(): Promise<void> {
    if (state.stopped) return;
    await hub.tick();
    for (const space of [...spaces.values()]) {
      try {
        await runner.tick(space);
      } catch (err) {
        log.error({ spaceId: space.id, err }, "automations: tick failed for a space");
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
      // Steps on a tool this version no longer has (#643): updated, or switched off with a reason.
      try {
        await migrateRetiredTools(c, space);
      } catch (err) {
        log.warn({ err, spaceId: space.id }, "automations: could not check for retired tools");
      }
    },
    async closeSpace(spaceId) {
      spaces.delete(spaceId);
      await triggers.closeSpace(spaceId);
    },
    start() {
      if (state.interval || state.stopped) return;
      wire();
      state.interval = setInterval(() => later(c, "the tick", tick), deps.tickMs ?? 30_000);
      state.interval.unref();
    },
    async stop() {
      state.stopped = true;
      if (state.interval) clearInterval(state.interval);
      state.interval = null;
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
      return editorCatalog(registry.nodeTypes(), registry.tools(), lookup(c, space.id), {
        outputBytes: OUTPUT_LIMIT_BYTES,
        maxParallel: MAX_PARALLEL,
      });
    },
    async validate(space, graph) {
      return validateGraph(graph, await fullLookup(c, space));
    },

    async list(space) {
      const env = await fullLookup(c, space);
      const rows = await listAutomations(space);
      return rows.map((a) => viewOf(c, space, a, env));
    },
    async get(space, automationId) {
      const automation = await getAutomation(space, automationId);
      if (!automation || automation.deletedAt) return null;
      return viewOf(c, space, automation, await fullLookup(c, space));
    },
    create: (space, input) => create(c, space, input),
    update: (space, automationId, patch) => update(c, space, automationId, patch),
    remove: (space, automationId, by) => remove(c, space, automationId, by),

    runNow: (space, automationId, by) => runNow(c, space, automationId, by),
    listRuns: (space, automationId, limit = 50) => listAutomationRuns(space, automationId, limit),
    getRun,
    cancelRun: (space, automationRunId, by) => runner.cancel(space, automationRunId, by),
    retryRun: (space, automationRunId, by) => retryRun(c, space, automationRunId, by),

    async bundled(space) {
      const installed = await listAutomations(space);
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
    install: (space, pluginId, key, o) => install(c, space, pluginId, key, o),
    previewUpdate: (space, automationId) => previewUpdate(c, space, automationId),
    updateFromSource: (space, automationId, o) => updateFromSource(c, space, automationId, o),
    installInstance: (space, q) => installInstance(c, space, q),
    updateInstanceParams: (space, automationId, params, o) =>
      updateInstanceParams(c, space, automationId, params, o),
    listInstances: (space, q) => listInstances(c, space, q),
    resetInstance: (space, automationId, o) => resetInstance(c, space, automationId, o),
    setEnabled: (space, automationId, enabled) => update(c, space, automationId, { enabled }),
    async requiredBy(space, pluginId) {
      const rows = await listAutomations(space);
      return rows.filter((a) => a.requiresPlugins.includes(pluginId)).map((a) => a.id);
    },
  };
}
