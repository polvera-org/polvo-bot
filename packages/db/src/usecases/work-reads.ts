// What an automation can read about the space's work before it decides to wake an agent (#643):
// the agent runs started since a local midnight, the agents working now, and what waits on the
// owner. Generic reads for the automations' read steps; every count is space-wide and each read is
// pure, so repeating one is harmless.
import { ts } from "../codec.js";
import type { SpaceRef } from "../db.js";
import { num } from "../repos/rows.js";
import { onSpace } from "../scope.js";
import { sql } from "../sql.js";
import { BUSY_CHILD_STATES } from "../types.js";
import type { ChildState } from "../types.js";
import { countAwaitingOwner } from "./awaiting-owner.js";

/** Agent runs created at or after an instant, by state. */
export interface RunsSince {
  /** Every run created since, whatever its state. */
  started: number;
  queued: number;
  running: number;
  succeeded: number;
  failed: number;
  /** Stopped by someone (`cancelled`). */
  cancelled: number;
  /** Stopped by a cap: budget, turns or the space's limits (`capped`). */
  capped: number;
  timedOut: number;
  /** Children (chats a lead started with `spawn`) created since, closed ones included. */
  childrenStarted: number;
}

/**
 * The agent runs created at or after `since` (the caller's local midnight), by state, and the
 * children started since then.
 */
export function readRunsSince(space: SpaceRef, since: Date): Promise<RunsSince> {
  return onSpace(space, async (db) => {
    const at = ts.enc(since, db.kind);
    const count = (status: string) =>
      sql`coalesce(sum(CASE WHEN status = ${status} THEN 1 ELSE 0 END), 0)`;
    const runs = await db.one<Record<string, unknown>>(sql`
      SELECT
        count(*) AS started,
        ${count("queued")} AS queued,
        ${count("running")} AS running,
        ${count("succeeded")} AS succeeded,
        ${count("failed")} AS failed,
        ${count("cancelled")} AS cancelled,
        ${count("capped")} AS capped,
        ${count("timed_out")} AS timed_out
      FROM runs WHERE created_at >= ${at}`);
    const kids = await db.one<{ started: unknown }>(
      sql`SELECT count(*) AS started FROM children WHERE created_at >= ${at}`,
    );
    const n = (k: string) => num(runs?.[k] ?? 0);
    return {
      started: n("started"),
      queued: n("queued"),
      running: n("running"),
      succeeded: n("succeeded"),
      failed: n("failed"),
      cancelled: n("cancelled"),
      capped: n("capped"),
      timedOut: n("timed_out"),
      childrenStarted: num(kids?.started ?? 0),
    };
  });
}

/** Who is working now. */
export interface AgentsWorking {
  /** Runs with a slot (`running`), of any agent and origin. */
  runsActive: number;
  /** Runs waiting for a slot (`queued`). */
  runsQueued: number;
  /** The agents with a running or queued run, by name, sorted, each once. */
  agents: string[];
  /** Open children, chat not archived, in `queued`, `running` or `waiting`. */
  childrenWorking: number;
  /** Open children, chat not archived, in `failed`, `conflicts` or `stopped`. */
  childrenStuck: number;
}

const WORKING: readonly ChildState[] = BUSY_CHILD_STATES;
const STUCK: readonly ChildState[] = ["failed", "conflicts", "stopped"];

/**
 * The runs and children at work now. `exceptRunId` leaves out the calling run (an agent asking
 * from its own run is not "busy" by asking).
 */
export function readAgentsWorking(
  space: SpaceRef,
  o: { exceptRunId?: string | null } = {},
): Promise<AgentsWorking> {
  return onSpace(space, async (db) => {
    const notMine = o.exceptRunId ? sql`AND r.id <> ${o.exceptRunId}` : sql``;
    // The IN list as `runs_one_active_uq`'s WHERE has it, so SQLite can use that partial index.
    const rows = await db.all<{ status: unknown; name: unknown }>(sql`
      SELECT r.status AS status, a.name AS name
      FROM runs r LEFT JOIN agents a ON a.id = r.agent_id
      WHERE r.status IN ('queued', 'running') ${notMine}`);
    const kids = await db.one<{ working: unknown; stuck: unknown }>(sql`
      SELECT
        coalesce(sum(CASE WHEN c.state IN ${sql.in([...WORKING])} THEN 1 ELSE 0 END), 0) AS working,
        coalesce(sum(CASE WHEN c.state IN ${sql.in([...STUCK])} THEN 1 ELSE 0 END), 0) AS stuck
      FROM children c LEFT JOIN threads t ON t.id = c.child_thread_id
      WHERE c.closed_at IS NULL AND t.archived_at IS NULL`);
    const names = new Set(
      rows.map((r) => (typeof r.name === "string" ? r.name : "")).filter(Boolean),
    );
    return {
      runsActive: rows.filter((r) => r.status === "running").length,
      runsQueued: rows.filter((r) => r.status === "queued").length,
      agents: [...names].sort((a, b) => a.localeCompare(b)),
      childrenWorking: num(kids?.working ?? 0),
      childrenStuck: num(kids?.stuck ?? 0),
    };
  });
}

/**
 * How many things wait on the owner now: open review items, approvals still pending and not past
 * their time, change proposals and pull request proposals waiting on a decision, and open pull
 * requests the space's agents opened, drafts left out, each once (`countAwaitingOwner`).
 */
export function readWaitingOnOwner(space: SpaceRef): Promise<number> {
  return onSpace(space, (db) => countAwaitingOwner(db));
}
