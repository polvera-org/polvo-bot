// The trigger manager (architecture 9.5). It arms the trigger node of every enabled automation
// when a space opens, re-arms on edit, disarms on disable, and turns a trigger's `fire` into a
// row in `automation_runs`.
//
// Firing is one insert with `on conflict (automation_id, trigger_key) do nothing`, so a firing
// starts at most one run however often it is reported: by two ticks, by two processes, or
// again after a restart (AUTO-6). What is decided at firing time is whether the run starts or
// is recorded as skipped: `missed` (the slot is too old), `overlap` (a run is still going,
// AUTO-7) or `budget` (the space's week or the automation's day is used up, AUTO-13).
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
  Redact,
  Sessions,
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

  async function disarm(spaceId: string, automationId: string): Promise<void> {
    const key = keyOf(spaceId, automationId);
    armErrors.delete(key);
    const entry = armed.get(key);
    if (!entry) return;
    armed.delete(key);
    try {
      await entry.disposable.dispose();
    } catch (err) {
      log.warn({ automationId, error: errorText(err) }, "automations: a trigger failed to disarm");
    }
  }

  async function arm(space: SpaceRef, automation: Automation): Promise<void> {
    const key = keyOf(space.id, automation.id);
    await disarm(space.id, automation.id);
    if (!automation.enabled || automation.deletedAt) return;
    const lookup = deps.lookup(space.id);
    const { trigger } = graphFacts(automation.graph, lookup);
    const registered = trigger ? lookup.nodeType(trigger.type) : undefined;
    try {
      if (!trigger || !registered?.value.arm)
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
          await fire(space, automation.id, { ...e, triggerType });
        },
      };
      const disposable = await registered.value.arm(ctx);
      armed.set(key, { disposable, pluginId: registered.pluginId, spaceId: space.id });
    } catch (err) {
      armErrors.set(key, errorText(err));
      log.error(
        { automationId: automation.id, error: errorText(err) },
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
        if (!skip && (await listActiveAutomationRuns(db, automationId)).length > 0) {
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
      for (const automation of enabled)
        await lock(`arm:${keyOf(space.id, automation.id)}`, () => arm(space, automation));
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
      for (const automation of enabled) {
        const { triggerType } = graphFacts(automation.graph, lookup);
        if (triggerType.split(".")[0] !== pluginId) continue;
        await lock(`arm:${keyOf(space.id, automation.id)}`, () => arm(space, automation));
      }
    },
  };
}
