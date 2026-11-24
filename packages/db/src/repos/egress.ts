import { bool, ts } from "../codec.js";
import type { Db } from "../db.js";
import type { EgressRefusal } from "../schema/tenant.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import { at, flag, insertRows, num, strN } from "./sql-write.js";
import type { Raw } from "./sql-write.js";

/**
 * Where runs' network went (agent's computer design, section 10): the egress proxy's decisions,
 * counted per run, host, port and verdict. The engine counts in memory and adds its counts here
 * now and then; host names only, never a path, query or body.
 */

export interface RunEgress {
  runId: string;
  host: string;
  port: number;
  allowed: boolean;
  reason: string | null;
  connects: number;
  firstAt: Date;
  lastAt: Date;
}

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

const toEgress = (r: Raw): RunEgress => ({
  runId: r.run_id as string,
  host: r.host as string,
  port: num(r.port),
  allowed: flag(r.allowed),
  reason: strN(r.reason),
  connects: num(r.connects),
  firstAt: at(r.first_at),
  lastAt: at(r.last_at),
});

/**
 * Adds counts: a new (run, host, port, verdict) is inserted, a known one gets its `connects`
 * added and its first and last times widened. Host names are stored lower case.
 */
async function addRunEgressImpl(db: Db, counts: RunEgressCount[]): Promise<void> {
  if (counts.length === 0) return;
  const rows = insertRows(
    counts.map((c) => ({
      run_id: c.runId,
      host: c.host.toLowerCase(),
      port: c.port,
      allowed: bool.enc(c.allowed, db.kind),
      reason: c.reason,
      connects: c.connects,
      first_at: ts.enc(c.firstAt, db.kind),
      last_at: ts.enc(c.lastAt, db.kind),
    })),
  );
  // CASE: Postgres has least()/greatest(), SQLite only multi-argument min()/max().
  await db.run(
    sql`INSERT INTO run_egress ${rows}
        ON CONFLICT (run_id, host, port, allowed) DO UPDATE SET
          connects = run_egress.connects + excluded.connects,
          reason = excluded.reason,
          first_at = CASE WHEN excluded.first_at < run_egress.first_at
                     THEN excluded.first_at ELSE run_egress.first_at END,
          last_at = CASE WHEN excluded.last_at > run_egress.last_at
                    THEN excluded.last_at ELSE run_egress.last_at END`,
  );
}

/** One run's hosts, most connections first. */
async function listRunEgressImpl(db: Db, runId: string): Promise<RunEgress[]> {
  const rows = await db.all(
    sql`SELECT * FROM run_egress WHERE run_id = ${runId} ORDER BY connects DESC, host, port`,
  );
  return rows.map(toEgress);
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
async function listSpaceEgressImpl(
  db: Db,
  o: { since: Date; refusedOnly?: boolean; limit?: number },
): Promise<SpaceEgressRow[]> {
  const since = ts.enc(o.since, db.kind);
  const refused = o.refusedOnly ? sql`AND allowed = ${bool.enc(false, db.kind)}` : sql``;
  // The group's latest reason: a correlated lookup over the same rows (no array_agg on SQLite).
  const rows = await db.all(
    sql`SELECT g.host, g.port, g.allowed, g.connects, g.runs, g.last_at,
          (SELECT e.reason FROM run_egress e
            WHERE e.host = g.host AND e.port = g.port AND e.allowed = g.allowed
              AND e.last_at >= ${since}
            ORDER BY e.last_at DESC LIMIT 1) AS reason
        FROM (SELECT host, port, allowed, sum(connects) AS connects,
                count(DISTINCT run_id) AS runs, max(last_at) AS last_at
              FROM run_egress WHERE last_at >= ${since} ${refused}
              GROUP BY host, port, allowed) g
        ORDER BY g.connects DESC, g.host LIMIT ${o.limit ?? 500}`,
  );
  return rows.map((r) => ({
    host: r.host as string,
    port: num(r.port),
    allowed: flag(r.allowed),
    reason: strN(r.reason) as EgressRefusal | null,
    connects: num(r.connects),
    runs: num(r.runs),
    lastAt: at(r.last_at),
  }));
}

/** Removes rows last seen before `before` (the sweep keeps 30 days). Returns how many. */
async function deleteRunEgressBeforeImpl(db: Db, before: Date): Promise<number> {
  return (await db.run(sql`DELETE FROM run_egress WHERE last_at < ${ts.enc(before, db.kind)}`))
    .changes;
}

export const addRunEgress = spaceFn(addRunEgressImpl);
export const listRunEgress = spaceFn(listRunEgressImpl);
export const listSpaceEgress = spaceFn(listSpaceEgressImpl);
export const deleteRunEgressBefore = spaceFn(deleteRunEgressBeforeImpl);
