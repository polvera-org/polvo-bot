import { randomUUID } from "node:crypto";

import { bool, json, ts } from "../codec.js";
import type { Db } from "../db.js";
import { ACTIVE_RUN_STATES } from "../schema/tenant.js";
import type { EndReason, OriginKind } from "../schema/tenant.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import type { Sql } from "../sql.js";
import { nextSeq, now, runEventRow, runRow } from "./conversation-rows.js";
import type { Run, RunEventRow } from "./conversation-rows.js";
import { one } from "./util.js";

/**
 * Runs (one harness execution each) and their event log `run_events (run_id, seq)`.
 * Terminal states are final: every status write is a compare-and-set on an active state.
 */

export type { Run, RunEventRow } from "./conversation-rows.js";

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
const IS_ACTIVE = sql`status IN ${sql.in([...ACTIVE_RUN_STATES])}`;
const js = json<unknown>();

const decodeAll = (db: Db, rows: Record<string, unknown>[]): Run[] =>
  rows.map((r) => runRow(r, db.kind));

/** An `UPDATE runs … RETURNING *` that may match nothing. */
async function updateOne(db: Db, q: Sql): Promise<Run | null> {
  const row = await db.one(q);
  return row ? runRow(row, db.kind) : null;
}

/**
 * Creates a queued run. `thread_id` is copied from the session. Never throws on the two
 * unique indexes (so it is safe inside a transaction): a busy session or a repeated key
 * comes back as `ok: false`.
 */
async function createRunImpl(db: Db, input: RunCreate): Promise<RunCreateResult> {
  const id = randomUUID();
  const at = now(db.kind);
  const seq = await nextSeq(db);
  const inserted = await db.one(sql`
    INSERT INTO runs (id, session_id, thread_id, seq, agent_id, harness, model, parent_run_id,
      root_run_id, depth, grants, limits, permission, idempotency_key, origin, created_at, updated_at)
    VALUES (${id}, ${input.sessionId},
      (SELECT thread_id FROM sessions WHERE id = ${input.sessionId}),
      ${seq}, ${input.agentId}, ${input.harness}, ${input.model ?? null}, ${input.parentRunId ?? null},
      ${input.rootRunId ?? id}, ${input.depth ?? 0},
      ${js.enc(input.grants ?? { tools: [], credentials: [] }, db.kind)},
      ${js.enc(input.limits ?? {}, db.kind)}, ${input.permission ?? null},
      ${input.idempotencyKey ?? null}, ${input.origin ?? null}, ${at}, ${at})
    ON CONFLICT DO NOTHING
    RETURNING *`);
  if (inserted) {
    await db.run(
      sql`UPDATE sessions SET last_activity_at = ${at}, updated_at = ${at} WHERE id = ${input.sessionId}`,
    );
    return { ok: true, run: runRow(inserted, db.kind) };
  }
  if (input.idempotencyKey) {
    const dup = await getRunByIdempotencyKeyImpl(db, input.idempotencyKey);
    if (dup) return { ok: false, reason: "duplicate", run: dup };
  }
  const active = await getActiveRunImpl(db, input.sessionId);
  if (active) return { ok: false, reason: "busy", activeRun: active };
  throw new Error("insert runs conflicted but no duplicate or active run was found");
}

async function getRunImpl(db: Db, id: string): Promise<Run | null> {
  const row = await db.one(sql`SELECT * FROM runs WHERE id = ${id}`);
  return row ? runRow(row, db.kind) : null;
}

async function getRunByIdempotencyKeyImpl(db: Db, key: string): Promise<Run | null> {
  const row = await db.one(sql`SELECT * FROM runs WHERE idempotency_key = ${key}`);
  return row ? runRow(row, db.kind) : null;
}

/** The session's queued or running run (at most one, by index). */
async function getActiveRunImpl(db: Db, sessionId: string): Promise<Run | null> {
  const row = await db.one(
    sql`SELECT * FROM runs WHERE session_id = ${sessionId} AND ${IS_ACTIVE}`,
  );
  return row ? runRow(row, db.kind) : null;
}

async function listSessionRunsImpl(db: Db, sessionId: string): Promise<Run[]> {
  return decodeAll(
    db,
    await db.all(sql`SELECT * FROM runs WHERE session_id = ${sessionId} ORDER BY seq`),
  );
}

/** Recovery (section 5.5): every queued or running run, oldest first. */
async function listActiveRunsImpl(db: Db): Promise<Run[]> {
  return decodeAll(
    db,
    await db.all(sql`SELECT * FROM runs WHERE ${IS_ACTIVE} ORDER BY created_at, id`),
  );
}

async function listChildRunsImpl(db: Db, parentRunId: string): Promise<Run[]> {
  return decodeAll(
    db,
    await db.all(sql`SELECT * FROM runs WHERE parent_run_id = ${parentRunId} ORDER BY created_at`),
  );
}

