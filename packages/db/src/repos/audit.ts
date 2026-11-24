import { json, ts } from "../codec.js";
import type { Db } from "../db.js";
import type { ActorKind } from "../schema/tenant.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import type { Dialect } from "../sql.js";
import { at, insertValues, newId, parsed, strN } from "./sql-write.js";
import type { Raw } from "./sql-write.js";
import { one } from "./util.js";

/** SAFE-11. Append-only (a trigger refuses UPDATE and DELETE). Detail must already be redacted. */

export interface AuditRow {
  id: string;
  actorKind: string;
  actorRef: string | null;
  action: string;
  target: string | null;
  detail: unknown;
  createdAt: Date;
}

const toAudit = (r: Raw, d: Dialect): AuditRow => ({
  id: r.id as string,
  actorKind: r.actor_kind as string,
  actorRef: strN(r.actor_ref),
  action: r.action as string,
  target: strN(r.target),
  detail: parsed(r.detail, d),
  createdAt: at(r.created_at),
});

async function writeAuditImpl(
  db: Db,
  row: {
    actor: { kind: ActorKind; ref?: string | null };
    action: string;
    target?: string | null;
    detail?: Record<string, unknown>;
  },
): Promise<AuditRow> {
  const values = insertValues({
    id: newId(),
    actor_kind: row.actor.kind,
    actor_ref: row.actor.ref ?? null,
    action: row.action,
    target: row.target ?? null,
    detail: json().enc(row.detail ?? {}, db.kind),
    created_at: ts.enc(new Date(), db.kind),
  });
  return toAudit(
    one(await db.all(sql`INSERT INTO audit_log ${values} RETURNING *`), "insert audit_log"),
    db.kind,
  );
}

/** Newest first; `before` pages by `created_at`. */
async function listAuditImpl(
  db: Db,
  opts: { target?: string; action?: string; before?: Date; limit?: number } = {},
): Promise<AuditRow[]> {
  const where = [sql`TRUE`];
  if (opts.target) where.push(sql`target = ${opts.target}`);
  if (opts.action) where.push(sql`action = ${opts.action}`);
  if (opts.before) where.push(sql`created_at < ${ts.enc(opts.before, db.kind)}`);
  const rows = await db.all(
    sql`SELECT * FROM audit_log WHERE ${sql.join(where, sql` AND `)}
        ORDER BY created_at DESC, id DESC LIMIT ${opts.limit ?? 100}`,
  );
  return rows.map((r) => toAudit(r, db.kind));
}

export const writeAudit = spaceFn(writeAuditImpl);
export const listAudit = spaceFn(listAuditImpl);
