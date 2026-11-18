// The kernel's `Budget` service, plus what the engine needs around a run. Spend is computed from
// the database, never kept in a ledger (architecture 11.3): space week = runs' own + tool cost plus
// `spend` rows since Monday 00:00 in the space's time zone; agent week = the same over that agent's
// runs. Estimated costs count like any other (SAFE-9).
import type { BillingMode, BudgetCap, BudgetService, SpaceRef } from "@polvo/kernel";
import {
  agentSpendSince,
  automationSpendSince,
  dayStart,
  getAgent,
  getAutomation,
  getSpaceSettings,
  recordSpend,
  spaceSpendSince,
  weekStart,
  withSpaceDb,
} from "@polvo/db";
import type { TenantDb } from "@polvo/db";

import { remaining, resolveCaps, wouldExceed } from "./caps.js";
import type { ResolvedCaps } from "./caps.js";

export type BudgetSpace = Pick<SpaceRef, "id" | "schemaName" | "timezone">;

export interface BudgetRefusal {
  ok: false;
  cap: BudgetCap;
  /** When the cap frees up (ISO). Absent for `run` and `call`. */
  resetsAt?: string;
  capMicrousd: number;
  spentMicrousd: number;
}

export interface AutomationRefusal {
  ok: false;
  cap: "automation_day";
  resetsAt: string;
  capMicrousd: number;
  spentMicrousd: number;
}

export interface BudgetUsage {
  caps: ResolvedCaps;
  weekStartsAt: string;
  weekResetsAt: string;
  spaceWeekMicrousd: number;
  /** Present when an agent was named. */
  agentWeekMicrousd?: number;
}

/** What a new run may spend, and which limit decided it. */
export interface RunPlan {
  ok: true;
  /** The run's live cap: min(run cap, what is left of the agent's and the space's week, the parent's remainder). */
  capMicrousd: number;
  binding: "run" | "agent_week" | "space_week" | "parent";
  caps: ResolvedCaps;
}

export interface EngineBudget extends BudgetService {
  check(
    space: BudgetSpace,
    q: { agentId?: string; estimateMicrousd: number },
  ): Promise<{ ok: true } | BudgetRefusal>;
  caps(space: BudgetSpace, q?: { agentId?: string; automationId?: string }): Promise<ResolvedCaps>;
  usage(space: BudgetSpace, q?: { agentId?: string }): Promise<BudgetUsage>;
  /**
   * Before a run starts (SAFE-9): refused when the agent's or the space's week is used up, else the
   * run's cap. A delegated child passes its parent's remainder (DEL-5).
   *
   * `billing: "subscription"`: never refused. Its own cost is not a bill, so the weeks do not
   * apply to it; the cap is still computed (and may be 0) and bounds only the real money it
   * spends, paid tools and metered helpers.
   */
  planRun(
    space: BudgetSpace,
    q: { agentId: string; parentRemainingMicrousd?: number; billing?: BillingMode },
  ): Promise<RunPlan | BudgetRefusal>;
  /** AUTO-13: an automation's daily cap, then the space's week. */
  checkAutomation(
    space: BudgetSpace,
    q: { automationId: string; estimateMicrousd: number },
  ): Promise<{ ok: true } | AutomationRefusal | BudgetRefusal>;
  /** A tool call estimated above the per-call cap needs approval rather than a refusal. */
  needsCallApproval(space: BudgetSpace, estimateMicrousd: number): Promise<boolean>;
}

const ctxOf = (s: BudgetSpace) => ({ spaceId: s.id, schemaName: s.schemaName });
const DAY_MS = 86_400_000;

async function capsIn(
  db: TenantDb,
  q: { agentId?: string; automationId?: string },
): Promise<ResolvedCaps> {
  const settings = await getSpaceSettings(db);
  const agent = q.agentId ? await getAgent(db, q.agentId) : null;
  const automation = q.automationId ? await getAutomation(db, q.automationId) : null;
  return resolveCaps(settings, agent, automation);
}

/** Monday 00:00 of this week and of the next, in the space's time zone (DST-safe). */
async function weekBounds(
  db: TenantDb,
  timezone: string,
  now: Date,
): Promise<{ start: Date; next: Date }> {
  const start = await weekStart(db, timezone, now);
  const next = await weekStart(db, timezone, new Date(start.getTime() + 7.5 * DAY_MS));
  return { start, next };
}