/** queued → running. Stamps `started_at` once. Null when the run is not queued or running. */
function markRunRunningImpl(
  db: Db,
  id: string,
  opts: { pid?: number | null } = {},
): Promise<Run | null> {
  const at = now(db.kind);
  const pid = opts.pid !== undefined ? sql`, pid = ${opts.pid}` : sql``;
  return updateOne(
    db,
    sql`UPDATE runs SET status = 'running', started_at = coalesce(started_at, ${at})${pid},
      updated_at = ${at}
    WHERE id = ${id} AND ${IS_ACTIVE}
    RETURNING *`,
  );
}

/**
 * Ends a run. Compare-and-set on an active state: a run already terminal is left alone and
 * null comes back. Clears `pid`.
 */
function finishRunImpl(
  db: Db,
  id: string,
  end: {
    status: (typeof TERMINAL_STATES)[number];
    endReason?: EndReason | null;
    errorMessage?: string | null;
    report?: unknown;
  },
): Promise<Run | null> {
  const at = now(db.kind);
  const report =
    end.report !== undefined
      ? sql`, report = ${end.report === null ? null : js.enc(end.report, db.kind)}`
      : sql``;
  return updateOne(
    db,
    sql`UPDATE runs SET status = ${end.status}, end_reason = ${end.endReason ?? null},
      error_message = ${end.errorMessage ?? null}${report}, pid = NULL, finished_at = ${at},
      updated_at = ${at}
    WHERE id = ${id} AND ${IS_ACTIVE}
    RETURNING *`,
  );
}

/**
 * Sets the harness and model of a run that has not started yet (the router decides after the
 * run row exists). Compare-and-set on `queued`: null when the run is running or over.
 */
function setRunHarnessImpl(
  db: Db,
  id: string,
  pick: { harness: string; model?: string | null },
): Promise<Run | null> {
  const model = pick.model !== undefined ? sql`, model = ${pick.model}` : sql``;
  return updateOne(
    db,
    sql`UPDATE runs SET harness = ${pick.harness}${model}, updated_at = ${now(db.kind)}
    WHERE id = ${id} AND status = 'queued'
    RETURNING *`,
  );
}

/**
 * Records the harness process of an active run: the process group leader's pid and the binary
 * it was started as. Recovery signals that group after a crash, and only while it still runs
 * that binary. Null when the run is no longer active.
 */
function setRunProcessImpl(
  db: Db,
  id: string,
  proc: { pid: number; command: string | null },
): Promise<Run | null> {
  return updateOne(
    db,
    sql`UPDATE runs SET pid = ${proc.pid}, harness_command = ${proc.command},
      updated_at = ${now(db.kind)}
    WHERE id = ${id} AND ${IS_ACTIVE}
    RETURNING *`,
  );
}

/**
 * Usage checkpoint (at least every 5 s while active). Absolute values, not deltas. Only an
 * active run is changed: a late checkpoint cannot rewrite a finished run's totals.
 */
async function checkpointRunUsageImpl(
  db: Db,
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
  const set: Sql[] = [];
  if (u.turns !== undefined) set.push(sql`turns = ${u.turns}`);
  if (u.costMicrousd !== undefined) set.push(sql`cost_microusd = ${Math.round(u.costMicrousd)}`);
  if (u.costEstimated !== undefined)
    set.push(sql`cost_estimated = ${bool.enc(u.costEstimated, db.kind)}`);
  if (u.apiEquivMicrousd !== undefined)
    set.push(sql`api_equiv_microusd = ${Math.max(0, Math.round(u.apiEquivMicrousd))}`);
  if (u.inputTokens !== undefined) set.push(sql`input_tokens = ${u.inputTokens}`);
  if (u.outputTokens !== undefined) set.push(sql`output_tokens = ${u.outputTokens}`);
  set.push(sql`updated_at = ${now(db.kind)}`);
  await db.run(sql`UPDATE runs SET ${sql.join(set)} WHERE id = ${id} AND ${IS_ACTIVE}`);
}

/** Adds an app tool's cost to the run. */
async function addRunToolCostImpl(db: Db, id: string, microusd: number): Promise<void> {
  await db.run(sql`
    UPDATE runs SET tool_cost_microusd = tool_cost_microusd + ${Math.round(microusd)},
      updated_at = ${now(db.kind)}
    WHERE id = ${id}`);
}

/**
 * DEL-5: adds a child's cost increment to `delegated_cost_microusd` of every ancestor of
 * `runId` (not the run itself), in one statement. Returns the ancestors updated.
 */
