import { and, eq, gte, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { runs, spend } from "../schema/tenant.js";
import type { SpendKind } from "../schema/tenant.js";
import { one } from "./util.js";

/**
 * Spend (SAFE-8, 11.3): computed, not kept in a ledger. A week starts Monday 00:00 in the
 * space's time zone. Space week = runs' own + tool cost, plus `spend` rows. Agent week = the
 * same over that agent's runs. Delegated cost is not added again: the child run counts itself.
 */

export type SpendRow = typeof spend.$inferSelect;

export async function recordSpend(
  db: TenantDb,
  entry: {
    kind: SpendKind;
    microusd: number;
    estimated?: boolean;
    ref?: string | null;
    /** The agent it was spent for (a router pick, a summary), when there is one. */
    agentId?: string | null;
  },
): Promise<SpendRow> {
  return one(
    await db
      .insert(spend)
      .values({
        ...entry,
        microusd: Math.round(entry.microusd),
        estimated: entry.estimated ?? false,
      })
      .returning(),
    "insert spend",
  );
}

/** Monday 00:00 of the current week in `timezone` (IANA name), as an instant. */
export async function weekStart(
  db: TenantDb,
  timezone: string,
  at: Date = new Date(),
): Promise<Date> {
  const res = await db.execute<{ start: Date }>(
    sql`select (date_trunc('week', ${at.toISOString()}::timestamptz at time zone ${timezone}) at time zone ${timezone}) as start`,
  );
  return new Date(one(res.rows, "week start").start);
}

/** 00:00 of the current day in `timezone`, as an instant (automation daily caps). */
export async function dayStart(
  db: TenantDb,
  timezone: string,
  at: Date = new Date(),
): Promise<Date> {
  const res = await db.execute<{ start: Date }>(
    sql`select (date_trunc('day', ${at.toISOString()}::timestamptz at time zone ${timezone}) at time zone ${timezone}) as start`,
  );
  return new Date(one(res.rows, "day start").start);
}

/** Space spend since `since`: runs (own + tool cost) plus `spend` rows. */
export async function spaceSpendSince(db: TenantDb, since: Date): Promise<number> {
  const [r] = await db
    .select({
      total: sql<string>`coalesce(sum(${runs.costMicrousd} + ${runs.toolCostMicrousd}), 0)`,
    })
    .from(runs)
    .where(gte(runs.createdAt, since));
  const [s] = await db
    .select({ total: sql<string>`coalesce(sum(${spend.microusd}), 0)` })
    .from(spend)
    .where(gte(spend.createdAt, since));
  return Number(r?.total ?? 0) + Number(s?.total ?? 0);
}

/**
 * One agent's run spend since `since`. With `includeSpend`, also the `spend` rows recorded for
 * that agent (its router picks and summaries); without it, runs only, as before.
 */
export async function agentSpendSince(
  db: TenantDb,
  agentId: string,
  since: Date,
  opts: { includeSpend?: boolean } = {},
): Promise<number> {
  const [r] = await db
    .select({
      total: sql<string>`coalesce(sum(${runs.costMicrousd} + ${runs.toolCostMicrousd}), 0)`,
    })
    .from(runs)
    .where(and(eq(runs.agentId, agentId), gte(runs.createdAt, since)));
  if (!opts.includeSpend) return Number(r?.total ?? 0);
  const [s] = await db
    .select({ total: sql<string>`coalesce(sum(${spend.microusd}), 0)` })
    .from(spend)
    .where(and(eq(spend.agentId, agentId), gte(spend.createdAt, since)));
  return Number(r?.total ?? 0) + Number(s?.total ?? 0);
}
