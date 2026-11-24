import { json, ts } from "../codec.js";
import type { Db } from "../db.js";
import type { ApprovalOrigin, ApprovalStatus, DecidedVia, OriginKind } from "../schema/tenant.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import type { Dialect, Sql } from "../sql.js";
import { at, atN, insertValues, newId, parsed, strN } from "./sql-write.js";
import type { Raw } from "./sql-write.js";
import { one } from "./util.js";

/**
 * Approvals bound to the exact action (architecture 7.2 step 5, 7.3). The row is the truth;
 * an in-memory waiter is only a wake-up. Every state change is a compare-and-set:
 *
 * - decide: `pending` and not expired → `approved` / `denied`. First decision wins; a late
 *   one gets the earlier result back with `changed: false`.
 * - consume: `approved` and not yet consumed, for this tool and origin → `consumed_at` set.
 *   An approval authorises one execution.
 * - expire / cancel: `pending` → `expired` / `cancelled`.
 */

export interface ApprovalRow {
  id: string;
  originKind: string;
  runId: string | null;
  toolCallId: string | null;
  automationRunId: string | null;
  nodeId: string | null;
  sessionId: string | null;
  agentId: string | null;
  tool: string | null;
  action: string;
  summary: string;
  details: unknown;
  binding: unknown;
  status: string;
  decidedBy: string | null;
  decidedVia: string | null;
  decidedAt: Date | null;
  consumedAt: Date | null;
  expiresAt: Date;
  origin: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ApprovalCreate {
  originKind: ApprovalOrigin;
  runId?: string | null;
  toolCallId?: string | null;
  automationRunId?: string | null;
  nodeId?: string | null;
  sessionId?: string | null;
  agentId?: string | null;
  tool?: string | null;
  action: string;
  summary: string;
  details?: { label: string; value: string }[];
  /** What will be done, exactly. The executor acts on this, never on fresh input. */
  binding: unknown;
  expiresInMs: number;
  /** Where what asked came from: the run's origin kind, `owner` for a session action. */
  origin?: OriginKind | null;
}

const toApproval = (r: Raw, d: Dialect): ApprovalRow => ({
  id: r.id as string,
  originKind: r.origin_kind as string,
  runId: strN(r.run_id),
  toolCallId: strN(r.tool_call_id),
  automationRunId: strN(r.automation_run_id),
  nodeId: strN(r.node_id),
  sessionId: strN(r.session_id),
  agentId: strN(r.agent_id),
  tool: strN(r.tool),
  action: r.action as string,
  summary: r.summary as string,
  details: parsed(r.details, d),
  binding: parsed(r.binding, d),
  status: r.status as string,
  decidedBy: strN(r.decided_by),
  decidedVia: strN(r.decided_via),
  decidedAt: atN(r.decided_at),
  consumedAt: atN(r.consumed_at),
  expiresAt: at(r.expires_at),
  origin: strN(r.origin),
  createdAt: at(r.created_at),
  updatedAt: at(r.updated_at),
});

async function createApprovalImpl(db: Db, input: ApprovalCreate): Promise<ApprovalRow> {
  const now = new Date();
  const t = ts.enc(now, db.kind);
  const expiresAt = new Date(now.getTime() + Math.max(0, Math.round(input.expiresInMs)));
  const values = insertValues({
    id: newId(),
    origin_kind: input.originKind,
    run_id: input.runId,
    tool_call_id: input.toolCallId,
    automation_run_id: input.automationRunId,
    node_id: input.nodeId,
    session_id: input.sessionId,
    agent_id: input.agentId,
    tool: input.tool,
    action: input.action,
    summary: input.summary,
    details: json().enc(input.details ?? [], db.kind),
    binding: json().enc(input.binding ?? null, db.kind),
    origin: input.origin ?? null,
    expires_at: ts.enc(expiresAt, db.kind),
    created_at: t,
    updated_at: t,
  });
  return toApproval(
    one(await db.all(sql`INSERT INTO approvals ${values} RETURNING *`), "insert approvals"),
    db.kind,
  );
}

async function getApprovalImpl(db: Db, id: string): Promise<ApprovalRow | null> {
  const row = await db.one(sql`SELECT * FROM approvals WHERE id = ${id}`);
  return row ? toApproval(row, db.kind) : null;
}

async function listApprovalsImpl(
  db: Db,
  opts: {
    status?: ApprovalStatus;
    runId?: string;
    automationRunId?: string;
    sessionId?: string;
    limit?: number;
  } = {},
): Promise<ApprovalRow[]> {
  const where: Sql[] = [sql`TRUE`];
  if (opts.status) where.push(sql`status = ${opts.status}`);
  if (opts.runId) where.push(sql`run_id = ${opts.runId}`);
  if (opts.automationRunId) where.push(sql`automation_run_id = ${opts.automationRunId}`);
  if (opts.sessionId) where.push(sql`session_id = ${opts.sessionId}`);
  const order = opts.status === "pending" ? sql`created_at ASC` : sql`created_at DESC`;
  const rows = await db.all(
    sql`SELECT * FROM approvals WHERE ${sql.join(where, sql` AND `)}
        ORDER BY ${order} LIMIT ${opts.limit ?? 200}`,
  );
  return rows.map((r) => toApproval(r, db.kind));
}

/**
 * The owner's decision. Compare-and-set on `pending` and `expires_at > now`. When it did not
 * apply, a pending-but-expired row is expired first, and the current row comes back with
 * `changed: false`. `expiredNow` is true exactly when THIS call found the row past its time and
 * expired it (so the caller announces the expiry once); a row expired earlier, by the sweeper or
 * another call, comes back with `expiredNow: false` and `status: 'expired'`. Null when the
 * approval does not exist.
 */
async function decideApprovalImpl(
  db: Db,
  id: string,
  decision: "approve" | "deny",
  by: { userId: string; via: DecidedVia },
): Promise<{ approval: ApprovalRow; changed: boolean; expiredNow: boolean } | null> {
  const now = ts.enc(new Date(), db.kind);
  const row = await db.one(
    sql`UPDATE approvals SET status = ${decision === "approve" ? "approved" : "denied"},
          decided_by = ${by.userId}, decided_via = ${by.via}, decided_at = ${now}, updated_at = ${now}
        WHERE id = ${id} AND status = 'pending' AND expires_at > ${now} RETURNING *`,
  );
  if (row) return { approval: toApproval(row, db.kind), changed: true, expiredNow: false };
  const expired = await db.one(
    sql`UPDATE approvals SET status = 'expired', decided_at = ${now}, updated_at = ${now}
        WHERE id = ${id} AND status = 'pending' AND expires_at <= ${now} RETURNING *`,
  );
  if (expired) return { approval: toApproval(expired, db.kind), changed: false, expiredNow: true };
  const current = await getApprovalImpl(db, id);
  return current ? { approval: current, changed: false, expiredNow: false } : null;
}

/**
 * Marks an approved approval as used, in the same statement that checks it (7.2 step 5).
 * Every field given in `match` must equal the row's. Null when it is not approved, already
 * consumed, or does not match: the caller refuses the call.
 */
async function consumeApprovalImpl(
  db: Db,
  id: string,
  match: {
    tool?: string;
    runId?: string;
    automationRunId?: string;
    nodeId?: string;
    sessionId?: string;
  } = {},
): Promise<ApprovalRow | null> {
  const where: Sql[] = [sql`id = ${id}`, sql`status = 'approved'`, sql`consumed_at IS NULL`];
  if (match.tool !== undefined) where.push(sql`tool = ${match.tool}`);
  if (match.runId !== undefined) where.push(sql`run_id = ${match.runId}`);
  if (match.automationRunId !== undefined)
    where.push(sql`automation_run_id = ${match.automationRunId}`);
  if (match.nodeId !== undefined) where.push(sql`node_id = ${match.nodeId}`);
  if (match.sessionId !== undefined) where.push(sql`session_id = ${match.sessionId}`);
  const now = ts.enc(new Date(), db.kind);
  const row = await db.one(
    sql`UPDATE approvals SET consumed_at = ${now}, updated_at = ${now}
        WHERE ${sql.join(where, sql` AND `)} RETURNING *`,
  );
  return row ? toApproval(row, db.kind) : null;
}

/** The sweeper (every 30 s): pending approvals past `expires_at` become `expired`. */
async function expireDueApprovalsImpl(db: Db): Promise<ApprovalRow[]> {
  const now = ts.enc(new Date(), db.kind);
  const rows = await db.all(
    sql`UPDATE approvals SET status = 'expired', decided_at = ${now}, updated_at = ${now}
        WHERE status = 'pending' AND expires_at <= ${now} RETURNING *`,
  );
  return rows.map((r) => toApproval(r, db.kind));
}

/** Pending → cancelled for the given approvals, runs or automation run. Returns those changed. */
async function cancelApprovalsImpl(
  db: Db,
  target: { ids: string[] } | { runIds: string[] } | { automationRunId: string },
): Promise<ApprovalRow[]> {
  let where: Sql;
  if ("ids" in target) {
    if (target.ids.length === 0) return [];
    where = sql`id IN ${sql.in(target.ids)}`;
  } else if ("runIds" in target) {
    if (target.runIds.length === 0) return [];
    where = sql`run_id IN ${sql.in(target.runIds)}`;
  } else {
    where = sql`automation_run_id = ${target.automationRunId}`;
  }
  const now = ts.enc(new Date(), db.kind);
  const rows = await db.all(
    sql`UPDATE approvals SET status = 'cancelled', decided_at = ${now}, updated_at = ${now}
        WHERE ${where} AND status = 'pending' RETURNING *`,
  );
  return rows.map((r) => toApproval(r, db.kind));
}

export const createApproval = spaceFn(createApprovalImpl);
export const getApproval = spaceFn(getApprovalImpl);
export const listApprovals = spaceFn(listApprovalsImpl);
export const decideApproval = spaceFn(decideApprovalImpl);
export const consumeApproval = spaceFn(consumeApprovalImpl);
export const expireDueApprovals = spaceFn(expireDueApprovalsImpl);
export const cancelApprovals = spaceFn(cancelApprovalsImpl);
