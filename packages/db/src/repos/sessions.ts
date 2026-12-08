import { randomUUID } from "node:crypto";

import { json, ts } from "../codec.js";
import type { Db } from "../db.js";
import type { OriginKind, PickedBy, SessionChanges, SessionKind } from "../types.js";
import { sql } from "../sql.js";
import type { Sql } from "../sql.js";
import { sessionRow, sessionWorkspaceRow } from "./conversation-rows.js";
import { insertRows, num, stamp, str, strN } from "./rows.js";
import type { Session, SessionWorkspace } from "./conversation-rows.js";
import { defined, one } from "./util.js";

/**
 * Sessions: the engine's unit (one harness conversation, one checkout). Sessions that are
 * segments of a thread are created by `startSegment` in `./threads.ts`; this module creates
 * the ones outside threads (delegated children) and updates any session.
 */

export type { Session, SessionWorkspace } from "./conversation-rows.js";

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
  baseBranch: string | null;
  endedAt: Date | null;
  archivedAt: Date | null;
}>;

/** Column of each patchable field. */
const SESSION_COLUMNS: Record<keyof SessionPatch, string> = {
  title: "title",
  workspaceId: "workspace_id",
  harness: "harness",
  model: "model",
  pickedBy: "picked_by",
  pickReason: "pick_reason",
  conversationId: "conversation_id",
  slug: "slug",
  branch: "branch",
  baseSha: "base_sha",
  tipSha: "tip_sha",
  checkoutPath: "checkout_path",
  changes: "changes",
  prUrl: "pr_url",
  summary: "summary",
  baseBranch: "base_branch",
  endedAt: "ended_at",
  archivedAt: "archived_at",
};

/** `col = value, …, updated_at = now` for the fields `patch` names. */
function setList<P extends Record<string, unknown>>(
  db: Db,
  patch: P,
  columns: Record<keyof P, string>,
): Sql {
  const parts = (Object.entries(defined(patch)) as [string, unknown][]).map(([k, v]) => {
    const value = v instanceof Date ? ts.enc(v, db.kind) : v;
    return sql`${sql.id(columns[k as keyof P])} = ${value ?? null}`;
  });
  parts.push(sql`updated_at = ${stamp(db.kind)}`);
  return sql.join(parts);
}

/** A session outside any thread (delegated child, or a standalone session). */
export async function createSession(db: Db, input: SessionCreate): Promise<Session> {
  const at = stamp(db.kind);
  const row = await db.one(sql`
    INSERT INTO sessions (id, kind, agent_id, title, workspace_id, harness, model, picked_by,
      pick_reason, parent_session_id, root_session_id, depth, origin_kind, origin_ref,
      automation_id, last_activity_at, created_at, updated_at)
    VALUES (${randomUUID()}, ${input.kind ?? "chat"}, ${input.agentId}, ${input.title ?? ""},
      ${input.workspaceId ?? null}, ${input.harness ?? null}, ${input.model ?? null},
      ${input.pickedBy ?? null}, ${input.pickReason ?? null}, ${input.parentSessionId ?? null},
      ${input.rootSessionId ?? null}, ${input.depth ?? 0}, ${input.originKind ?? "owner"},
      ${input.originRef == null ? null : json<unknown>().enc(input.originRef, db.kind)},
      ${input.automationId ?? null}, ${at}, ${at}, ${at})
    RETURNING *`);
  return sessionRow(one(row ? [row] : [], "insert sessions"), db.kind);
}

export async function getSession(db: Db, id: string): Promise<Session | null> {
  const row = await db.one(sql`SELECT * FROM sessions WHERE id = ${id}`);
  return row ? sessionRow(row, db.kind) : null;
}

export async function updateSession(
  db: Db,
  id: string,
  patch: SessionPatch,
): Promise<Session | null> {
  const row = await db.one(sql`
    UPDATE sessions SET ${setList(db, patch, SESSION_COLUMNS)} WHERE id = ${id} RETURNING *`);
  return row ? sessionRow(row, db.kind) : null;
}

