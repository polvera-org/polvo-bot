import { and, asc, desc, eq, isNull, lt, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { sessions, sessionWorkspaces } from "../schema/tenant.js";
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

/**
 * True when a chat's publish opened the pull request at `prUrl` (its GitHub page) and still
 * records it: on the chat's default folder (`sessions.pr_url`) or on one of its other folders
 * (`session_workspaces.pr_url`). Compared without case. These are the pull requests a chat opens
 * without a proposal (an extra folder, a push-only publish, a session outside a thread); with
 * `isProposalPr`, every pull request Polvo's own flow opened, whichever folder it came from.
 */
export async function isSessionPr(db: TenantDb, prUrl: string): Promise<boolean> {
  const url = prUrl.toLowerCase();
  const [own] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(sql`lower(${sessions.prUrl}) = ${url}`)
    .limit(1);
  if (own) return true;
  const [extra] = await db
    .select({ id: sessionWorkspaces.sessionId })
    .from(sessionWorkspaces)
    .where(sql`lower(${sessionWorkspaces.prUrl}) = ${url}`)
    .limit(1);
  return extra !== undefined;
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

// ── Extra folders (session_workspaces) ─────────────────────────────────────

/** A session's checkout of one of its agent's extra folders. */
export type SessionWorkspace = typeof sessionWorkspaces.$inferSelect;

export type SessionWorkspacePatch = Partial<{
  baseSha: string;
  tipSha: string | null;
  checkoutPath: string | null;
  changes: SessionChanges;
  prUrl: string | null;
}>;

/** The session's extra checkouts, in the order they were made. */
export function listSessionWorkspaces(
  db: TenantDb,
  sessionId: string,
): Promise<SessionWorkspace[]> {
  return db
    .select()
    .from(sessionWorkspaces)
    .where(
      and(
        eq(sessionWorkspaces.sessionId, sessionId),
        // An extra is never the session's own default folder (a row left from before it became it).
        sql`${sessionWorkspaces.workspaceId} is distinct from (select s.workspace_id from sessions s where s.id = ${sessionId})`,
      ),
    )
    .orderBy(asc(sessionWorkspaces.createdAt), asc(sessionWorkspaces.workspaceId));
}

/** Drops one extra-folder row (its checkout became the session's default one). */
export async function deleteSessionWorkspace(
  db: TenantDb,
  sessionId: string,
  workspaceId: string,
): Promise<void> {
  await db
    .delete(sessionWorkspaces)
    .where(and(eq(sessionWorkspaces.sessionId, sessionId), eq(sessionWorkspaces.workspaceId, workspaceId)));
}

export async function getSessionWorkspace(
  db: TenantDb,
  sessionId: string,
  workspaceId: string,
): Promise<SessionWorkspace | null> {
  const [row] = await db
    .select()
    .from(sessionWorkspaces)
    .where(
      and(
        eq(sessionWorkspaces.sessionId, sessionId),
        eq(sessionWorkspaces.workspaceId, workspaceId),
      ),
    );
  return row ?? null;
}

/** Records a new extra checkout, or replaces a discarded one of the same folder. */
export async function upsertSessionWorkspace(
  db: TenantDb,
  input: {
    sessionId: string;
    workspaceId: string;
    slug: string;
    branch: string;
    baseSha: string;
    checkoutPath: string;
  },
): Promise<SessionWorkspace> {
  const values = { ...input, tipSha: input.baseSha, changes: "none" as const, prUrl: null };
  return one(
    await db
      .insert(sessionWorkspaces)
      .values(values)
      .onConflictDoUpdate({
        target: [sessionWorkspaces.sessionId, sessionWorkspaces.workspaceId],
        set: { ...values, updatedAt: new Date() },
      })
      .returning(),
    "upsert session_workspaces",
  );
}

export async function updateSessionWorkspace(
  db: TenantDb,
  sessionId: string,
  workspaceId: string,
  patch: SessionWorkspacePatch,
): Promise<SessionWorkspace | null> {
  const [row] = await db
    .update(sessionWorkspaces)
    .set({ ...defined(patch), updatedAt: new Date() })
    .where(
      and(
        eq(sessionWorkspaces.sessionId, sessionId),
        eq(sessionWorkspaces.workspaceId, workspaceId),
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * Moves every extra checkout from one segment to the next: a segment change never loses the work
 * in the extra folders. Rows the target already has are left where they were.
 */
export async function moveSessionWorkspaces(
  db: TenantDb,
  fromSessionId: string,
  toSessionId: string,
): Promise<void> {
  if (fromSessionId === toSessionId) return;
  await db.execute(sql`
    update session_workspaces set session_id = ${toSessionId}, updated_at = now()
    where session_id = ${fromSessionId}
      and workspace_id not in (select workspace_id from session_workspaces where session_id = ${toSessionId})`);
}
