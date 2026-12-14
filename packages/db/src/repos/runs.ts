import { randomUUID } from "node:crypto";

import { bool, json, ts } from "../codec.js";
import type { Db } from "../db.js";
import { ACTIVE_RUN_STATES } from "../types.js";
import type { EndReason, OriginKind } from "../types.js";
import { sql } from "../sql.js";
import type { Sql } from "../sql.js";
import { nextSeq, runEventRow, runRow } from "./conversation-rows.js";
import { stamp } from "./rows.js";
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
export async function createRun(db: Db, input: RunCreate): Promise<RunCreateResult> {
  const id = randomUUID();
  const at = stamp(db.kind);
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
    const dup = await getRunByIdempotencyKey(db, input.idempotencyKey);
    if (dup) return { ok: false, reason: "duplicate", run: dup };
  }
  const active = await getActiveRun(db, input.sessionId);
  if (active) return { ok: false, reason: "busy", activeRun: active };
  throw new Error("insert runs conflicted but no duplicate or active run was found");
}

export async function getRun(db: Db, id: string): Promise<Run | null> {
  const row = await db.one(sql`SELECT * FROM runs WHERE id = ${id}`);
  return row ? runRow(row, db.kind) : null;
}

export interface RunListOptions {
  agentId?: string | undefined;
  threadId?: string | undefined;
  sessionId?: string | undefined;
  origin?: OriginKind | undefined;
  status?: string[] | undefined;
  endReason?: string | undefined;
  since?: Date | undefined;
  cursor?: { at: Date; id: string } | undefined;
  limit?: number;
}

export async function listRuns(db: Db, opts: RunListOptions = {}): Promise<Run[]> {
  const where: Sql[] = [];
  if (opts.agentId) where.push(sql`agent_id = ${opts.agentId}`);
  if (opts.threadId) where.push(sql`thread_id = ${opts.threadId}`);
  if (opts.sessionId) where.push(sql`session_id = ${opts.sessionId}`);
  if (opts.origin) where.push(sql`origin = ${opts.origin}`);
  if (opts.status?.length) where.push(sql`status IN ${sql.in(opts.status)}`);
  if (opts.endReason) where.push(sql`end_reason = ${opts.endReason}`);
  if (opts.since) where.push(sql`created_at >= ${ts.enc(opts.since, db.kind)}`);
  if (opts.cursor) {
    const at = ts.enc(opts.cursor.at, db.kind);
    where.push(sql`(created_at < ${at} OR (created_at = ${at} AND id < ${opts.cursor.id}))`);
  }
  const condition = where.length ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``;
  return decodeAll(db, await db.all(sql`
    SELECT * FROM runs ${condition} ORDER BY created_at DESC, id DESC LIMIT ${opts.limit ?? 20}`));
}

/** A sentinel row beyond 100 lets the scorecard leave a capped run-time sample unknown. */
export async function listScorecardRunIntervals(
  db: Db,
  q: { agentId: string; sessionIds: readonly string[]; from: Date; to: Date },
): Promise<Pick<Run, "id" | "startedAt" | "finishedAt">[]> {
  if (!q.sessionIds.length) return [];
  const from = ts.enc(q.from, db.kind);
  const to = ts.enc(q.to, db.kind);
  const rows = await db.all(sql`
    SELECT id, started_at, finished_at FROM runs
    WHERE agent_id = ${q.agentId} AND session_id IN ${sql.in(q.sessionIds)}
      AND created_at < ${to}
      AND (finished_at >= ${from} OR finished_at IS NULL)
      AND (started_at < ${to} OR started_at IS NULL)
    ORDER BY created_at, id LIMIT 101`);
  return rows.map((row) => ({
    id: row.id as string,
    startedAt: row.started_at == null ? null : ts.dec(row.started_at, db.kind),
    finishedAt: row.finished_at == null ? null : ts.dec(row.finished_at, db.kind),
  }));
}

