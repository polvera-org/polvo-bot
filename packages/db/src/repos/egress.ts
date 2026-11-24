import { and, desc, eq, gte, lt, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { runEgress } from "../schema/tenant.js";
import type { EgressRefusal } from "../schema/tenant.js";

/**
 * Where runs' network went (agent's computer design, section 10): the egress proxy's decisions,
 * counted per run, host, port and verdict. The engine counts in memory and adds its counts here
 * now and then; host names only, never a path, query or body.
 */

export type RunEgress = typeof runEgress.$inferSelect;

/** One count to add. `reason` is null exactly when `allowed`. */
export interface RunEgressCount {
  runId: string;
  host: string;
  port: number;
  allowed: boolean;
  reason: EgressRefusal | null;
  connects: number;
  firstAt: Date;
  lastAt: Date;
}

/**
 * Adds counts: a new (run, host, port, verdict) is inserted, a known one gets its `connects`
 * added and its first and last times widened. Host names are stored lower case.
 */
export async function addRunEgress(db: TenantDb, counts: RunEgressCount[]): Promise<void> {
  if (counts.length === 0) return;
  await db
    .insert(runEgress)
    .values(counts.map((c) => ({ ...c, host: c.host.toLowerCase() })))
    .onConflictDoUpdate({
      target: [runEgress.runId, runEgress.host, runEgress.port, runEgress.allowed],
      set: {
        connects: sql`${runEgress.connects} + excluded.connects`,
        reason: sql`excluded.reason`,
        firstAt: sql`least(${runEgress.firstAt}, excluded.first_at)`,
        lastAt: sql`greatest(${runEgress.lastAt}, excluded.last_at)`,
      },
    });
}

/** One run's hosts, most connections first. */
export async function listRunEgress(db: TenantDb, runId: string): Promise<RunEgress[]> {
  return db
    .select()
    .from(runEgress)
    .where(eq(runEgress.runId, runId))
    .orderBy(desc(runEgress.connects), runEgress.host, runEgress.port);
}

/** A host across the space's runs since a time. */
export interface SpaceEgressRow {
  host: string;
  port: number;
  allowed: boolean;
  /** The last refusal's reason; null when allowed. */
  reason: EgressRefusal | null;
  connects: number;
  runs: number;
  lastAt: Date;
}

/** The space's hosts last reached at or after `since`, most connections first. */
export async function listSpaceEgress(
  db: TenantDb,
  o: { since: Date; refusedOnly?: boolean; limit?: number },
): Promise<SpaceEgressRow[]> {
  const rows = await db
    .select({
      host: runEgress.host,
      port: runEgress.port,
      allowed: runEgress.allowed,
      reason: sql<
        string | null
      >`(array_agg(${runEgress.reason} order by ${runEgress.lastAt} desc))[1]`,
      connects: sql<number>`sum(${runEgress.connects})::int`,
      runs: sql<number>`count(distinct ${runEgress.runId})::int`,
      lastAt: sql<Date>`max(${runEgress.lastAt})`.mapWith(runEgress.lastAt),
    })
    .from(runEgress)
    .where(
      and(
        gte(runEgress.lastAt, o.since),
        o.refusedOnly ? eq(runEgress.allowed, false) : undefined,
      ),
    )
    .groupBy(runEgress.host, runEgress.port, runEgress.allowed)
    .orderBy(desc(sql`sum(${runEgress.connects})`), runEgress.host)
    .limit(o.limit ?? 500);
  return rows.map((r) => ({ ...r, reason: r.reason as EgressRefusal | null }));
}

/** Removes rows last seen before `before` (the sweep keeps 30 days). Returns how many. */
export async function deleteRunEgressBefore(db: TenantDb, before: Date): Promise<number> {
  const gone = await db
    .delete(runEgress)
    .where(lt(runEgress.lastAt, before))
    .returning({ runId: runEgress.runId });
  return gone.length;
}
