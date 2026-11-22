// The trigger manager (architecture 9.5). It arms the trigger node of every enabled automation
// when a space opens, re-arms on edit, disarms on disable, and turns a trigger's `fire` into a
// row in `automation_runs`.
//
// Firing is one insert with `on conflict (automation_id, trigger_key) do nothing`, so a firing
// starts at most one run however often it is reported: by two ticks, by two processes, or
// again after a restart (AUTO-6). What is decided at firing time is whether the run starts or
// is recorded as skipped: `missed` (the slot is too old), `overlap` (a run is still going,
// AUTO-7, unless the firing says `overlap: "allow"`, G9) or `budget` (the space's week or the
// automation's day is used up, AUTO-13).
import {
  automationSpendSince,
  fireAutomation,
  getAutomation,
  getSpaceSettings,
  listActiveAutomationRuns,
  listAutomations,
  withSpaceDb,
  withSpaceTx,
  type Automation,
  type AutomationRun,
  type TenantDb,
} from "@polvo/db";
import {
  Budget,
  PluginFailures,
  PluginTimeout,
  Redact,
  Sessions,
  guard,
  type Disposable,
  type EventBus,
  type Logger,
  type Services,
  type SpaceRef,
  type TriggerContext,
} from "@polvo/kernel";

import { AutomationError, errorText } from "../errors.js";
import { graphFacts } from "../graph/validate.js";
import { budgetMessage } from "../nodes/actions.js";
import type { SpaceLookup } from "../nodes/extras.js";
import type { Runner } from "../runner/runner.js";
import { dayStart } from "../schedule/slots.js";
import { keyedLock } from "../util.js";
import type { FireEvent } from "./schedule-hub.js";

export type SkipReason = "missed" | "overlap" | "budget";

export interface FireInput extends FireEvent {
  /** The node type that fired: `core.schedule`, `core.manual`, `slack.message`. */
  triggerType: string;
  /**
   * `skip` (a trigger): a run in progress or an empty budget records a skipped run. `refuse`
   * (the owner pressed a button): the same situations throw, so the owner is told at once and
   * no row is written.
   */
  onBusy?: "skip" | "refuse";
  /** A run started by hand also starts when the automation is switched off. */
  evenIfDisabled?: boolean;
  retryOf?: string;
  /** Who pressed Run now or Retry; recorded on the run (review N2). None: a trigger. */
  firedBy?: string;
  /** Runs in the firing's transaction when the run was created (a retry seeds node rows). */
  seed?: (db: TenantDb, run: AutomationRun) => Promise<void>;
}

export interface FireResult {
  run: AutomationRun;
  /** False when this key had fired before: `run` is the first run. */
  created: boolean;
}

export interface TriggerManagerDeps {
  services: Services;
  events: EventBus;
  lookup(spaceId: string): SpaceLookup;
  runner: Runner;
  log: Logger;
  now?: () => Date;
  /** A plugin's `arm` that takes longer fails (H-02). Default `PLUGIN_DEADLINE_MS["trigger.arm"]`. */
  armTimeoutMs?: number;
}

export interface TriggerManager {
  /** Arms every enabled automation of the space. */
  openSpace(space: SpaceRef): Promise<void>;
  closeSpace(spaceId: string): Promise<void>;
  /** Disarms, then arms again if the automation is enabled. Call after every change to it. */
  rearm(space: SpaceRef, automationId: string): Promise<void>;
  /** Re-arms the automations whose trigger comes from this plugin (its scope was rebuilt). */
  rearmPlugin(space: SpaceRef, pluginId: string): Promise<void>;
  /** Null when the automation is gone, or switched off and `evenIfDisabled` is not set. */
  fire(space: SpaceRef, automationId: string, e: FireInput): Promise<FireResult | null>;
  isArmed(spaceId: string, automationId: string): boolean;
  /** Why an enabled automation is not armed, if arming failed. */
  armError(spaceId: string, automationId: string): string | undefined;
}

const tenantOf = (space: SpaceRef) => ({ spaceId: space.id, schemaName: space.schemaName });

