import { bool, ts } from "../codec.js";
import type { Db, SpaceRef } from "../db.js";
import type { SpendKind } from "../schema/tenant.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import { at, flag, insertValues, newId, num, strN } from "./sql-write.js";
import type { Raw } from "./sql-write.js";
import { one } from "./util.js";

/**
 * Spend (SAFE-8, 11.3): computed, not kept in a ledger. A week starts Monday 00:00 in the
 * space's time zone. Space week = runs' own + tool cost, plus `spend` rows. Agent week = the
 * same over that agent's runs. Delegated cost is not added again: the child run counts itself.
 */

export interface SpendRow {
  id: string;
  kind: string;
  ref: string | null;
  agentId: string | null;
  microusd: number;
  estimated: boolean;
  createdAt: Date;
}

const toSpend = (r: Raw): SpendRow => ({
  id: r.id as string,
  kind: r.kind as string,
  ref: strN(r.ref),
  agentId: strN(r.agent_id),
  microusd: num(r.microusd),
  estimated: flag(r.estimated),
  createdAt: at(r.created_at),
});

async function recordSpendImpl(
  db: Db,
  entry: {
    kind: SpendKind;
    microusd: number;
    estimated?: boolean;
    ref?: string | null;
    /** The agent it was spent for (a router pick, a summary), when there is one. */
    agentId?: string | null;
  },
): Promise<SpendRow> {
  const values = insertValues({
    id: newId(),
    kind: entry.kind,
    ref: entry.ref,
    agent_id: entry.agentId,
    microusd: Math.round(entry.microusd),
    estimated: bool.enc(entry.estimated ?? false, db.kind),
    created_at: ts.enc(new Date(), db.kind),
  });
  return toSpend(one(await db.all(sql`INSERT INTO spend ${values} RETURNING *`), "insert spend"));
}

// ── Time zone maths (app clock; no database time functions) ────────────────

/** Offset (ms, local minus UTC) of `tz` at the instant `date`. */
function tzOffsetMs(date: Date, tz: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(date)
      .map((x) => [x.type, Number(x.value)]),
  ) as Record<Intl.DateTimeFormatPartTypes, number>;
  return (
    Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) -
    Math.floor(date.getTime() / 1000) * 1000
  );
}

/** The instant of local midnight `daysBack` days before `at`'s local date in `tz`. */
function localMidnight(at: Date, tz: string, daysBack: (wall: Date) => number): Date {
  const wall = new Date(at.getTime() + tzOffsetMs(at, tz));
  const midnight = Date.UTC(
    wall.getUTCFullYear(),
    wall.getUTCMonth(),
    wall.getUTCDate() - daysBack(wall),
  );
  let instant = midnight - tzOffsetMs(new Date(midnight), tz);
  instant = midnight - tzOffsetMs(new Date(instant), tz); // the offset may differ across a DST edge
  return new Date(instant);
}

/**
 * Monday 00:00 of the current week in `timezone` (IANA name), as an instant. Computed on the app
 * clock; the first argument is unused and kept for callers that pass a space or a handle.
 */
export function weekStart(
  _space: SpaceRef | Db | undefined,
  timezone: string,
  at: Date = new Date(),
): Promise<Date> {
  return Promise.resolve(localMidnight(at, timezone, (wall) => (wall.getUTCDay() + 6) % 7));
}

/** 00:00 of the current day in `timezone`, as an instant (automation daily caps). */
export function dayStart(
  _space: SpaceRef | Db | undefined,
  timezone: string,
  at: Date = new Date(),
): Promise<Date> {
  return Promise.resolve(localMidnight(at, timezone, () => 0));
}

/** 00:00 of the first day of the current month in `timezone`, as an instant (the budget screen). */
export function monthStart(timezone: string, at: Date = new Date()): Date {
  return localMidnight(at, timezone, (wall) => wall.getUTCDate() - 1);
}

/** Sum of run costs (own + tool) and, optionally, `spend` rows since `since`. */
async function sumSince(db: Db, since: Date, agentId: string | null, withSpend: boolean) {
  const s = ts.enc(since, db.kind);
  const runAgent = agentId === null ? sql`` : sql`AND agent_id = ${agentId}`;
  const r = await db.one<{ total: unknown }>(
    sql`SELECT coalesce(sum(cost_microusd + tool_cost_microusd), 0) AS total
        FROM runs WHERE created_at >= ${s} ${runAgent}`,
  );
  if (!withSpend) return num(r?.total ?? 0);
  const x = await db.one<{ total: unknown }>(
    sql`SELECT coalesce(sum(microusd), 0) AS total FROM spend WHERE created_at >= ${s} ${runAgent}`,
  );
  return num(r?.total ?? 0) + num(x?.total ?? 0);
}

/** Space spend since `since`: runs (own + tool cost) plus `spend` rows. */
async function spaceSpendSinceImpl(db: Db, since: Date): Promise<number> {
  return sumSince(db, since, null, true);
}

/**
 * One agent's run spend since `since`. With `includeSpend`, also the `spend` rows recorded for
 * that agent (its router picks and summaries); without it, runs only, as before.
 */
async function agentSpendSinceImpl(
  db: Db,
  agentId: string,
  since: Date,
  opts: { includeSpend?: boolean } = {},
): Promise<number> {
  return sumSince(db, since, agentId, opts.includeSpend ?? false);
}

export const recordSpend = spaceFn(recordSpendImpl);
export const spaceSpendSince = spaceFn(spaceSpendSinceImpl);
export const agentSpendSince = spaceFn(agentSpendSinceImpl);