/** Space totals count each run's own model and tool spend once. */
export async function diagnosticUsageTotals(db: Db, since?: Date) {
  const filter = since ? sql`WHERE created_at >= ${ts.enc(since, db.kind)}` : sql``;
  const row = await db.one(sql`
    SELECT COUNT(*) AS runs, SUM(input_tokens) AS "inputTokens", SUM(output_tokens) AS "outputTokens",
      SUM(cost_microusd) AS "costMicrousd", SUM(tool_cost_microusd) AS "toolCostMicrousd",
      SUM(api_equiv_microusd) AS "apiEquivMicrousd"
    FROM runs ${filter}`);
  return {
    runs: Number(row?.runs ?? 0),
    inputTokens: Number(row?.inputTokens ?? 0),
    outputTokens: Number(row?.outputTokens ?? 0),
    costMicrousd: Number(row?.costMicrousd ?? 0),
    toolCostMicrousd: Number(row?.toolCostMicrousd ?? 0),
    apiEquivMicrousd: row?.apiEquivMicrousd == null ? null : Number(row.apiEquivMicrousd),
  };
}

export async function getRunByIdempotencyKey(db: Db, key: string): Promise<Run | null> {
  const row = await db.one(sql`SELECT * FROM runs WHERE idempotency_key = ${key}`);
  return row ? runRow(row, db.kind) : null;
}

/** The session's queued or running run (at most one, by index). */
export async function getActiveRun(db: Db, sessionId: string): Promise<Run | null> {
  const row = await db.one(
    sql`SELECT * FROM runs WHERE session_id = ${sessionId} AND ${IS_ACTIVE}`,
  );
  return row ? runRow(row, db.kind) : null;
}

export async function listSessionRuns(db: Db, sessionId: string): Promise<Run[]> {
  return decodeAll(
    db,
    await db.all(sql`SELECT * FROM runs WHERE session_id = ${sessionId} ORDER BY seq`),
  );
}

/** Recovery (section 5.5): every queued or running run, oldest first. */
export async function listActiveRuns(db: Db): Promise<Run[]> {
  return decodeAll(
    db,
    await db.all(sql`SELECT * FROM runs WHERE ${IS_ACTIVE} ORDER BY created_at, id`),
  );
}

export async function listChildRuns(db: Db, parentRunId: string): Promise<Run[]> {
  return decodeAll(
    db,
    await db.all(sql`SELECT * FROM runs WHERE parent_run_id = ${parentRunId} ORDER BY created_at`),
  );
}

/** queued → running. Sets the first start time and fingerprint. Null for a terminal run. */
export function markRunRunning(
  db: Db,
  id: string,
  opts: { pid?: number | null; agentVersionHash?: string } = {},
): Promise<Run | null> {
  const at = stamp(db.kind);
  const pid = opts.pid !== undefined ? sql`, pid = ${opts.pid}` : sql``;
  const version = opts.agentVersionHash === undefined
    ? sql``
    : sql`, agent_version_hash = coalesce(agent_version_hash, ${opts.agentVersionHash})`;
  return updateOne(
    db,
    sql`UPDATE runs SET status = 'running', started_at = coalesce(started_at, ${at})${pid}${version},
      updated_at = ${at}
    WHERE id = ${id} AND ${IS_ACTIVE}
    RETURNING *`,
  );
}

/**
 * Ends a run. Compare-and-set on an active state: a run already terminal is left alone and
 * null comes back. Clears `pid`.
 */