function localTime(iso: unknown, timezone: string): string {
  const date = typeof iso === "string" ? new Date(iso) : new Date(Number.NaN);
  if (Number.isNaN(date.getTime())) return "an earlier time";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

/** One line for the routine's thread about a firing that did not start a run. */
export function skipNote(reason: SkipReason, payload: unknown, timezone: string): string {
  const scheduledFor = (payload as { scheduledFor?: unknown } | null)?.scheduledFor;
  switch (reason) {
    case "missed":
      return `Skipped the run planned for ${localTime(scheduledFor, timezone)}: the app was not running then. Missed runs are not caught up.`;
    case "overlap":
      return "Skipped a run: the previous one was still going.";
    case "budget":
      return "Skipped a run: the budget is used up. Raise the limit in Settings, or wait for it to reset.";
  }
}

export function createTriggerManager(deps: TriggerManagerDeps): TriggerManager {
  const now = deps.now ?? (() => new Date());
  const log = deps.log;
  const armed = new Map<string, { disposable: Disposable; pluginId: string; spaceId: string }>();
  const armErrors = new Map<string, string>();
  const lock = keyedLock();
  const keyOf = (spaceId: string, automationId: string) => `${spaceId}:${automationId}`;

  const failures = () => deps.services.maybe(PluginFailures);

  /** Disposes a trigger's listener. A hung or throwing disposer is logged, never awaited for long. */
  async function release(
    pluginId: string,
    automationId: string,
    disposable: Disposable,
  ): Promise<void> {
    try {
      await guard(pluginId, "dispose", () => disposable.dispose());
    } catch (err) {
      log.warn({ automationId, error: errorText(err) }, "automations: a trigger failed to disarm");
    }
  }

  async function disarm(spaceId: string, automationId: string): Promise<void> {
    const key = keyOf(spaceId, automationId);
    armErrors.delete(key);
    const entry = armed.get(key);
    if (!entry) return;
    armed.delete(key);
    await release(entry.pluginId, automationId, entry.disposable);
  }

  /**
   * Arms one automation. Never throws: a trigger that cannot arm, throws, or takes longer than
   * its deadline leaves the automation unarmed with an `armError`, and is reported against its
   * plugin (H-02). A disposer that arrives after the deadline is disposed at once.
   */
  async function arm(space: SpaceRef, automation: Automation): Promise<void> {
    const key = keyOf(space.id, automation.id);
    await disarm(space.id, automation.id);
    if (!automation.enabled || automation.deletedAt) return;
    let pluginId: string | undefined;
    try {
      const lookup = deps.lookup(space.id);
      const { trigger } = graphFacts(automation.graph, lookup);
      const registered = trigger ? lookup.nodeType(trigger.type) : undefined;
      const node = registered?.value;
      if (!trigger || !registered || !node?.arm)
        throw new Error("its trigger is missing or its plugin is switched off");
      const config = registered.value.config.safeParse(trigger.config);
      if (!config.success)
        throw new Error(`its trigger is not set up: ${config.error.issues[0]?.message ?? ""}`);
      const triggerType = trigger.type;
      const ctx: TriggerContext<unknown> = {
        space,
        automation: { id: automation.id, name: automation.name },
        config: config.data,
        services: deps.services,
        fire: async (e: FireEvent) => {
          if (typeof e?.key !== "string" || e.key === "")
            throw new AutomationError("invalid_input", "A trigger fired without a key.");
          await fire(space, automation.id, { ...e, triggerType });
        },
      };
      const owner = registered.pluginId;
      // From here on a failure is the plugin's, and counts against it.
      pluginId = owner;
      const disposable = await guard(owner, "trigger.arm", () => node.arm?.(ctx), {
        ...(deps.armTimeoutMs !== undefined ? { ms: deps.armTimeoutMs } : {}),
        onLate: (late) => {
          if (typeof late?.dispose === "function") void release(owner, automation.id, late);
        },
      });
      if (typeof disposable?.dispose !== "function")
        throw new Error("its trigger did not hand back a way to stop listening");
      armed.set(key, { disposable, pluginId: owner, spaceId: space.id });
      failures()?.ok(space.id, owner, "trigger.arm");
    } catch (err) {
      const text =
        err instanceof PluginTimeout
          ? `its trigger did not start listening within ${err.ms >= 1000 ? `${Math.round(err.ms / 1000)} s` : `${err.ms} ms`}`
          : errorText(err);
      armErrors.set(key, text);
      if (pluginId) failures()?.report(space.id, pluginId, "trigger.arm", err);
      log.error(
        { automationId: automation.id, error: text },
        "automations: could not arm the trigger",
      );
    }
  }

  async function fire(
    space: SpaceRef,
    automationId: string,
    e: FireInput,
  ): Promise<FireResult | null> {
    const refuse = e.onBusy === "refuse";
    const payload: unknown = deps.services.maybe(Redact)?.redactJson(e.payload) ?? e.payload;
    const result = await lock(keyOf(space.id, automationId), async () => {
      let skip: SkipReason | undefined = e.skip;
      // The space's week is the engine's to judge; ask before anything is written.
      if (!skip) {
        const budget = await deps.services.get(Budget).check(space, { estimateMicrousd: 0 });
        if (!budget.ok && budget.cap === "space_week") {
          if (refuse)
            throw new AutomationError("over_budget", budgetMessage(budget.cap, budget.resetsAt));
          skip = "budget";
        }
      }
      return withSpaceTx(tenantOf(space), async (db) => {
        const automation = await getAutomation(db, automationId);
        if (!automation || automation.deletedAt) return null;
        if (!automation.enabled && !e.evenIfDisabled) return null;
        if (
          !skip &&
          e.overlap !== "allow" &&
          (await listActiveAutomationRuns(db, automationId)).length > 0
        ) {
          if (refuse)
            throw new AutomationError(
              "already_running",
              `"${automation.name}" is still running. Wait for that run to finish, or cancel it first.`,
            );
          skip = "overlap";
        }
        if (!skip) {
          const cap =
            automation.dailyCapMicrousd ?? (await getSpaceSettings(db)).automationDailyCapMicrousd;
          const spent = await automationSpendSince(
            db,
            automationId,
            dayStart(now(), space.timezone),
          );
          if (spent >= cap) {
            if (refuse) throw new AutomationError("over_budget", budgetMessage("automation_day"));
            skip = "budget";
          }
        }
        const fired = await fireAutomation(db, {
          automationId,
          triggerType: e.triggerType,
          triggerKey: e.key,
          triggerPayload: payload,
          ...(skip ? { skip } : {}),
          ...(e.retryOf ? { retryOf: e.retryOf } : {}),
          ...(e.firedBy ? { firedBy: e.firedBy } : {}),
        });
        if (!fired) return null;
        if (fired.created && !skip && e.seed) await e.seed(db, fired.run);
        return { ...fired, automation, skip };
      });
    });
    if (!result) return null;
    const { run, created, automation, skip } = result;
    if (!created) return { run, created };

    deps.events.emit("automation.run.changed", {
      spaceId: space.id,
      automationId,
      automationRunId: run.id,
    });
    deps.events.emit("automation.changed", { spaceId: space.id, automationId });
    if (!skip) {
      // The run starts in the background: a trigger is not held up by the first node.
      void deps.runner.advance(space, run.id).catch((err) => {
        log.error(
          { automationRunId: run.id, error: errorText(err) },
          "automations: a new run could not be started; the next tick tries again",
        );
      });
      return { run, created };
    }
    log.info({ automationId, skip, key: e.key }, "automations: a firing was skipped");
    if (!e.quiet) {
      try {
        const sessions = deps.services.get(Sessions);
        const thread = await sessions.routineThread(space, automationId);
        await sessions.post(space, thread.sessionId, {
          author: { kind: "automation", automationId },
          text: `${automation.name}: ${skipNote(skip, payload, space.timezone)}`,
          idempotencyKey: `${run.id}:card`,
        });
      } catch (err) {
        log.warn(
          { automationRunId: run.id, error: errorText(err) },
          "automations: could not post the skip note",
        );
      }
    }
    return { run, created };
  }

  return {
    fire,
    isArmed: (spaceId, automationId) => armed.has(keyOf(spaceId, automationId)),
    armError: (spaceId, automationId) => armErrors.get(keyOf(spaceId, automationId)),
    async openSpace(space) {
      const enabled = await withSpaceDb(tenantOf(space), (db) =>
        listAutomations(db, { enabledOnly: true }),
      );
      // Side by side: one slow or hung trigger does not hold up the others (H-02). Each `arm`
      // has its own deadline and never throws.
      await Promise.allSettled(
        enabled.map((automation) =>
          lock(`arm:${keyOf(space.id, automation.id)}`, () => arm(space, automation)),
        ),
      );
    },
    async closeSpace(spaceId) {
      for (const [key, entry] of [...armed]) {
        if (entry.spaceId !== spaceId) continue;
        await disarm(spaceId, key.slice(spaceId.length + 1));
      }
    },
    rearm(space, automationId) {
      return lock(`arm:${keyOf(space.id, automationId)}`, async () => {
        const automation = await withSpaceDb(tenantOf(space), (db) =>
          getAutomation(db, automationId),
        );
        if (!automation) return disarm(space.id, automationId);
        await arm(space, automation);
      });
    },
    async rearmPlugin(space, pluginId) {
      const enabled = await withSpaceDb(tenantOf(space), (db) =>
        listAutomations(db, { enabledOnly: true }),
      );
      const lookup = deps.lookup(space.id);
      const mine = enabled.filter(
        (a) => graphFacts(a.graph, lookup).triggerType.split(".")[0] === pluginId,
      );
      await Promise.allSettled(
        mine.map((automation) =>
          lock(`arm:${keyOf(space.id, automation.id)}`, () => arm(space, automation)),
        ),
      );
    },
  };
}
