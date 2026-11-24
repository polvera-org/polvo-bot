import { randomUUID } from "node:crypto";

import { and, asc, eq, gt, gte, inArray, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { ACTIVE_RUN_STATES, runEvents, runs, sessions } from "../schema/tenant.js";
import type { EndReason, OriginKind } from "../schema/tenant.js";
import { one } from "./util.js";

/**
 * Runs (one harness execution each) and their event log `run_events (run_id, seq)`.
 * Terminal states are final: every status write is a compare-and-set on an active state.
 */

export type Run = typeof runs.$inferSelect;
export type RunEventRow = typeof runEvents.$inferSelect;

export interface Grants {
  tools: string[];
  credentials: string[];
}

export interface RunCreate {
  sessionId: string;
  agentId: string;
  harness: string;
  model?: string | null;
  parentRunId?: string | null;
  /** Defaults to the run's own id (a root run). */
  rootRunId?: string | null;
  depth?: number;
  grants?: Grants;
  limits?: Record<string, unknown>;
  permission?: string | null;
  idempotencyKey?: string | null;
  /** Where the run came from: `owner` (a chat), `channel`, `automation`, `delegation`. */
  origin?: OriginKind | null;
}

export type RunCreateResult =
  | { ok: true; run: Run }
  /** A repeat of `idempotencyKey`: the first run. */
  | { ok: false; reason: "duplicate"; run: Run }
  /** CHAT-13: the session already has a queued or running run. */
  | { ok: false; reason: "busy"; activeRun: Run };

const TERMINAL_STATES = ["succeeded", "failed", "cancelled", "capped", "timed_out"] as const;
const isActive = () => inArray(runs.status, [...ACTIVE_RUN_STATES]);

/**
 * Creates a queued run. `thread_id` is copied from the session. Never throws on the two
 * unique indexes (so it is safe inside a transaction): a busy session or a repeated key
 * comes back as `ok: false`.
 */
export async function createRun(db: TenantDb, input: RunCreate): Promise<RunCreateResult> {
  const id = randomUUID();
  const [run] = await db
    .insert(runs)
    .values({
      id,
      sessionId: input.sessionId,
      threadId: sql`(select ${sessions.threadId} from ${sessions} where ${sessions.id} = ${input.sessionId})`,
      agentId: input.agentId,
      harness: input.harness,
      model: input.model ?? null,
      parentRunId: input.parentRunId ?? null,
      rootRunId: input.rootRunId ?? id,
      depth: input.depth ?? 0,
      grants: input.grants ?? { tools: [], credentials: [] },
      limits: input.limits ?? {},
      permission: input.permission ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      origin: input.origin ?? null,
    })
    .onConflictDoNothing()
    .returning();
  if (run) {
    await db
      .update(sessions)
      .set({ lastActivityAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(sessions.id, input.sessionId));
    return { ok: true, run };
  }
  if (input.idempotencyKey) {
    const [dup] = await db.select().from(runs).where(eq(runs.idempotencyKey, input.idempotencyKey));
    if (dup) return { ok: false, reason: "duplicate", run: dup };
  }
  const active = await getActiveRun(db, input.sessionId);
  if (active) return { ok: false, reason: "busy", activeRun: active };
  throw new Error("insert runs conflicted but no duplicate or active run was found");
}

export async function getRun(db: TenantDb, id: string): Promise<Run | null> {
  const [row] = await db.select().from(runs).where(eq(runs.id, id));
  return row ?? null;
}

export async function getRunByIdempotencyKey(db: TenantDb, key: string): Promise<Run | null> {
  const [row] = await db.select().from(runs).where(eq(runs.idempotencyKey, key));
  return row ?? null;
}

/** The session's queued or running run (at most one, by index). */
export async function getActiveRun(db: TenantDb, sessionId: string): Promise<Run | null> {
  const [row] = await db
    .select()
    .from(runs)
    .where(and(eq(runs.sessionId, sessionId), isActive()));
  return row ?? null;
}

export function listSessionRuns(db: TenantDb, sessionId: string): Promise<Run[]> {
  return db.select().from(runs).where(eq(runs.sessionId, sessionId)).orderBy(asc(runs.seq));
}

/** Recovery (section 5.5): every queued or running run, oldest first. */
export function listActiveRuns(db: TenantDb): Promise<Run[]> {
  return db.select().from(runs).where(isActive()).orderBy(asc(runs.createdAt), asc(runs.id));
}

export function listChildRuns(db: TenantDb, parentRunId: string): Promise<Run[]> {
  return db
    .select()
    .from(runs)
    .where(eq(runs.parentRunId, parentRunId))
    .orderBy(asc(runs.createdAt));
}

/** queued → running. Stamps `started_at` once. Null when the run is not queued or running. */
export async function markRunRunning(
  db: TenantDb,
  id: string,
  opts: { pid?: number | null } = {},
): Promise<Run | null> {
  const [row] = await db
    .update(runs)
    .set({
      status: "running",
      startedAt: sql`coalesce(${runs.startedAt}, now())`,
      ...(opts.pid !== undefined ? { pid: opts.pid } : {}),
      updatedAt: sql`now()`,
    })
    .where(and(eq(runs.id, id), isActive()))
    .returning();
  return row ?? null;
}

/**
 * Ends a run. Compare-and-set on an active state: a run already terminal is left alone and
 * null comes back. Clears `pid`.
 */
export async function finishRun(
  db: TenantDb,
  id: string,
  end: {
    status: (typeof TERMINAL_STATES)[number];
    endReason?: EndReason | null;
    errorMessage?: string | null;
    report?: unknown;
  },
): Promise<Run | null> {
  const [row] = await db
    .update(runs)
    .set({
      status: end.status,
      endReason: end.endReason ?? null,
      errorMessage: end.errorMessage ?? null,
      ...(end.report !== undefined ? { report: end.report } : {}),
      pid: null,
      finishedAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(runs.id, id), isActive()))
    .returning();
  return row ?? null;
}

/**
 * Sets the harness and model of a run that has not started yet (the router decides after the
 * run row exists). Compare-and-set on `queued`: null when the run is running or over.
 */
export async function setRunHarness(
  db: TenantDb,
  id: string,
  pick: { harness: string; model?: string | null },
): Promise<Run | null> {
  const [row] = await db
    .update(runs)
    .set({
      harness: pick.harness,
      ...(pick.model !== undefined ? { model: pick.model } : {}),
      updatedAt: sql`now()`,
    })
    .where(and(eq(runs.id, id), eq(runs.status, "queued")))
    .returning();
  return row ?? null;
}

/**
 * Records the harness process of an active run: the process group leader's pid and the binary
 * it was started as. Recovery signals that group after a crash, and only while it still runs
 * that binary. Null when the run is no longer active.
 */
export async function setRunProcess(
  db: TenantDb,
  id: string,
  proc: { pid: number; command: string | null },
): Promise<Run | null> {
  const [row] = await db
    .update(runs)
    .set({ pid: proc.pid, harnessCommand: proc.command, updatedAt: sql`now()` })
    .where(and(eq(runs.id, id), isActive()))
    .returning();
  return row ?? null;
}

/**
 * Usage checkpoint (at least every 5 s while active). Absolute values, not deltas. Only an
 * active run is changed: a late checkpoint cannot rewrite a finished run's totals.
 */
export async function checkpointRunUsage(
  db: TenantDb,
  id: string,
  u: {
    turns?: number;
    costMicrousd?: number;
    costEstimated?: boolean;
    /** A subscription run's API-equivalent figure (its own cost is stored as 0). */
    apiEquivMicrousd?: number;
    inputTokens?: number;
    outputTokens?: number;
  },
): Promise<void> {
  await db
    .update(runs)
    .set({
      ...(u.turns !== undefined ? { turns: u.turns } : {}),
      ...(u.costMicrousd !== undefined ? { costMicrousd: Math.round(u.costMicrousd) } : {}),
      ...(u.costEstimated !== undefined ? { costEstimated: u.costEstimated } : {}),
      ...(u.apiEquivMicrousd !== undefined
        ? { apiEquivMicrousd: Math.max(0, Math.round(u.apiEquivMicrousd)) }
        : {}),
      ...(u.inputTokens !== undefined ? { inputTokens: u.inputTokens } : {}),
      ...(u.outputTokens !== undefined ? { outputTokens: u.outputTokens } : {}),
      updatedAt: sql`now()`,
    })
    .where(and(eq(runs.id, id), isActive()));
}

/** Adds an app tool's cost to the run. */
export async function addRunToolCost(db: TenantDb, id: string, microusd: number): Promise<void> {
  await db
    .update(runs)
    .set({
      toolCostMicrousd: sql`${runs.toolCostMicrousd} + ${Math.round(microusd)}`,
      updatedAt: sql`now()`,
    })
    .where(eq(runs.id, id));
}

/**
 * DEL-5: adds a child's cost increment to `delegated_cost_microusd` of every ancestor of
 * `runId` (not the run itself), in one statement. Returns the ancestors updated.
 */
export async function addDelegatedCost(
  db: TenantDb,
  runId: string,
  microusd: number,
): Promise<number> {
  const res = await db.execute(sql`
    with recursive anc(id) as (
      select parent_run_id from runs where id = ${runId} and parent_run_id is not null
      union all
      select r.parent_run_id from runs r join anc on r.id = anc.id where r.parent_run_id is not null
    )
    update runs set delegated_cost_microusd = delegated_cost_microusd + ${Math.round(microusd)}, updated_at = now()
    where id in (select id from anc)`);
  return res.rowCount ?? 0;
}

/** Cost used against a run's own cap: own + tool + delegated. */
export function runSpend(
  run: Pick<Run, "costMicrousd" | "toolCostMicrousd" | "delegatedCostMicrousd">,
): number {
  return run.costMicrousd + run.toolCostMicrousd + run.delegatedCostMicrousd;
}

// ── Run events ─────────────────────────────────────────────────────────────

export interface RunEventInsert {
  seq: number;
  type: string;
  data: unknown;
}

/**
 * Stores a batch of one run's events and advances `runs.last_seq`, in one statement. A seq
 * already stored is skipped (a retried flush is idempotent).
 */
export async function appendRunEvents(
  db: TenantDb,
  runId: string,
  events: readonly RunEventInsert[],
): Promise<void> {
  if (events.length === 0) return;
  const payload = JSON.stringify(events.map((e) => ({ seq: e.seq, type: e.type, data: e.data })));
  await db.execute(sql`
    with ins as (
      insert into run_events (run_id, seq, type, data)
      select ${runId}::uuid, x.seq, x.type, x.data
      from jsonb_to_recordset(${payload}::jsonb) as x(seq int, type text, data jsonb)
      on conflict (run_id, seq) do nothing
      returning seq
    )
    update runs set last_seq = greatest(last_seq, coalesce((select max(seq) from ins), 0)), updated_at = now()
    where id = ${runId}::uuid`);
}

/** Events with `seq > afterSeq`, in order. */
export function listRunEvents(
  db: TenantDb,
  runId: string,
  opts: { afterSeq?: number; limit?: number } = {},
): Promise<RunEventRow[]> {
  const q = db
    .select()
    .from(runEvents)
    .where(and(eq(runEvents.runId, runId), gt(runEvents.seq, opts.afterSeq ?? 0)))
    .orderBy(asc(runEvents.seq));
  return opts.limit ? q.limit(opts.limit) : q;
}

/** Runs of one agent created since `since` (budget and history views). */
export function listAgentRunsSince(db: TenantDb, agentId: string, since: Date): Promise<Run[]> {
  return db
    .select()
    .from(runs)
    .where(and(eq(runs.agentId, agentId), gte(runs.createdAt, since)))
    .orderBy(asc(runs.createdAt));
}

export { TERMINAL_STATES };

/** Throws unless the row exists; for callers that already know it does. */
/**
 * How many tokens the session's conversation held at its last report (the newest `usage` event
 * with `contextTokens`). Null when the harness never said.
 */
export async function lastContextTokens(db: TenantDb, sessionId: string): Promise<number | null> {
  const [row] = await db
    .select({ tokens: sql<string | null>`${runEvents.data}->>'contextTokens'` })
    .from(runEvents)
    .innerJoin(runs, eq(runs.id, runEvents.runId))
    .where(
      and(
        eq(runs.sessionId, sessionId),
        eq(runEvents.type, "usage"),
        sql`${runEvents.data} ? 'contextTokens'`,
      ),
    )
    .orderBy(sql`${runs.createdAt} desc`, sql`${runEvents.seq} desc`)
    .limit(1);
  const n = row?.tokens == null ? NaN : Number(row.tokens);
  return Number.isFinite(n) ? n : null;
}

export async function requireRun(db: TenantDb, id: string): Promise<Run> {
  return one(await db.select().from(runs).where(eq(runs.id, id)), `run ${id}`);
}