export function finishRun(
  db: Db,
  id: string,
  end: {
    status: (typeof TERMINAL_STATES)[number];
    endReason?: EndReason | null;
    errorMessage?: string | null;
    report?: unknown;
  },
): Promise<Run | null> {
  const at = stamp(db.kind);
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
 * Records the memory commit made after a run (agent memory design, phase 2): its sha, the agent
 * folder it changed (relative to the memory root) and how many files of it. Written once, while
 * nothing is recorded: null when the run has a memory commit already.
 */
export function setRunMemory(
  db: Db,
  id: string,
  m: { sha: string; dir: string; files: number },
): Promise<Run | null> {
  return updateOne(
    db,
    sql`UPDATE runs SET memory_sha = ${m.sha}, memory_dir = ${m.dir}, memory_files = ${m.files},
      updated_at = ${stamp(db.kind)}
    WHERE id = ${id} AND memory_sha IS NULL
    RETURNING *`,
  );
}

/**
 * Records the commit that undid a run's memory change. Compare-and-set: null when the run has no
 * memory change or it was undone already.
 */
export function setRunMemoryUndo(db: Db, id: string, undoSha: string): Promise<Run | null> {
  return updateOne(
    db,
    sql`UPDATE runs SET memory_undo_sha = ${undoSha}, updated_at = ${stamp(db.kind)}
    WHERE id = ${id} AND memory_sha IS NOT NULL AND memory_undo_sha IS NULL
    RETURNING *`,
  );
}

/**
 * Sets the harness and model of a run that has not started yet (the router decides after the
 * run row exists). Compare-and-set on `queued`: null when the run is running or over.
 */
export function setRunHarness(
  db: Db,
  id: string,
  pick: { harness: string; model?: string | null },
): Promise<Run | null> {
  const model = pick.model !== undefined ? sql`, model = ${pick.model}` : sql``;
  return updateOne(
    db,
    sql`UPDATE runs SET harness = ${pick.harness}${model}, updated_at = ${stamp(db.kind)}
    WHERE id = ${id} AND status = 'queued'
    RETURNING *`,
  );
}

/**
 * Records the harness process of an active run: the process group leader's pid and the binary
 * it was started as. Recovery signals that group after a crash, and only while it still runs
 * that binary. Null when the run is no longer active.
 */
export function setRunProcess(
  db: Db,
  id: string,
  proc: { pid: number; command: string | null },
): Promise<Run | null> {
  return updateOne(
    db,
    sql`UPDATE runs SET pid = ${proc.pid}, harness_command = ${proc.command},
      updated_at = ${stamp(db.kind)}
    WHERE id = ${id} AND ${IS_ACTIVE}
    RETURNING *`,
  );
}

/**
 * Usage checkpoint (at least every 5 s while active). Absolute values, not deltas. Only an
 * active run is changed: a late checkpoint cannot rewrite a finished run's totals.
 */
export async function checkpointRunUsage(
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
  set.push(sql`updated_at = ${stamp(db.kind)}`);
  await db.run(sql`UPDATE runs SET ${sql.join(set)} WHERE id = ${id} AND ${IS_ACTIVE}`);
}

/** Adds an app tool's cost to the run. */
export async function addRunToolCost(db: Db, id: string, microusd: number): Promise<void> {
  await db.run(sql`
    UPDATE runs SET tool_cost_microusd = tool_cost_microusd + ${Math.round(microusd)},
      updated_at = ${stamp(db.kind)}
    WHERE id = ${id}`);
}

/**
 * DEL-5: adds a child's cost increment to `delegated_cost_microusd` of every ancestor of
 * `runId` (not the run itself), in one statement. Returns the ancestors updated.
 *
 * The increment is signed: a better cost source can lower a child's cost (#346). The sum stops at
 * 0, as the in-memory meter does, so an ancestor the engine no longer holds (after a restart) never
 * falls below it (#366).
 */
export async function addDelegatedCost(db: Db, runId: string, microusd: number): Promise<number> {
  // Postgres has greatest(), SQLite the multi-argument max().
  const greatest = db.kind === "pg" ? sql`GREATEST` : sql`MAX`;
  const res = await db.run(sql`
    WITH RECURSIVE anc(id) AS (
      SELECT parent_run_id FROM runs WHERE id = ${runId} AND parent_run_id IS NOT NULL
      UNION ALL
      SELECT r.parent_run_id FROM runs r JOIN anc ON r.id = anc.id WHERE r.parent_run_id IS NOT NULL
    )
    UPDATE runs
    SET delegated_cost_microusd = ${greatest}(0, delegated_cost_microusd + ${Math.round(microusd)}),
      updated_at = ${stamp(db.kind)}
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
export async function appendRunEvents(
  db: Db,
  runId: string,
  events: readonly RunEventInsert[],
): Promise<void> {
  if (events.length === 0) return;
  const at = stamp(db.kind);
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
export async function listRunEvents(
  db: Db,
  runId: string,
  opts: { afterSeq?: number; limit?: number; types?: string[]; noticeCode?: string } = {},
): Promise<RunEventRow[]> {
  const limit = opts.limit ? sql` LIMIT ${opts.limit}` : sql``;
  const code = db.kind === "pg" ? sql`data ->> 'code'` : sql`json_extract(data, '$.code')`;
  const notice = opts.noticeCode ? sql`AND type = 'notice' AND ${code} = ${opts.noticeCode}` : sql``;
  const rows = await db.all(sql`
    SELECT * FROM run_events WHERE run_id = ${runId} AND seq > ${opts.afterSeq ?? 0}
    ${opts.types?.length ? sql`AND type IN ${sql.in(opts.types)}` : sql``}
    ${notice} ORDER BY seq${limit}`);
  return rows.map((r) => runEventRow(r, db.kind));
}

/** Runs of one agent created since `since` (budget and history views). */
export async function listAgentRunsSince(db: Db, agentId: string, since: Date): Promise<Run[]> {
  return decodeAll(
    db,
    await db.all(sql`
      SELECT * FROM runs WHERE agent_id = ${agentId} AND created_at >= ${ts.enc(since, db.kind)}
      ORDER BY created_at`),
  );
}

export { TERMINAL_STATES };

/** The JSON access differs: `->>` / `->` on Postgres jsonb, `json_extract` / `json_type` on SQLite. */
function contextTokensSql(db: Db): { tokens: Sql; has: Sql } {
  return db.kind === "pg"
    ? { tokens: sql`e.data->>'contextTokens'`, has: sql`e.data->'contextTokens' IS NOT NULL` }
    : {
        tokens: sql`json_extract(e.data, '$.contextTokens')`,
        has: sql`json_type(e.data, '$.contextTokens') IS NOT NULL`,
      };
}

function tokensOf(row: { tokens: unknown } | undefined): number | null {
  const n = row?.tokens == null ? NaN : Number(row.tokens);
  return Number.isFinite(n) ? n : null;
}

/**
 * How many tokens the session's conversation held at its last report (the newest `usage` event
 * with `contextTokens`). Null when the harness never said.
 */
export async function lastContextTokens(db: Db, sessionId: string): Promise<number | null> {
  const { tokens, has } = contextTokensSql(db);
  return tokensOf(
    await db.one<{ tokens: unknown }>(sql`
      SELECT ${tokens} AS tokens
      FROM run_events e JOIN runs r ON r.id = e.run_id
      WHERE r.session_id = ${sessionId} AND e.type = 'usage' AND ${has}
      ORDER BY r.created_at DESC, e.seq DESC
      LIMIT 1`),
  );
}

/**
 * The context window the session's harness last reported with a size (the newest `usage` event
 * with `contextLimitTokens`), for when the model list does not say. Null when it never did.
 */
export async function lastContextLimitTokens(db: Db, sessionId: string): Promise<number | null> {
  const [tokens, has] =
    db.kind === "pg"
      ? [sql`e.data->>'contextLimitTokens'`, sql`e.data->'contextLimitTokens' IS NOT NULL`]
      : [
          sql`json_extract(e.data, '$.contextLimitTokens')`,
          sql`json_type(e.data, '$.contextLimitTokens') IS NOT NULL`,
        ];
  return tokensOf(
    await db.one<{ tokens: unknown }>(sql`
      SELECT ${tokens} AS tokens
      FROM run_events e JOIN runs r ON r.id = e.run_id
      WHERE r.session_id = ${sessionId} AND e.type = 'usage' AND ${has}
      ORDER BY r.created_at DESC, e.seq DESC
      LIMIT 1`),
  );
}

/**
 * What the conversation held at its FIRST report (the oldest `usage` event with
 * `contextTokens`): after a compaction into a new segment, the size the summary came to.
 * Null when the harness never said.
 */
export async function firstContextTokens(db: Db, sessionId: string): Promise<number | null> {
  const { tokens, has } = contextTokensSql(db);
  return tokensOf(
    await db.one<{ tokens: unknown }>(sql`
      SELECT ${tokens} AS tokens
      FROM run_events e JOIN runs r ON r.id = e.run_id
      WHERE r.session_id = ${sessionId} AND e.type = 'usage' AND ${has}
      ORDER BY r.created_at ASC, e.seq ASC
      LIMIT 1`),
  );
}

/**
 * The first `contextTokens` report of a run of the session that came after `afterSeq` (a
 * transcript seq, shared by messages and runs): what a compaction in place left, read from the
 * next turn when the harness did not say.
 */
export async function firstContextTokensAfter(
  db: Db,
  sessionId: string,
  afterSeq: number,
): Promise<number | null> {
  const { tokens, has } = contextTokensSql(db);
  return tokensOf(
    await db.one<{ tokens: unknown }>(sql`
      SELECT ${tokens} AS tokens
      FROM run_events e JOIN runs r ON r.id = e.run_id
      WHERE r.session_id = ${sessionId} AND r.seq > ${afterSeq}
        AND e.type = 'usage' AND ${has}
      ORDER BY r.seq ASC, e.seq ASC
      LIMIT 1`),
  );
}

/**
 * Whether the conversation was compacted since the session's newest run other than
 * `exceptRunId`: that run recorded `context.compacted` (its harness compacted by itself), or a
 * compaction card (a native manual `/compact`) sits after it and before `exceptRunId`. What the
 * segment's first message carried may be summarised away, so it must be loaded again. Runs are
 * ordered as `lastContextTokens` orders them.
 */
export async function lastRunCompacted(
  db: Db,
  sessionId: string,
  exceptRunId: string,
): Promise<boolean> {
  const row = await db.one(sql`
    SELECT 1 AS hit FROM run_events e
    WHERE e.type = 'context.compacted' AND e.run_id = (
      SELECT r.id FROM runs r WHERE r.session_id = ${sessionId} AND r.id <> ${exceptRunId}
      ORDER BY r.created_at DESC, r.seq DESC
      LIMIT 1)
    LIMIT 1`);
  if (row != null) return true;
  const kind = db.kind === "pg" ? sql`m.card->>'kind'` : sql`json_extract(m.card, '$.kind')`;
  const card = await db.one(sql`
    SELECT 1 AS hit FROM messages m
    WHERE m.session_id = ${sessionId} AND m.author_kind = 'system' AND ${kind} = 'compaction'
      AND m.seq > COALESCE((
        SELECT r.seq FROM runs r WHERE r.session_id = ${sessionId} AND r.id <> ${exceptRunId}
        ORDER BY r.created_at DESC, r.seq DESC LIMIT 1), 0)
      AND m.seq < COALESCE((SELECT r.seq FROM runs r WHERE r.id = ${exceptRunId}), 9223372036854775807)
    LIMIT 1`);
  return card != null;
}

/** Throws unless the row exists; for callers that already know it does. */
export async function requireRun(db: Db, id: string): Promise<Run> {
  return runRow(one(await db.all(sql`SELECT * FROM runs WHERE id = ${id}`), `run ${id}`), db.kind);
}