/**
 * True when a chat's publish opened the pull request at `prUrl` (its GitHub page) and still
 * records it: on the chat's default folder (`sessions.pr_url`) or on one of its other folders
 * (`session_workspaces.pr_url`). Compared without case. These are the pull requests a chat opens
 * without a proposal (an extra folder, a push-only publish, a session outside a thread); with
 * `isProposalPr`, every pull request Polvo's own flow opened, whichever folder it came from.
 */
export async function isSessionPr(db: Db, prUrl: string): Promise<boolean> {
  const url = prUrl.toLowerCase();
  const own = await db.one(sql`SELECT id FROM sessions WHERE lower(pr_url) = ${url} LIMIT 1`);
  if (own) return true;
  const extra = await db.one(
    sql`SELECT session_id FROM session_workspaces WHERE lower(pr_url) = ${url} LIMIT 1`,
  );
  return extra !== undefined;
}

/** Bumps `last_activity_at` (stale listing, WS-8). */
export async function touchSession(db: Db, id: string): Promise<void> {
  const at = stamp(db.kind);
  await db.run(
    sql`UPDATE sessions SET last_activity_at = ${at}, updated_at = ${at} WHERE id = ${id}`,
  );
}

/**
 * Top-level sessions (no parent), most recently active first. `excludeKinds` leaves those kinds
 * out (the session list leaves out calls, which have their own list).
 */
export async function listSessions(
  db: Db,
  opts: {
    agentId?: string;
    threadId?: string;
    includeArchived?: boolean;
    excludeKinds?: readonly SessionKind[];
    limit?: number;
  } = {},
): Promise<Session[]> {
  const where = [sql`parent_session_id IS NULL`];
  if (opts.agentId) where.push(sql`agent_id = ${opts.agentId}`);
  if (opts.threadId) where.push(sql`thread_id = ${opts.threadId}`);
  if (!opts.includeArchived) where.push(sql`archived_at IS NULL`);
  if (opts.excludeKinds?.length) where.push(sql`kind NOT IN ${sql.in(opts.excludeKinds)}`);
  const rows = await db.all(sql`
    SELECT * FROM sessions WHERE ${sql.join(where, sql` AND `)}
    ORDER BY last_activity_at DESC, id DESC LIMIT ${opts.limit ?? 100}`);
  return rows.map((r) => sessionRow(r, db.kind));
}

/** The segments of a thread, oldest first. */
export async function listThreadSegments(db: Db, threadId: string): Promise<Session[]> {
  const rows = await db.all(
    sql`SELECT * FROM sessions WHERE thread_id = ${threadId} ORDER BY segment_index`,
  );
  return rows.map((r) => sessionRow(r, db.kind));
}

/** A row of the Calls list: the call session, its first line and how much work it handed off. */
export interface CallSessionRow extends Session {
  /** The first line said in the call (the owner's or the agent's), or null. */
  firstLine: string | null;
  /** Sessions handed off from the call. */
  taskCount: number;
}

/**
 * A space's voice calls (sessions of kind `call`), newest first; one agent's with `agentId`.
 * `before` (and `beforeId`, the last row's id) pages: only calls that come after that row. One query for the page: each row's first line
 * is one probe of `messages_session_seq_idx` (the hang-up's transcript, key
 * `call:<id>:transcript`, is not a line), its task count one of `sessions_parent_idx`.
 */
export async function listCallSessions(
  db: Db,
  opts: { agentId?: string; before?: Date; beforeId?: string; limit?: number } = {},
): Promise<CallSessionRow[]> {
  const where = [sql`s.kind = 'call'`];
  if (opts.agentId) where.push(sql`s.agent_id = ${opts.agentId}`);
  if (opts.before) {
    const at = ts.enc(opts.before, db.kind);
    // With `beforeId`, a call begun in the same millisecond as the page's last one is kept apart by
    // its id (the list's second sort key), so none is lost at a page edge.
    where.push(
      opts.beforeId
        ? sql`(s.created_at < ${at} OR (s.created_at = ${at} AND s.id < ${opts.beforeId}))`
        : sql`s.created_at < ${at}`,
    );
  }
  const rows = await db.all(sql`
    SELECT s.*,
      (SELECT m.text FROM messages m
        WHERE m.session_id = s.id AND m.author_kind IN ('owner', 'agent')
          AND (m.idempotency_key IS NULL
            OR m.idempotency_key <> 'call:' || CAST(s.id AS TEXT) || ':transcript')
        ORDER BY m.seq LIMIT 1) AS first_line,
      (SELECT count(*) FROM sessions c WHERE c.parent_session_id = s.id) AS task_count
    FROM sessions s WHERE ${sql.join(where, sql` AND `)}
    ORDER BY s.created_at DESC, s.id DESC LIMIT ${opts.limit ?? 50}`);
  return rows.map((r) => ({
    ...sessionRow(r, db.kind),
    firstLine: typeof r.first_line === "string" ? r.first_line : null,
    taskCount: Number(r.task_count ?? 0),
  }));
}

