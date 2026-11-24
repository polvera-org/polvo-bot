import { and, desc, eq, lt } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { auditLog } from "../schema/tenant.js";
import type { ActorKind } from "../schema/tenant.js";
import { one } from "./util.js";

/** SAFE-11. Append-only (a trigger refuses UPDATE and DELETE). Detail must already be redacted. */

export type AuditRow = typeof auditLog.$inferSelect;

export async function writeAudit(
  db: TenantDb,
  row: {
    actor: { kind: ActorKind; ref?: string | null };
    action: string;
    target?: string | null;
    detail?: Record<string, unknown>;
  },
): Promise<AuditRow> {
  return one(
    await db
      .insert(auditLog)
      .values({
        actorKind: row.actor.kind,
        actorRef: row.actor.ref ?? null,
        action: row.action,
        target: row.target ?? null,
        detail: row.detail ?? {},
      })
      .returning(),
    "insert audit_log",
  );
}

/** Newest first; `before` pages by `created_at`. */
export function listAudit(
  db: TenantDb,
  opts: { target?: string; action?: string; before?: Date; limit?: number } = {},
): Promise<AuditRow[]> {
  return db
    .select()
    .from(auditLog)
    .where(
      and(
        opts.target ? eq(auditLog.target, opts.target) : undefined,
        opts.action ? eq(auditLog.action, opts.action) : undefined,
        opts.before ? lt(auditLog.createdAt, opts.before) : undefined,
      ),
    )
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(opts.limit ?? 100);
}
