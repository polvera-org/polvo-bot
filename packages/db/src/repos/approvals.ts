import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { approvals } from "../schema/tenant.js";
import type { ApprovalOrigin, ApprovalStatus, DecidedVia, OriginKind } from "../schema/tenant.js";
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

export type ApprovalRow = typeof approvals.$inferSelect;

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

export async function createApproval(db: TenantDb, input: ApprovalCreate): Promise<ApprovalRow> {
  const { expiresInMs, ...rest } = input;
  return one(
    await db
      .insert(approvals)
      .values({
        ...rest,
        details: rest.details ?? [],
        binding: rest.binding ?? null,
        origin: rest.origin ?? null,
        expiresAt: sql`now() + ${Math.max(0, Math.round(expiresInMs))} * interval '1 millisecond'`,
      })
      .returning(),
    "insert approvals",
  );
}

export async function getApproval(db: TenantDb, id: string): Promise<ApprovalRow | null> {
  const [row] = await db.select().from(approvals).where(eq(approvals.id, id));
  return row ?? null;
}

export function listApprovals(
  db: TenantDb,
  opts: {
    status?: ApprovalStatus;
    runId?: string;
    automationRunId?: string;
    sessionId?: string;
    limit?: number;
  } = {},
): Promise<ApprovalRow[]> {
  return db
    .select()
    .from(approvals)
    .where(
      and(
        opts.status ? eq(approvals.status, opts.status) : undefined,
        opts.runId ? eq(approvals.runId, opts.runId) : undefined,
        opts.automationRunId ? eq(approvals.automationRunId, opts.automationRunId) : undefined,
        opts.sessionId ? eq(approvals.sessionId, opts.sessionId) : undefined,
      ),
    )
    .orderBy(opts.status === "pending" ? asc(approvals.createdAt) : desc(approvals.createdAt))
    .limit(opts.limit ?? 200);
}

/**
 * The owner's decision. Compare-and-set on `pending` and `expires_at > now()`. When it did not
 * apply, a pending-but-expired row is expired first, and the current row comes back with
 * `changed: false`. `expiredNow` is true exactly when THIS call found the row past its time and
 * expired it (so the caller announces the expiry once); a row expired earlier, by the sweeper or
 * another call, comes back with `expiredNow: false` and `status: 'expired'`. Null when the
 * approval does not exist.
 */
export async function decideApproval(
  db: TenantDb,
  id: string,
  decision: "approve" | "deny",
  by: { userId: string; via: DecidedVia },
): Promise<{ approval: ApprovalRow; changed: boolean; expiredNow: boolean } | null> {
  const [row] = await db
    .update(approvals)
    .set({
      status: decision === "approve" ? "approved" : "denied",
      decidedBy: by.userId,
      decidedVia: by.via,
      decidedAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(approvals.id, id),
        eq(approvals.status, "pending"),
        sql`${approvals.expiresAt} > now()`,
      ),
    )
    .returning();
  if (row) return { approval: row, changed: true, expiredNow: false };
  const [expired] = await db
    .update(approvals)
    .set({ status: "expired", decidedAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        eq(approvals.id, id),
        eq(approvals.status, "pending"),
        lte(approvals.expiresAt, sql`now()`),
      ),
    )
    .returning();
  if (expired) return { approval: expired, changed: false, expiredNow: true };
  const current = await getApproval(db, id);
  return current ? { approval: current, changed: false, expiredNow: false } : null;
}

/**
 * Marks an approved approval as used, in the same statement that checks it (7.2 step 5).
 * Every field given in `match` must equal the row's. Null when it is not approved, already
 * consumed, or does not match: the caller refuses the call.
 */
export async function consumeApproval(
  db: TenantDb,
  id: string,
  match: {
    tool?: string;
    runId?: string;
    automationRunId?: string;
    nodeId?: string;
    sessionId?: string;
  } = {},
): Promise<ApprovalRow | null> {
  const [row] = await db
    .update(approvals)
    .set({ consumedAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        eq(approvals.id, id),
        eq(approvals.status, "approved"),
        sql`${approvals.consumedAt} is null`,
        match.tool !== undefined ? eq(approvals.tool, match.tool) : undefined,
        match.runId !== undefined ? eq(approvals.runId, match.runId) : undefined,
        match.automationRunId !== undefined
          ? eq(approvals.automationRunId, match.automationRunId)
          : undefined,
        match.nodeId !== undefined ? eq(approvals.nodeId, match.nodeId) : undefined,
        match.sessionId !== undefined ? eq(approvals.sessionId, match.sessionId) : undefined,
      ),
    )
    .returning();
  return row ?? null;
}

/** The sweeper (every 30 s): pending approvals past `expires_at` become `expired`. */
export function expireDueApprovals(db: TenantDb): Promise<ApprovalRow[]> {
  return db
    .update(approvals)
    .set({ status: "expired", decidedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(approvals.status, "pending"), lte(approvals.expiresAt, sql`now()`)))
    .returning();
}

/** Pending → cancelled for the given approvals, runs or automation run. Returns those changed. */
export function cancelApprovals(
  db: TenantDb,
  target: { ids: string[] } | { runIds: string[] } | { automationRunId: string },
): Promise<ApprovalRow[]> {
  let where;
  if ("ids" in target) {
    if (target.ids.length === 0) return Promise.resolve([]);
    where = inArray(approvals.id, target.ids);
  } else if ("runIds" in target) {
    if (target.runIds.length === 0) return Promise.resolve([]);
    where = inArray(approvals.runId, target.runIds);
  } else {
    where = eq(approvals.automationRunId, target.automationRunId);
  }
  return db
    .update(approvals)
    .set({ status: "cancelled", decidedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(where, eq(approvals.status, "pending")))
    .returning();
}