/**
 * A session outside any thread and every session under it (`root_session_id` names it), the
 * root first, then the others oldest first. Empty when the session does not exist.
 */
export async function listSessionTree(db: Db, rootId: string): Promise<Session[]> {
  const root = await getSession(db, rootId);
  if (!root) return [];
  const rows = await db.all(sql`
    SELECT * FROM sessions WHERE root_session_id = ${rootId} AND id <> ${rootId}
    ORDER BY created_at, id`);
  return [root, ...rows.map((r) => sessionRow(r, db.kind))];
}

/** Sets `ended_at`, only while it is not set. Null: no such session, or it had ended. */
export async function endSession(db: Db, id: string): Promise<Session | null> {
  const at = stamp(db.kind);
  const row = await db.one(sql`
    UPDATE sessions SET ended_at = ${at}, updated_at = ${at}
    WHERE id = ${id} AND ended_at IS NULL RETURNING *`);
  return row ? sessionRow(row, db.kind) : null;
}

/**
 * Ends every call session still open (a restart: no call outlives the process), at its last
 * activity. Answers the sessions it ended.
 */
export async function endOpenCallSessions(db: Db): Promise<Session[]> {
  const at = stamp(db.kind);
  // A call cut off by a restart ended when it last heard something: its last line (a message
  // bumps `last_activity_at`), else its start. Not now, which may be hours later.
  const rows = await db.all(sql`
    UPDATE sessions SET ended_at = last_activity_at, updated_at = ${at}
    WHERE kind = 'call' AND ended_at IS NULL RETURNING *`);
  return rows.map((r) => sessionRow(r, db.kind));
}

/**
 * Call sessions active since `activeSince` that have no message keyed `<keyPrefix><id><keySuffix>`,
 * oldest first: the calls the API's hang-up never wrote up (its transcript key is
 * `call:<id>:transcript`). Cheap at every start-up on both backends: the calls are read by range
 * on `sessions_activity_idx` (a call has no parent, and a call that ended has its last activity at
 * or just before its end), and each is checked by one equality probe of the messages' unique
 * idempotency-key index (`NOT EXISTS`), never by a scan of every message.
 */
export async function listCallSessionsWithout(
  db: Db,
  o: { keyPrefix: string; keySuffix: string; activeSince: Date },
): Promise<Session[]> {
  const rows = await db.all(sql`
    SELECT * FROM sessions s
    WHERE s.parent_session_id IS NULL
      AND s.last_activity_at >= ${ts.enc(o.activeSince, db.kind)}
      AND s.kind = 'call'
      AND NOT EXISTS (
        SELECT 1 FROM messages m
        WHERE m.idempotency_key = ${o.keyPrefix} || CAST(s.id AS TEXT) || ${o.keySuffix})
    ORDER BY s.created_at, s.id`);
  return rows.map((r) => sessionRow(r, db.kind));
}

export async function listChildSessions(db: Db, parentSessionId: string): Promise<Session[]> {
  const rows = await db.all(sql`
    SELECT * FROM sessions WHERE parent_session_id = ${parentSessionId} ORDER BY created_at, id`);
  return rows.map((r) => sessionRow(r, db.kind));
}

