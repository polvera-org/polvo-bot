import { and, asc, desc, eq, isNull, lt, sql } from "drizzle-orm";

import type { TenantDb } from "../pool.js";
import { sessions } from "../schema/tenant.js";
import type { OriginKind, PickedBy, SessionChanges, SessionKind } from "../schema/tenant.js";
import { defined, one } from "./util.js";

/**
 * Sessions: the engine's unit (one harness conversation, one checkout). Sessions that are
 * segments of a thread are created by `startSegment` in `./threads.ts`; this module creates
 * the ones outside threads (delegated children) and updates any session.
 */

export type Session = typeof sessions.$inferSelect;

export interface SessionCreate {
  kind?: SessionKind;
  agentId: string | null;
  title?: string;
  workspaceId?: string | null;
  harness?: string | null;
  model?: string | null;
  pickedBy?: PickedBy | null;
  pickReason?: string | null;
  parentSessionId?: string | null;
  rootSessionId?: string | null;
  depth?: number;
  originKind?: OriginKind;
  originRef?: unknown;
  automationId?: string | null;
}

/** Fields the engine changes over a session's life. */
export type SessionPatch = Partial<{
  title: string;
  workspaceId: string | null;
  harness: string | null;
  model: string | null;
  pickedBy: PickedBy | null;
  pickReason: string | null;
  conversationId: string | null;
  slug: string | null;
  branch: string | null;
  baseSha: string | null;
  tipSha: string | null;
  checkoutPath: string | null;
  changes: SessionChanges;
  prUrl: string | null;
  summary: string | null;
  endedAt: Date | null;
  archivedAt: Date | null;
}>;

/** A session outside any thread (delegated child, or a standalone session). */
export async function createSession(db: TenantDb, input: SessionCreate): Promise<Session> {
  return one(await db.insert(sessions).values(input).returning(), "insert sessions");
}

export async function getSession(db: TenantDb, id: string): Promise<Session | null> {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
  return row ?? null;
}

export async function updateSession(
  db: TenantDb,
  id: string,
  patch: SessionPatch,
): Promise<Session | null> {
  const [row] = await db
    .update(sessions)
    .set({ ...defined(patch), updatedAt: new Date() })
    .where(eq(sessions.id, id))
    .returning();
  return row ?? null;
}

/** Bumps `last_activity_at` (stale listing, WS-8). */
export async function touchSession(db: TenantDb, id: string): Promise<void> {
  await db
    .update(sessions)
    .set({ lastActivityAt: sql`now()`, updatedAt: sql`now()` })
    .where(eq(sessions.id, id));
}

/** Top-level sessions (no parent), most recently active first. */
export function listSessions(
  db: TenantDb,
  opts: { agentId?: string; threadId?: string; includeArchived?: boolean; limit?: number } = {},
): Promise<Session[]> {
  return db
    .select()
    .from(sessions)
    .where(
      and(
        isNull(sessions.parentSessionId),
        opts.agentId ? eq(sessions.agentId, opts.agentId) : undefined,
        opts.threadId ? eq(sessions.threadId, opts.threadId) : undefined,
        opts.includeArchived ? undefined : isNull(sessions.archivedAt),
      ),
    )
    .orderBy(desc(sessions.lastActivityAt), desc(sessions.id))
    .limit(opts.limit ?? 100);
}

/** The segments of a thread, oldest first. */
export function listThreadSegments(db: TenantDb, threadId: string): Promise<Session[]> {
  return db
    .select()
    .from(sessions)
    .where(eq(sessions.threadId, threadId))
    .orderBy(asc(sessions.segmentIndex));
}

export function listChildSessions(db: TenantDb, parentSessionId: string): Promise<Session[]> {
  return db
    .select()
    .from(sessions)
    .where(eq(sessions.parentSessionId, parentSessionId))
    .orderBy(asc(sessions.createdAt), asc(sessions.id));
}

/** WS-8: sessions with a checkout and no activity since `before`, oldest first. */
export function listStaleSessions(db: TenantDb, before: Date): Promise<Session[]> {
  return db
    .select()
    .from(sessions)
    .where(
      and(
        lt(sessions.lastActivityAt, before),
        sql`${sessions.checkoutPath} is not null`,
        sql`${sessions.changes} <> 'discarded'`,
        isNull(sessions.parentSessionId),
      ),
    )
    .orderBy(asc(sessions.lastActivityAt));
}
