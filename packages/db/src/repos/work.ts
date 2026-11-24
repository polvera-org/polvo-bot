import { and, asc, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { sessionWork } from "../schema/tenant.js";
import { defined, one } from "./util.js";

/**
 * A chat folder's work as GitHub has it (agent's computer design 8.4): the branch, the pull
 * request and its checks, one row per chat and folder. The host's work watcher writes it from what
 * it read with the host's token; these functions only read and write rows.
 */

export type SessionWork = typeof sessionWork.$inferSelect;

/** Columns a write may set. `undefined` keys are left alone; `null` clears. */
export type SessionWorkPatch = Partial<
  Omit<SessionWork, "sessionId" | "workspaceId" | "createdAt" | "updatedAt">
>;

/** Creates the row of this chat and folder, or updates the named columns of the one there. */
export async function upsertSessionWork(
  db: TenantDb,
  sessionId: string,
  workspaceId: string,
  patch: SessionWorkPatch = {},
): Promise<SessionWork> {
  const set = { ...defined(patch), updatedAt: new Date() };
  return one(
    await db
      .insert(sessionWork)
      .values({ sessionId, workspaceId, ...set })
      .onConflictDoUpdate({ target: [sessionWork.sessionId, sessionWork.workspaceId], set })
      .returning(),
    "upsert session_work",
  );
}

export async function getSessionWork(
  db: TenantDb,
  sessionId: string,
  workspaceId: string,
): Promise<SessionWork | null> {
  const [row] = await db
    .select()
    .from(sessionWork)
    .where(and(eq(sessionWork.sessionId, sessionId), eq(sessionWork.workspaceId, workspaceId)));
  return row ?? null;
}

/** The rows of these chats (a lead and its children), oldest first. */
export async function listSessionWork(db: TenantDb, sessionIds: string[]): Promise<SessionWork[]> {
  if (sessionIds.length === 0) return [];
  return db
    .select()
    .from(sessionWork)
    .where(inArray(sessionWork.sessionId, sessionIds))
    .orderBy(asc(sessionWork.createdAt), asc(sessionWork.workspaceId));
}

/**
 * Rows the work watcher reads again on its own: pushed, with no pull request or an open one, not
 * read since `seenBefore`; least recently read first.
 */
export async function listDueSessionWork(
  db: TenantDb,
  o: { seenBefore: Date; limit: number },
): Promise<SessionWork[]> {
  return db
    .select()
    .from(sessionWork)
    .where(
      and(
        isNotNull(sessionWork.remoteBranch),
        or(isNull(sessionWork.prState), eq(sessionWork.prState, "open")),
        or(isNull(sessionWork.seenAt), lte(sessionWork.seenAt, o.seenBefore)),
      ),
    )
    .orderBy(sql`${sessionWork.seenAt} asc nulls first`, asc(sessionWork.sessionId))
    .limit(o.limit);
}