/** WS-8: sessions with a checkout and no activity since `before`, oldest first. */
export async function listStaleSessions(db: Db, before: Date): Promise<Session[]> {
  const rows = await db.all(sql`
    SELECT * FROM sessions
    WHERE last_activity_at < ${ts.enc(before, db.kind)}
      AND checkout_path IS NOT NULL AND changes <> 'discarded' AND parent_session_id IS NULL
    ORDER BY last_activity_at`);
  return rows.map((r) => sessionRow(r, db.kind));
}

// ── Extra folders (session_workspaces) ─────────────────────────────────────

export type SessionWorkspacePatch = Partial<{
  baseSha: string;
  tipSha: string | null;
  checkoutPath: string | null;
  changes: SessionChanges;
  prUrl: string | null;
  baseBranch: string | null;
}>;

const SESSION_WORKSPACE_COLUMNS: Record<keyof SessionWorkspacePatch, string> = {
  baseSha: "base_sha",
  tipSha: "tip_sha",
  checkoutPath: "checkout_path",
  changes: "changes",
  prUrl: "pr_url",
  baseBranch: "base_branch",
};

/** The session's extra checkouts, in the order they were made. */
export async function listSessionWorkspaces(
  db: Db,
  sessionId: string,
): Promise<SessionWorkspace[]> {
  // An extra is never the session's own default folder (a row left from before it became it).
  const rows = await db.all(sql`
    SELECT * FROM session_workspaces
    WHERE session_id = ${sessionId}
      AND workspace_id IS DISTINCT FROM (SELECT s.workspace_id FROM sessions s WHERE s.id = ${sessionId})
    ORDER BY created_at, workspace_id`);
  return rows.map((r) => sessionWorkspaceRow(r, db.kind));
}

/** Drops one extra-folder row (its checkout became the session's default one). */
export async function deleteSessionWorkspace(
  db: Db,
  sessionId: string,
  workspaceId: string,
): Promise<void> {
  await db.run(sql`
    DELETE FROM session_workspaces WHERE session_id = ${sessionId} AND workspace_id = ${workspaceId}`);
}

export async function getSessionWorkspace(
  db: Db,
  sessionId: string,
  workspaceId: string,
): Promise<SessionWorkspace | null> {
  const row = await db.one(sql`
    SELECT * FROM session_workspaces WHERE session_id = ${sessionId} AND workspace_id = ${workspaceId}`);
  return row ? sessionWorkspaceRow(row, db.kind) : null;
}

/** Records a new extra checkout, or replaces a discarded one of the same folder. */
export async function upsertSessionWorkspace(
  db: Db,
  input: {
    sessionId: string;
    workspaceId: string;
    slug: string;
    branch: string;
    baseSha: string;
    checkoutPath: string;
    /** The base it was cut from. Absent or null: the repository's base branch. */
    baseBranch?: string | null;
  },
): Promise<SessionWorkspace> {
  const at = stamp(db.kind);
  const row = await db.one(sql`
    INSERT INTO session_workspaces (session_id, workspace_id, slug, branch, base_sha, tip_sha,
      checkout_path, changes, pr_url, base_branch, created_at, updated_at)
    VALUES (${input.sessionId}, ${input.workspaceId}, ${input.slug}, ${input.branch},
      ${input.baseSha}, ${input.baseSha}, ${input.checkoutPath}, 'none', NULL,
      ${input.baseBranch ?? null}, ${at}, ${at})
    ON CONFLICT (session_id, workspace_id) DO UPDATE SET
      slug = excluded.slug, branch = excluded.branch, base_sha = excluded.base_sha,
      tip_sha = excluded.tip_sha, checkout_path = excluded.checkout_path,
      changes = excluded.changes, pr_url = excluded.pr_url, base_branch = excluded.base_branch,
      updated_at = excluded.updated_at
    RETURNING *`);
  return sessionWorkspaceRow(one(row ? [row] : [], "upsert session_workspaces"), db.kind);
}

export async function updateSessionWorkspace(
  db: Db,
  sessionId: string,
  workspaceId: string,
  patch: SessionWorkspacePatch,
): Promise<SessionWorkspace | null> {
  const row = await db.one(sql`
    UPDATE session_workspaces SET ${setList(db, patch, SESSION_WORKSPACE_COLUMNS)}
    WHERE session_id = ${sessionId} AND workspace_id = ${workspaceId}
    RETURNING *`);
  return row ? sessionWorkspaceRow(row, db.kind) : null;
}