async function addDelegatedCostImpl(db: Db, runId: string, microusd: number): Promise<number> {
  const res = await db.run(sql`
    WITH RECURSIVE anc(id) AS (
      SELECT parent_run_id FROM runs WHERE id = ${runId} AND parent_run_id IS NOT NULL
      UNION ALL
      SELECT r.parent_run_id FROM runs r JOIN anc ON r.id = anc.id WHERE r.parent_run_id IS NOT NULL
    )
    UPDATE runs SET delegated_cost_microusd = delegated_cost_microusd + ${Math.round(microusd)},
      updated_at = ${now(db.kind)}
    WHERE id IN (SELECT id FROM anc)`);
  return res.changes;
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

/** Rows per INSERT: 5 parameters each, well under both backends' parameter limits. */
const EVENT_BATCH = 500;

/**
 * Stores a batch of one run's events and advances `runs.last_seq`. A seq already stored is
 * skipped (a retried flush is idempotent). `last_seq` only moves forward, so the statements
 * may be retried in any state.
 */
async function appendRunEventsImpl(
  db: Db,
  runId: string,
  events: readonly RunEventInsert[],
): Promise<void> {
  if (events.length === 0) return;
  const at = now(db.kind);
  for (let i = 0; i < events.length; i += EVENT_BATCH) {
    const values = events
      .slice(i, i + EVENT_BATCH)
      .map((e) => sql`(${runId}, ${e.seq}, ${e.type}, ${js.enc(e.data, db.kind)}, ${at})`);
    await db.run(sql`
      INSERT INTO run_events (run_id, seq, type, data, created_at) VALUES ${sql.join(values)}
      ON CONFLICT (run_id, seq) DO NOTHING`);
  }
  const top = events.reduce((m, e) => Math.max(m, e.seq), 0);
  await db.run(sql`
    UPDATE runs SET last_seq = CASE WHEN last_seq < ${top} THEN ${top} ELSE last_seq END,
      updated_at = ${at}
    WHERE id = ${runId}`);
}

/** Events with `seq > afterSeq`, in order. */
async function listRunEventsImpl(
  db: Db,
  runId: string,
  opts: { afterSeq?: number; limit?: number } = {},
): Promise<RunEventRow[]> {
  const limit = opts.limit ? sql` LIMIT ${opts.limit}` : sql``;
  const rows = await db.all(sql`
    SELECT * FROM run_events WHERE run_id = ${runId} AND seq > ${opts.afterSeq ?? 0}
    ORDER BY seq${limit}`);
  return rows.map((r) => runEventRow(r, db.kind));
}

/** Runs of one agent created since `since` (budget and history views). */
async function listAgentRunsSinceImpl(db: Db, agentId: string, since: Date): Promise<Run[]> {
  return decodeAll(
    db,
    await db.all(sql`
      SELECT * FROM runs WHERE agent_id = ${agentId} AND created_at >= ${ts.enc(since, db.kind)}
      ORDER BY created_at`),
  );
}

export { TERMINAL_STATES };

/**
 * How many tokens the session's conversation held at its last report (the newest `usage` event
 * with `contextTokens`). Null when the harness never said.
 */
async function lastContextTokensImpl(db: Db, sessionId: string): Promise<number | null> {
  // JSON access differs: `->>` / `->` on Postgres jsonb, `json_extract` / `json_type` on SQLite.
  const [tokens, has] =
    db.kind === "pg"
      ? [sql`e.data->>'contextTokens'`, sql`e.data->'contextTokens' IS NOT NULL`]
      : [
          sql`json_extract(e.data, '$.contextTokens')`,
          sql`json_type(e.data, '$.contextTokens') IS NOT NULL`,
        ];
  const row = await db.one<{ tokens: unknown }>(sql`
    SELECT ${tokens} AS tokens
    FROM run_events e JOIN runs r ON r.id = e.run_id
    WHERE r.session_id = ${sessionId} AND e.type = 'usage' AND ${has}
    ORDER BY r.created_at DESC, e.seq DESC
    LIMIT 1`);
  const n = row?.tokens == null ? NaN : Number(row.tokens);
  return Number.isFinite(n) ? n : null;
}

/** Throws unless the row exists; for callers that already know it does. */
async function requireRunImpl(db: Db, id: string): Promise<Run> {
  return runRow(one(await db.all(sql`SELECT * FROM runs WHERE id = ${id}`), `run ${id}`), db.kind);
}

export const createRun = spaceFn(createRunImpl);
export const getRun = spaceFn(getRunImpl);
export const getRunByIdempotencyKey = spaceFn(getRunByIdempotencyKeyImpl);
export const getActiveRun = spaceFn(getActiveRunImpl);
export const listSessionRuns = spaceFn(listSessionRunsImpl);
export const listActiveRuns = spaceFn(listActiveRunsImpl);
export const listChildRuns = spaceFn(listChildRunsImpl);
export const markRunRunning = spaceFn(markRunRunningImpl);
export const finishRun = spaceFn(finishRunImpl);
export const setRunHarness = spaceFn(setRunHarnessImpl);
export const setRunProcess = spaceFn(setRunProcessImpl);
export const checkpointRunUsage = spaceFn(checkpointRunUsageImpl);
export const addRunToolCost = spaceFn(addRunToolCostImpl);
export const addDelegatedCost = spaceFn(addDelegatedCostImpl);
export const appendRunEvents = spaceFn(appendRunEventsImpl);
export const listRunEvents = spaceFn(listRunEventsImpl);
export const listAgentRunsSince = spaceFn(listAgentRunsSinceImpl);
export const lastContextTokens = spaceFn(lastContextTokensImpl);
export const requireRun = spaceFn(requireRunImpl);