export function createBudgetService(o: { now?: () => Date } = {}): EngineBudget {
  const now = o.now ?? (() => new Date());

  const service: EngineBudget = {
    check(space, q) {
      return withSpaceDb(ctxOf(space), async (db) => {
        const caps = await capsIn(db, q);
        const { start, next } = await weekBounds(db, space.timezone, now());
        const resetsAt = next.toISOString();
        const spaceSpent = await spaceSpendSince(db, start);
        if (wouldExceed(caps.spaceWeekMicrousd, spaceSpent, q.estimateMicrousd)) {
          return {
            ok: false,
            cap: "space_week",
            resetsAt,
            capMicrousd: caps.spaceWeekMicrousd,
            spentMicrousd: spaceSpent,
          };
        }
        if (q.agentId) {
          const agentSpent = await agentSpendSince(db, q.agentId, start, { includeSpend: true });
          if (wouldExceed(caps.agentWeekMicrousd, agentSpent, q.estimateMicrousd)) {
            return {
              ok: false,
              cap: "agent_week",
              resetsAt,
              capMicrousd: caps.agentWeekMicrousd,
              spentMicrousd: agentSpent,
            };
          }
        }
        return { ok: true };
      });
    },

    async record(space, entry) {
      await withSpaceDb(ctxOf(space), (db) =>
        recordSpend(db, {
          kind: entry.kind,
          microusd: Math.max(0, Math.round(entry.microusd)),
          estimated: entry.estimated,
          ref: entry.ref ?? null,
          agentId: entry.agentId ?? null,
        }),
      );
    },

    caps: (space, q = {}) => withSpaceDb(ctxOf(space), (db) => capsIn(db, q)),

    usage(space, q = {}) {
      return withSpaceDb(ctxOf(space), async (db) => {
        const caps = await capsIn(db, q);
        const { start, next } = await weekBounds(db, space.timezone, now());
        const usage: BudgetUsage = {
          caps,
          weekStartsAt: start.toISOString(),
          weekResetsAt: next.toISOString(),
          spaceWeekMicrousd: await spaceSpendSince(db, start),
        };
        if (q.agentId)
          usage.agentWeekMicrousd = await agentSpendSince(db, q.agentId, start, {
            includeSpend: true,
          });
        return usage;
      });
    },

    planRun(space, q) {
      return withSpaceDb(ctxOf(space), async (db) => {
        const caps = await capsIn(db, q);
        const { start, next } = await weekBounds(db, space.timezone, now());
        const resetsAt = next.toISOString();
        const spaceSpent = await spaceSpendSince(db, start);
        const subscription = q.billing === "subscription";
        if (!subscription && spaceSpent >= caps.spaceWeekMicrousd) {
          return {
            ok: false,
            cap: "space_week",
            resetsAt,
            capMicrousd: caps.spaceWeekMicrousd,
            spentMicrousd: spaceSpent,
          } as const;
        }
        const agentSpent = await agentSpendSince(db, q.agentId, start, { includeSpend: true });
        if (!subscription && agentSpent >= caps.agentWeekMicrousd) {
          return {
            ok: false,
            cap: "agent_week",
            resetsAt,
            capMicrousd: caps.agentWeekMicrousd,
            spentMicrousd: agentSpent,
          } as const;
        }
        const options: [RunPlan["binding"], number][] = [
          ["run", caps.runMicrousd],
          ["agent_week", remaining(caps.agentWeekMicrousd, agentSpent)],
          ["space_week", remaining(caps.spaceWeekMicrousd, spaceSpent)],
        ];
        if (q.parentRemainingMicrousd !== undefined) {
          options.push(["parent", Math.max(0, Math.floor(q.parentRemainingMicrousd))]);
        }
        // Ties go to the earlier entry: the run's own cap is the least surprising explanation.
        const [binding, capMicrousd] = options.reduce((a, b) => (b[1] < a[1] ? b : a));
        if (!subscription && capMicrousd <= 0) {
          return { ok: false, cap: "run", capMicrousd: 0, spentMicrousd: 0 } as const;
        }
        return { ok: true, capMicrousd, binding, caps } as const;
      });
    },

    checkAutomation(space, q) {
      return withSpaceDb(ctxOf(space), async (db) => {
        const caps = await capsIn(db, { automationId: q.automationId });
        const at = now();
        const today = await dayStart(db, space.timezone, at);
        const tomorrow = await dayStart(
          db,
          space.timezone,
          new Date(today.getTime() + 1.5 * DAY_MS),
        );
        const daySpent = await automationSpendSince(db, q.automationId, today);
        if (wouldExceed(caps.automationDayMicrousd, daySpent, q.estimateMicrousd)) {
          return {
            ok: false,
            cap: "automation_day",
            resetsAt: tomorrow.toISOString(),
            capMicrousd: caps.automationDayMicrousd,
            spentMicrousd: daySpent,
          } as const;
        }
        const { start, next } = await weekBounds(db, space.timezone, at);
        const spaceSpent = await spaceSpendSince(db, start);
        if (wouldExceed(caps.spaceWeekMicrousd, spaceSpent, q.estimateMicrousd)) {
          return {
            ok: false,
            cap: "space_week",
            resetsAt: next.toISOString(),
            capMicrousd: caps.spaceWeekMicrousd,
            spentMicrousd: spaceSpent,
          } as const;
        }
        return { ok: true } as const;
      });
    },

    async needsCallApproval(space, estimateMicrousd) {
      const caps = await service.caps(space);
      return estimateMicrousd > caps.perCallMicrousd;
    },
  };
  return service;
}

/** "$1.23", from integer micro-USD. Sub-cent amounts show as "<$0.01". */
export function formatMicrousd(microusd: number): string {
  if (microusd > 0 && microusd < 10_000) return "<$0.01";
  return `$${(microusd / 1_000_000).toFixed(2)}`;
}

const CAP_NAMES: Record<BudgetCap | "automation_day", string> = {
  run: "this run's budget",
  call: "the per-call limit",
  agent_week: "this agent's weekly budget",
  space_week: "the space's weekly budget",
  automation_day: "this automation's daily budget",
};

/**
 * The sentence an owner reads when a budget refuses something (SAFE-9: which cap, and when it
 * resets). `estimated` adds that the figure includes estimates.
 */
export function describeRefusal(
  r: { cap: BudgetCap | "automation_day"; resetsAt?: string; capMicrousd: number },
  timezone: string,
  opts: { estimated?: boolean } = {},
): string {
  const name = CAP_NAMES[r.cap];
  let text = `${name[0]!.toUpperCase()}${name.slice(1)} (${formatMicrousd(r.capMicrousd)}) is used up.`;
  if (r.resetsAt) {
    const when = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(r.resetsAt));
    text += ` It resets ${when} (${timezone}).`;
  }
  if (opts.estimated) text += " Part of the spend is estimated.";
  return text;
}