/**
 * Moves every extra checkout from one segment to the next: a segment change never loses the work
 * in the extra folders. Rows the target already has are left where they were. The work watcher's
 * row of a moved folder (`session_work`) goes with it: left on the ended segment, nothing would
 * read it again, and its pull request would stay open there forever (issue 344).
 */
export async function moveSessionWorkspaces(
  db: Db,
  fromSessionId: string,
  toSessionId: string,
): Promise<void> {
  if (fromSessionId === toSessionId) return;
  await db.run(sql`
    UPDATE session_work SET session_id = ${toSessionId}, updated_at = ${stamp(db.kind)}
    WHERE session_id = ${fromSessionId}
      AND workspace_id IN (SELECT workspace_id FROM session_workspaces WHERE session_id = ${fromSessionId})
      AND workspace_id NOT IN (SELECT workspace_id FROM session_workspaces WHERE session_id = ${toSessionId})
      AND workspace_id NOT IN (SELECT workspace_id FROM session_work WHERE session_id = ${toSessionId})`);
  await db.run(sql`
    UPDATE session_workspaces SET session_id = ${toSessionId}, updated_at = ${stamp(db.kind)}
    WHERE session_id = ${fromSessionId}
      AND workspace_id NOT IN (SELECT workspace_id FROM session_workspaces WHERE session_id = ${toSessionId})`);
}

// ── Picked folders (session_folders) ───────────────────────────────────────

/** One extra folder the owner picked for a segment: the intent, not the checkout. */
export interface SessionFolder {
  sessionId: string;
  workspaceId: string;
  /** Target branch. Null: the repository's base branch. */
  baseBranch: string | null;
  position: number;
  createdAt: Date;
}

/**
 * The segment's picked extra folders, in order. Empty both when nothing was picked
 * (`sessions.folders_picked_at` null: the agent's folders apply) and when the pick was "none".
 */
export async function listSessionFolders(db: Db, sessionId: string): Promise<SessionFolder[]> {
  const rows = await db.all(sql`
    SELECT * FROM session_folders WHERE session_id = ${sessionId}
    ORDER BY position, workspace_id`);
  return rows.map((r) => ({
    sessionId: str(r.session_id),
    workspaceId: str(r.workspace_id),
    baseBranch: strN(r.base_branch),
    position: num(r.position),
    createdAt: ts.dec(r.created_at, db.kind),
  }));
}

/**
 * Replaces the segment's picked extra folders, in the given order, and marks the segment as
 * picked (`folders_picked_at`), also for an empty list. Leaves out the segment's main folder and
 * a folder named again (the first wins). Branch names are checked by the caller. Several
 * statements: one transaction given a `SpaceRef`. A foreign-key violation (23503) names an
 * unknown id.
 */
export async function replaceSessionFolders(
  db: Db,
  sessionId: string,
  folders: { workspaceId: string; baseBranch: string | null }[],
): Promise<void> {
  const at = stamp(db.kind);
  const main = await db.one<{ workspace_id: unknown }>(
    sql`SELECT workspace_id FROM sessions WHERE id = ${sessionId}`,
  );
  const seen = new Set<string>(main?.workspace_id == null ? [] : [str(main.workspace_id)]);
  const keep = folders.filter((f) => !seen.has(f.workspaceId) && seen.add(f.workspaceId));
  await db.run(sql`DELETE FROM session_folders WHERE session_id = ${sessionId}`);
  if (keep.length > 0)
    await db.run(sql`
      INSERT INTO session_folders ${insertRows(
        keep.map((f, position) => ({
          session_id: sessionId,
          workspace_id: f.workspaceId,
          base_branch: f.baseBranch,
          position,
          created_at: at,
        })),
      )}`);
  await db.run(sql`
    UPDATE sessions SET folders_picked_at = ${at}, updated_at = ${at} WHERE id = ${sessionId}`);
}
