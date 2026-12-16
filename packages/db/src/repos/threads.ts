import { randomUUID } from "node:crypto";

import { bool, nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import { ACTIVE_RUN_STATES } from "../types.js";
import type { PickedBy, SegmentReason, ThreadOrigin, ThreadState } from "../types.js";
import { sql } from "../sql.js";
import type { Sql } from "../sql.js";
import { appendMessage } from "./messages.js";
import type { ChannelBinding } from "./channels.js";
import {
  messageRow,
  nextSeq,
  runRow,
  sessionRow,
  sessionWorkspaceRow,
  threadRow,
} from "./conversation-rows.js";
import { newId, num, stamp } from "./rows.js";
import type { Message, Run, Session, SessionWorkspace, Thread } from "./conversation-rows.js";
import { one, preview } from "./util.js";

/**
 * Threads (direction 2 and 3): chats. An agent has one default chat and any number of others
 * (opened by the owner, made by a channel conversation, or started by a lead's `spawn`); a
 * routine has one thread. A thread
 * is an ordered list of segments; a segment is one session. The owner sees one scroll:
 * messages and runs of every segment, ordered by the space-wide transcript `seq`.
 *
 * Paging a thread is one indexed query over `messages (thread_id, seq)` and
 * `runs (thread_id, seq)`, newest first from a cursor, so a thread of any length opens fast.
 */

export type { Thread } from "./conversation-rows.js";

/** A chat-list row: the thread and what it talks to. */
export interface ThreadListItem {
  thread: Thread;
  agent: {
    id: string;
    name: string;
    slug: string;
    avatarSeed: string | null;
    deletedAt: Date | null;
  } | null;
  automation: { id: string; name: string; enabled: boolean; deletedAt: Date | null } | null;
}

/** One transcript entry: a message, or a run (whose events are read through its id). */
export type ThreadItem =
  | { kind: "message"; seq: number; sessionId: string; message: Message }
  | { kind: "run"; seq: number; sessionId: string; run: Run };

export interface ThreadPage {
  /** Oldest first within the page, ready to render top to bottom. */
  items: ThreadItem[];
  /** Pass as `before` to load the previous (older) page; null when this is the start. */
  nextBefore: number | null;
  /** The segments the page's items belong to, oldest first: dividers come from these. */
  segments: Session[];
}

export interface SegmentStart {
  reason: SegmentReason;
  /** Compaction summary carried into the segment. */
  summary?: string | null;
  /** Omitted: the previous segment's workspace, or the agent's default for the first. Null = scratch. */
  workspaceId?: string | null;
  harness?: string | null;
  model?: string | null;
  pickedBy?: PickedBy | null;
  pickReason?: string | null;
  /**
   * The divider's record: a silent `system` message with this card, written into the new segment
   * before the queued messages move in, so the divider sits strictly above them.
   */
  compactionCard?: Record<string, unknown>;
}

type Row = Record<string, unknown>;
const tsN = nullable(ts);

async function oneThread(db: Db, q: Sql): Promise<Thread | null> {
  const row = await db.one(q);
  return row ? threadRow(row, db.kind) : null;
}

// ── Get or create ──────────────────────────────────────────────────────────

/** The agent's default chat, or null. */
export function getDefaultThread(db: Db, agentId: string): Promise<Thread | null> {
  return oneThread(
    db,
    sql`SELECT * FROM threads WHERE agent_id = ${agentId} AND is_default = ${bool.enc(true, db.kind)}`,
  );
}

/** `threads.protected_by` of an agent's default chat: it is never deleted. */
export const DEFAULT_PROTECTOR = "default";

/**
 * The agent's default chat, created on first use. Safe under concurrency: the partial unique
 * index `threads_default_uq` lets exactly one insert win; the others read it.
 */
export async function getOrCreateDefaultThread(
  db: Db,
  agentId: string,
  opts: { title?: string } = {},
): Promise<Thread> {
  const existing = await getDefaultThread(db, agentId);
  if (existing) return existing;
  const title =
    opts.title ??
    one(
      await db.all<{ name: string }>(sql`SELECT name FROM agents WHERE id = ${agentId}`),
      `agent ${agentId}`,
    ).name;
  const at = stamp(db.kind);
  await db.run(sql`
    INSERT INTO threads (id, kind, agent_id, title, is_default, origin, protected_by,
      last_activity_at, created_at, updated_at)
    VALUES (${randomUUID()}, 'agent', ${agentId}, ${title}, ${bool.enc(true, db.kind)}, 'owner',
      ${DEFAULT_PROTECTOR}, ${at}, ${at}, ${at})
    ON CONFLICT DO NOTHING`);
  const row = await getDefaultThread(db, agentId);
  return one(row ? [row] : [], "agent default thread");
}

/**
 * A chat of the agent that is not the default one. `origin: "child"` needs `parentThreadId`,
 * `origin: "channel"` needs `originKey` (check constraints). A second chat with a taken channel
 * key is a unique violation (`threads_origin_key_uq`). `protectedBy`: the plugin id that keeps the
 * chat from being deleted (`threads.protected_by`); omitted, the owner may delete it.
 */
export async function createThread(
  db: Db,
  input: {
    agentId: string;
    title?: string;
    origin: ThreadOrigin;
    originKey?: string | null;
    parentThreadId?: string | null;
    protectedBy?: string | null;
  },
): Promise<Thread> {
  const at = stamp(db.kind);
  const row = await oneThread(
    db,
    sql`
    INSERT INTO threads (id, kind, agent_id, title, is_default, origin, origin_key, parent_thread_id,
      protected_by, last_activity_at, created_at, updated_at)
    VALUES (${randomUUID()}, 'agent', ${input.agentId}, ${input.title ?? ""}, ${bool.enc(false, db.kind)},
      ${input.origin}, ${input.originKey ?? null}, ${input.parentThreadId ?? null},
      ${input.protectedBy ?? null}, ${at}, ${at}, ${at})
    RETURNING *`,
  );
  return one(row ? [row] : [], "insert threads");
}

/** The chat a channel conversation made (`<channelId>:<conversationKey>`), or null. */
export function getThreadByOriginKey(db: Db, originKey: string): Promise<Thread | null> {
  return oneThread(
    db,
    sql`SELECT * FROM threads WHERE origin = 'channel' AND origin_key = ${originKey}`,
  );
}

/**
 * Frees a channel chat's `origin_key` for a new chat (#102: its agent was deleted), keeping the
 * chat itself: the key gets a `#released:<thread id>` suffix, so it stays unique and non-null
 * (`threads_origin_key_check`) but no conversation finds the chat by it any more. False when the
 * chat no longer holds `originKey` (another message released it first).
 */
export async function releaseThreadOriginKey(
  db: Db,
  threadId: string,
  originKey: string,
): Promise<boolean> {
  const at = stamp(db.kind);
  const res = await db.run(sql`
    UPDATE threads SET origin_key = ${`${originKey}#released:${threadId}`}, updated_at = ${at}
    WHERE id = ${threadId} AND origin = 'channel' AND origin_key = ${originKey}`);
  return res.changes > 0;
}

/** `(last_activity_at, id) < (at, id)`, written out so both backends use the index. */
function keysetBefore(db: Db, alias: Sql, k: { lastActivityAt: Date; id: string }): Sql {
  const at = ts.enc(k.lastActivityAt, db.kind);
  return sql`(${alias}last_activity_at < ${at} OR (${alias}last_activity_at = ${at} AND ${alias}id < ${k.id}))`;
}

/**
 * One agent's chats, newest activity first (keyset: pass the last row's `{ lastActivityAt, id }`
 * as `before`). `archived: false` (default) lists live chats, `true` only archived ones.
 * `children: false` (default) leaves out child chats, `true` lists them too.
 */
export async function listAgentThreads(
  db: Db,
  agentId: string,
  o: {
    archived?: boolean;
    children?: boolean;
    before?: { lastActivityAt: Date; id: string };
    limit?: number;
  } = {},
): Promise<Thread[]> {
  const where = [
    sql`agent_id = ${agentId}`,
    o.archived ? sql`archived_at IS NOT NULL` : sql`archived_at IS NULL`,
  ];
  if (!o.children) where.push(sql`origin <> 'child'`);
  if (o.before) where.push(keysetBefore(db, sql``, o.before));
  const rows = await db.all(sql`
    SELECT * FROM threads WHERE ${sql.join(where, sql` AND `)}
    ORDER BY last_activity_at DESC, id DESC
    LIMIT ${Math.max(1, Math.min(o.limit ?? 30, 500))}`);
  return rows.map((r) => threadRow(r, db.kind));
}

/** Chats of the agent that are not default, not archived and not children. */
export async function countOtherThreads(db: Db, agentId: string): Promise<number> {
  const row = await db.one<{ n: unknown }>(sql`
    SELECT count(*) AS n FROM threads
    WHERE agent_id = ${agentId} AND is_default = ${bool.enc(false, db.kind)}
      AND archived_at IS NULL AND origin <> 'child'`);
  return Number(row?.n ?? 0);
}

/** Archives every chat of the agent that is not archived yet. Returns how many. */
export async function archiveAgentThreads(db: Db, agentId: string): Promise<number> {
  const at = stamp(db.kind);
  const res = await db.run(sql`
    UPDATE threads SET archived_at = ${at}, updated_at = ${at}
    WHERE agent_id = ${agentId} AND archived_at IS NULL`);
  return res.changes;
}

/** The newest channel binding of any segment of the chat, by `created_at`. */
export async function latestChannelBindingOfThread(
  db: Db,
  threadId: string,
): Promise<ChannelBinding | null> {
  const row = await db.one(sql`
    SELECT b.* FROM channel_bindings b JOIN sessions s ON s.id = b.session_id
    WHERE s.thread_id = ${threadId}
    ORDER BY b.created_at DESC, b.updated_at DESC
    LIMIT 1`);
  if (!row) return null;
  return {
    channelId: row.channel_id as string,
    conversationKey: row.conversation_key as string,
    sessionId: row.session_id as string,
    placeId: (row.place_id ?? null) as string | null,
    createdAt: ts.dec(row.created_at, db.kind),
    updatedAt: ts.dec(row.updated_at, db.kind),
  };
}

/** The routine's thread (AUTO-14), created on first use. */
export async function getOrCreateRoutineThread(
  db: Db,
  automationId: string,
  opts: { title?: string } = {},
): Promise<Thread> {
  const existing = await getThreadByAutomation(db, automationId);
  if (existing) return existing;
  const title =
    opts.title ??
    one(
      await db.all<{ name: string }>(sql`SELECT name FROM automations WHERE id = ${automationId}`),
      `automation ${automationId}`,
    ).name;
  const at = stamp(db.kind);
  await db.run(sql`
    INSERT INTO threads (id, kind, automation_id, title, last_activity_at, created_at, updated_at)
    VALUES (${randomUUID()}, 'routine', ${automationId}, ${title}, ${at}, ${at}, ${at})
    ON CONFLICT DO NOTHING`);
  const row = await getThreadByAutomation(db, automationId);
  return one(row ? [row] : [], "routine thread");
}

export function getThread(db: Db, id: string): Promise<Thread | null> {
  return oneThread(db, sql`SELECT * FROM threads WHERE id = ${id}`);
}

export function getThreadByAutomation(db: Db, automationId: string): Promise<Thread | null> {
  return oneThread(db, sql`SELECT * FROM threads WHERE automation_id = ${automationId}`);
}

// ── The chat list ──────────────────────────────────────────────────────────

/** How many chats besides the default one the sidebar shows per agent. */
export const SIDEBAR_OTHER_CHATS = 5;

/** The states that list a chat in the sidebar whatever its rank: its agent's row and Home face
 *  read them from the list, and a chat left out would make a busy agent look idle (#486). */
const SIDEBAR_BUSY_STATES: readonly ThreadState[] = ["working", "compacting", "waiting"];

/**
 * The sidebar list, most recent activity first, with the agent or automation each thread talks
 * to: per agent the default chat and the `SIDEBAR_OTHER_CHATS` other chats that are not archived
 * and not children, picked by when the owner last wrote in them (newest first; a chat the owner
 * never wrote in comes after those, by creation time, newest first), plus any other such chat that
 * is busy (working, compacting or waiting on the owner), then the routine threads,
 * as before. The rows come back in activity order (the API orders each agent's other chats). `all: true` lists every
 * thread (recovery needs every one). Keyset paging: pass the last row's `{ lastActivityAt, id }`
 * as `after`.
 */
export async function listThreads(
  db: Db,
  opts: {
    limit?: number;
    after?: { lastActivityAt: Date; id: string };
    includeArchived?: boolean;
    all?: boolean;
  } = {},
): Promise<ThreadListItem[]> {
  const yes = bool.enc(true, db.kind);
  const no = bool.enc(false, db.kind);
  const where: Sql[] = [];
  if (!opts.includeArchived) where.push(sql`t.archived_at IS NULL`);
  if (!opts.all) {
    where.push(sql`(t.kind = 'routine' OR t.is_default = ${yes} OR t.id IN (
      SELECT ranked.id FROM (
        SELECT o.id, row_number() OVER (
          PARTITION BY o.agent_id
          ORDER BY (
            SELECT max(m.created_at) FROM messages m
            WHERE m.thread_id = o.id AND m.author_kind = 'owner'
          ) DESC NULLS LAST, o.created_at DESC, o.id DESC
        ) AS rn
        FROM threads o
        WHERE o.kind = 'agent' AND o.is_default = ${no} AND o.origin <> 'child'
          AND o.archived_at IS NULL
      ) ranked
      WHERE ranked.rn <= ${SIDEBAR_OTHER_CHATS}
    ) OR (t.kind = 'agent' AND t.origin <> 'child' AND t.archived_at IS NULL AND t.state IN ${sql.in([...SIDEBAR_BUSY_STATES])}))`);
  }
  if (opts.after) where.push(keysetBefore(db, sql`t.`, opts.after));
  const rows = await db.all(sql`
    SELECT t.*,
      a.id AS a__id, a.name AS a__name, a.slug AS a__slug, a.avatar_seed AS a__avatar_seed,
      a.deleted_at AS a__deleted_at,
      au.id AS au__id, au.name AS au__name, au.enabled AS au__enabled,
      au.deleted_at AS au__deleted_at
    FROM threads t
    LEFT JOIN agents a ON a.id = t.agent_id
    LEFT JOIN automations au ON au.id = t.automation_id
    ${where.length ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``}
    ORDER BY t.last_activity_at DESC, t.id DESC
    LIMIT ${opts.limit ?? 100}`);
  return rows.map((r: Row) => ({
    thread: threadRow(r, db.kind),
    agent: r.a__id
      ? {
          id: r.a__id as string,
          name: r.a__name as string,
          slug: r.a__slug as string,
          avatarSeed: (r.a__avatar_seed ?? null) as string | null,
          deletedAt: tsN.dec(r.a__deleted_at, db.kind),
        }
      : null,
    automation: r.au__id
      ? {
          id: r.au__id as string,
          name: r.au__name as string,
          enabled: bool.dec(r.au__enabled, db.kind),
          deletedAt: tsN.dec(r.au__deleted_at, db.kind),
        }
      : null,
  }));
}

// ── The transcript ─────────────────────────────────────────────────────────

/**
 * A page of the thread's transcript, newest backwards from `before` (exclusive; omit for the
 * newest page). Items hidden by `/clear` (`seq < cleared_before`) are skipped unless
 * `includeCleared`. One indexed query picks the page; rows are then loaded by primary key.
 */
export async function pageThread(
  db: Db,
  threadId: string,
  opts: { before?: number; limit?: number; includeCleared?: boolean } = {},
): Promise<ThreadPage> {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 500));
  const thread = await getThread(db, threadId);
  if (!thread) return { items: [], nextBefore: null, segments: [] };
  const floor = opts.includeCleared ? 0 : (thread.clearedBefore ?? 0);
  const before = opts.before ?? Number.MAX_SAFE_INTEGER;

  // Each branch walks its (thread_id, seq) index backwards and stops after limit + 1 rows.
  const window = await db.all<{
    kind: "message" | "run";
    id: string;
    seq: unknown;
    session_id: string;
  }>(sql`
    SELECT * FROM (
      SELECT 'message' AS kind, id, seq, session_id FROM messages
      WHERE thread_id = ${threadId} AND seq < ${before} AND seq >= ${floor}
      ORDER BY seq DESC LIMIT ${limit + 1}
    ) m
    UNION ALL
    SELECT * FROM (
      SELECT 'run' AS kind, id, seq, session_id FROM runs
      WHERE thread_id = ${threadId} AND seq < ${before} AND seq >= ${floor}
      ORDER BY seq DESC LIMIT ${limit + 1}
    ) r
    ORDER BY seq DESC
    LIMIT ${limit + 1}`);

  const picked = window.slice(0, limit);
  const hasMore = window.length > limit;
  const messageIds = picked.filter((r) => r.kind === "message").map((r) => r.id);
  const runIds = picked.filter((r) => r.kind === "run").map((r) => r.id);
  const sessionIds = [...new Set(picked.map((r) => r.session_id))];

  // One client runs one query at a time: sequential, never Promise.all over `db`.
  const messageRows = messageIds.length
    ? await db.all(sql`SELECT * FROM messages WHERE id IN ${sql.in(messageIds)}`)
    : [];
  const runRows = runIds.length
    ? await db.all(sql`SELECT * FROM runs WHERE id IN ${sql.in(runIds)}`)
    : [];
  const segmentRows = sessionIds.length
    ? await db.all(sql`SELECT * FROM sessions WHERE id IN ${sql.in(sessionIds)}`)
    : [];
  const byMessage = new Map(messageRows.map((r) => messageRow(r, db.kind)).map((m) => [m.id, m]));
  const byRun = new Map(runRows.map((r) => runRow(r, db.kind)).map((r) => [r.id, r]));

  const items: ThreadItem[] = [];
  for (const r of [...picked].reverse()) {
    const seq = Number(r.seq);
    if (r.kind === "message") {
      const message = byMessage.get(r.id);
      if (message) items.push({ kind: "message", seq, sessionId: r.session_id, message });
    } else {
      const run = byRun.get(r.id);
      if (run) items.push({ kind: "run", seq, sessionId: r.session_id, run });
    }
  }
  const segments = segmentRows
    .map((r) => sessionRow(r, db.kind))
    .sort((a, b) => (a.segmentIndex ?? 0) - (b.segmentIndex ?? 0));
  return { items, nextBefore: hasMore && items[0] ? items[0].seq : null, segments };
}

// ── Segments ───────────────────────────────────────────────────────────────

/** The thread's segment with this index, or null. */
export async function getSegment(
  db: Db,
  threadId: string,
  segmentIndex: number,
): Promise<Session | null> {
  const row = await db.one(sql`
    SELECT * FROM sessions WHERE thread_id = ${threadId} AND segment_index = ${segmentIndex}`);
  return row ? sessionRow(row, db.kind) : null;
}

/** The open segment, or null before the first message. */
export async function getCurrentSegment(db: Db, threadId: string): Promise<Session | null> {
  const row = await db.one(sql`
    SELECT s.* FROM threads t JOIN sessions s ON s.id = t.current_session_id
    WHERE t.id = ${threadId}`);
  return row ? sessionRow(row, db.kind) : null;
}

/**
 * Ends the current segment (if any) and opens the next one: `segment_index` is allocated from
 * `segment_count`, and for `clear` the thread's `cleared_before` moves to a fresh transcript seq,
 * which hides every earlier item. The new session takes the agent (or automation) and title of
 * the thread. Null when the thread does not exist.
 *
 * Messages still `queued` in the ended segment follow the thread into the new one (they take a
 * fresh transcript seq, in their order, so they show below the divider and survive `/clear`).
 * Given a space, it all runs in one transaction; given a handle, open one to make the move
 * atomic with the segment change.
 *
 * Uncommitted work in the old segment's checkout is the engine's to resolve first
 * (direction 2: the owner commits or discards).
 */
export async function startSegment(
  db: Db,
  threadId: string,
  start: SegmentStart,
): Promise<Session | null> {
  const opened = await insertSegment(db, threadId, start, false);
  return opened ? openedSegment(db, opened, start) : null;
}

/**
 * The workspace of a new segment: the one asked for, else the previous segment's, else the
 * agent's default (a routine has none).
 */
async function segmentWorkspace(
  db: Db,
  thread: Thread,
  workspaceId: string | null | undefined,
): Promise<string | null> {
  if (workspaceId !== undefined) return workspaceId;
  const previous = thread.currentSessionId;
  const row = previous
    ? await db.one<{ w: string | null }>(
        sql`SELECT workspace_id AS w FROM sessions WHERE id = ${previous}`,
      )
    : thread.agentId
      ? await db.one<{ w: string | null }>(
          sql`SELECT default_workspace_id AS w FROM agents WHERE id = ${thread.agentId}`,
        )
      : undefined;
  return row?.w ?? null;
}

/**
 * Inserts the session of segment `thread.segmentCount`. False when another caller already took
 * that index (the unique `(thread_id, segment_index)` index).
 */
async function insertSegmentSession(
  db: Db,
  thread: Thread,
  id: string,
  start: Omit<SegmentStart, "reason"> & { reason: SegmentReason | null },
  at: unknown,
): Promise<boolean> {
  const idx = thread.segmentCount;
  const workspaceId = await segmentWorkspace(db, thread, start.workspaceId);
  const agent = thread.kind === "agent";
  const inserted = await db.one(sql`
    INSERT INTO sessions (id, kind, agent_id, automation_id, title, thread_id, segment_index,
      started_reason, summary, workspace_id, harness, model, picked_by, pick_reason, origin_kind,
      last_activity_at, created_at, updated_at)
    VALUES (${id}, ${agent ? "chat" : "routine"}, ${thread.agentId}, ${thread.automationId},
      ${thread.title}, ${thread.id}, ${idx}, ${start.reason ?? (idx === 0 ? "first" : "new")},
      ${start.summary ?? null}, ${workspaceId}, ${start.harness ?? null}, ${start.model ?? null},
      ${start.pickedBy ?? null}, ${start.pickReason ?? null}, ${agent ? "owner" : "automation"},
      ${at}, ${at}, ${at})
    ON CONFLICT (thread_id, segment_index) DO NOTHING
    RETURNING id`);
  return inserted !== undefined;
}

/** How often a segment start re-reads the thread after losing the race for an index. */
const SEGMENT_ATTEMPTS = 200;

/**
 * Opens a segment. The unique `(thread_id, segment_index)` index decides concurrent callers:
 * each reads the thread, inserts the session at `segment_count`, and a caller whose insert
 * conflicts lost the index to another one and starts over from a fresh read. The winner then
 * moves the thread forward (compare-and-set on `segment_count`) and ends the previous segment.
 * With `onlyIfNone` it opens one only while the thread has no current segment: a caller that
 * lost the race reads the winner's segment as current and opens nothing.
 * `reason: null` means `first` for a thread that never had a segment, else `new`.
 */
async function insertSegment(
  db: Db,
  threadId: string,
  start: Omit<SegmentStart, "reason"> & { reason: SegmentReason | null },
  onlyIfNone: boolean,
): Promise<{ id: string; previous: string | null } | null> {
  for (let attempt = 0; attempt < SEGMENT_ATTEMPTS; attempt++) {
    const thread = await getThread(db, threadId);
    if (!thread) return null;
    const previous = thread.currentSessionId;
    if (onlyIfNone && previous !== null) return null;
    const idx = thread.segmentCount;

    const id = randomUUID();
    const at = stamp(db.kind);
    if (!(await insertSegmentSession(db, thread, id, start, at))) {
      // Another caller took this index; let it finish moving the thread forward.
      await new Promise((resolve) => setImmediate(resolve));
      continue;
    }

    const cleared = start.reason === "clear" ? sql`${await nextSeq(db)}` : sql`cleared_before`;
    const moved = await db.run(sql`
      UPDATE threads SET segment_count = ${idx + 1}, current_session_id = ${id},
        cleared_before = ${cleared}, last_activity_at = ${at}, updated_at = ${at}
      WHERE id = ${threadId} AND segment_count = ${idx}`);
    if (moved.changes !== 1) throw new Error(`thread ${threadId}: segment ${idx} raced`);
    if (previous !== null) {
      await db.run(sql`
        UPDATE sessions SET ended_at = ${at}, updated_at = ${at}
        WHERE id = ${previous} AND ended_at IS NULL`);
    }
    return { id, previous };
  }
  throw new Error(`thread ${threadId}: could not allocate a segment index`);
}

/** Moves what was still queued in the previous segment into the new one, then reads the new one. */
async function openedSegment(
  db: Db,
  opened: { id: string; previous: string | null },
  start: Pick<SegmentStart, "compactionCard"> = {},
): Promise<Session | null> {
  if (start.compactionCard) {
    await appendMessage(db, {
      sessionId: opened.id,
      author: { kind: "system", ref: null },
      text: "",
      card: start.compactionCard,
      silent: true,
    });
  }
  if (opened.previous) await moveQueuedMessages(db, opened.previous, opened.id);
  const row = await db.one(sql`SELECT * FROM sessions WHERE id = ${opened.id}`);
  return row ? sessionRow(row, db.kind) : null;
}

/**
 * Moves the messages still `queued` in one session to another, oldest first, each with a fresh
 * transcript seq (so a thread shows them after the new segment's divider). Returns the moved
 * messages in their new order. `startSegment` calls it; call it yourself only for sessions
 * outside a thread.
 */
export async function moveQueuedMessages(
  db: Db,
  fromSessionId: string,
  toSessionId: string,
): Promise<Message[]> {
  const waiting = await db.all<{ id: string }>(sql`
    SELECT id FROM messages WHERE session_id = ${fromSessionId} AND status = 'queued' ORDER BY seq`);
  const moved: Message[] = [];
  for (const { id } of waiting) {
    const seq = await nextSeq(db);
    const row = await db.one(sql`
      UPDATE messages SET session_id = ${toSessionId},
        thread_id = (SELECT thread_id FROM sessions WHERE id = ${toSessionId}),
        seq = ${seq}, updated_at = ${stamp(db.kind)}
      WHERE id = ${id} AND status = 'queued'
      RETURNING *`);
    if (row) moved.push(messageRow(row, db.kind));
  }
  return moved;
}

/**
 * The open segment, or a `first` one opened now. Safe under concurrency: callers that race on a
 * thread with no open segment all get the same one (see `insertSegment`).
 */
export async function ensureCurrentSegment(
  db: Db,
  threadId: string,
  start: Omit<SegmentStart, "reason"> = {},
): Promise<Session> {
  const current = await getCurrentSegment(db, threadId);
  if (current) return current;
  const opened = await insertSegment(db, threadId, { ...start, reason: null }, true);
  if (opened) {
    const session = await openedSegment(db, opened);
    if (session) return session;
  }
  // Another caller opened it first, or the thread does not exist.
  const now = await getCurrentSegment(db, threadId);
  if (now) return now;
  one(await db.all(sql`SELECT id FROM threads WHERE id = ${threadId}`), `thread ${threadId}`);
  throw new Error(`thread ${threadId}: could not start a segment`);
}

/** `/new`: a fresh segment; earlier messages stay visible above a divider. */
export function newSegment(
  db: Db,
  threadId: string,
  start: Omit<SegmentStart, "reason"> = {},
): Promise<Session | null> {
  return startSegment(db, threadId, { ...start, reason: "new" });
}

/** `/clear`: a fresh segment, and everything earlier is hidden (kept in the database). */
export function clearThread(
  db: Db,
  threadId: string,
  start: Omit<SegmentStart, "reason"> = {},
): Promise<Session | null> {
  return startSegment(db, threadId, { ...start, reason: "clear" });
}

// ── Read state, presence, preview ──────────────────────────────────────────

/** The owner opened the thread: unread to zero. */
export function markThreadRead(db: Db, threadId: string): Promise<Thread | null> {
  const at = stamp(db.kind);
  return oneThread(
    db,
    sql`UPDATE threads SET unread_count = 0, last_read_at = ${at}, updated_at = ${at}
    WHERE id = ${threadId} RETURNING *`,
  );
}

/** Presence in the chat list: `working` while a run is active, `waiting` on an approval. */
export async function setThreadState(db: Db, threadId: string, state: ThreadState): Promise<void> {
  await db.run(
    sql`UPDATE threads SET state = ${state}, updated_at = ${stamp(db.kind)} WHERE id = ${threadId}`,
  );
}

/**
 * Activity that is not a message row, e.g. a run's final text: updates the preview and time
 * and, when `unread`, adds one to the unread count. `appendMessage` does this by itself.
 */
export async function recordThreadActivity(
  db: Db,
  threadId: string,
  a: { preview?: string; unread?: boolean; state?: ThreadState },
): Promise<void> {
  const at = stamp(db.kind);
  const set: Sql[] = [];
  if (a.preview !== undefined)
    set.push(sql`last_message_preview = ${preview(a.preview)}, last_message_at = ${at}`);
  if (a.unread) set.push(sql`unread_count = unread_count + 1`);
  if (a.state) set.push(sql`state = ${a.state}`);
  set.push(sql`last_activity_at = ${at}, updated_at = ${at}`);
  await db.run(sql`UPDATE threads SET ${sql.join(set)} WHERE id = ${threadId}`);
}

export async function setThreadTitle(db: Db, threadId: string, title: string): Promise<void> {
  await db.run(
    sql`UPDATE threads SET title = ${title}, updated_at = ${stamp(db.kind)} WHERE id = ${threadId}`,
  );
}

export function setThreadArchived(
  db: Db,
  threadId: string,
  archived: boolean,
): Promise<Thread | null> {
  const at = stamp(db.kind);
  return oneThread(
    db,
    sql`UPDATE threads SET archived_at = ${archived ? at : null}, updated_at = ${at}
    WHERE id = ${threadId} RETURNING *`,
  );
}

// ── Delete ─────────────────────────────────────────────────────────────────

/**
 * The chat and every chat started under it by a lead's `spawn` (`parent_thread_id`), at any
 * depth, parents before their children. Empty when the chat does not exist.
 */
export async function listChatTree(db: Db, threadId: string): Promise<Thread[]> {
  const root = await getThread(db, threadId);
  if (!root) return [];
  const tree = [root];
  for (let i = 0; i < tree.length; i++) {
    const rows = await db.all(sql`
      SELECT * FROM threads WHERE parent_thread_id = ${tree[i]!.id} ORDER BY created_at, id`);
    tree.push(...rows.map((r) => threadRow(r, db.kind)));
  }
  return tree;
}

/**
 * Every session of these chats: their segments, and the helper sessions delegation started under
 * them (no thread of their own; `root_session_id` names the segment they work for).
 */
export async function listChatSessions(db: Db, threadIds: string[]): Promise<Session[]> {
  if (threadIds.length === 0) return [];
  const rows = await db.all(sql`
    SELECT * FROM sessions WHERE thread_id IN ${sql.in(threadIds)}
      OR root_session_id IN (SELECT id FROM sessions WHERE thread_id IN ${sql.in(threadIds)})
    ORDER BY created_at, id`);
  return rows.map((r) => sessionRow(r, db.kind));
}

/** The id of a queued or running run of these sessions, or null. */
export async function activeRunOfSessions(db: Db, sessionIds: string[]): Promise<string | null> {
  if (sessionIds.length === 0) return null;
  const row = await db.one<{ id: string }>(sql`
    SELECT id FROM runs
    WHERE session_id IN ${sql.in(sessionIds)} AND status IN ${sql.in([...ACTIVE_RUN_STATES])}
    LIMIT 1`);
  return row?.id ?? null;
}

/** How many `children` rows of these chats are not closed. */
export async function countOpenChildrenOf(db: Db, threadIds: string[]): Promise<number> {
  if (threadIds.length === 0) return 0;
  const row = await db.one<{ n: unknown }>(sql`
    SELECT count(*) AS n FROM children
    WHERE parent_thread_id IN ${sql.in(threadIds)} AND closed_at IS NULL`);
  return num(row?.n ?? 0);
}

/** What `deleteChats` removed that has files on disk: the folders of the sessions, the run ids. */
export interface DeletedChats {
  /** The extra-folder checkouts of the sessions (`session_workspaces`), read before the delete. */
  folders: SessionWorkspace[];
  runIds: string[];
}

/**
 * Deletes chats with everything that hangs on them. `tree` is `listChatTree`'s answer (parents
 * first) and `sessions` `listChatSessions`'s. Several statements: call it inside a transaction.
 *
 * - The cost of every run goes into `spend` (kind `deleted_chat`, the run's agent and time), so
 *   the week's spend and the budget caps still count it once its run row is gone.
 * - Approvals of the sessions and runs are deleted (they would only lose their links).
 * - Helper sessions (no thread) are deleted; with them their runs and messages.
 * - The chats are deleted children first, which cascades to their segments, messages, runs, run
 *   events and egress, folders, work, channel bindings, `children` and review items, and the
 *   chats' proposals. Rows elsewhere that only point at them lose the link (`SET NULL`): a run of
 *   another chat that this one asked for, a published page, an automation node.
 */
export async function deleteChats(
  db: Db,
  tree: Thread[],
  sessions: Session[],
): Promise<DeletedChats> {
  const threadIds = tree.map((t) => t.id);
  const removed = await settleBeforeDelete(
    db,
    sessions.map((s) => s.id),
    threadIds,
    `chat:${threadIds[0] ?? ""}`,
  );
  const helpers = sessions.filter((s) => s.threadId === null).map((s) => s.id);
  await db.run(sql`DELETE FROM sessions WHERE id IN ${sql.in(helpers)}`);
  await db.run(sql`UPDATE threads SET current_session_id = NULL WHERE id IN ${sql.in(threadIds)}`);
  for (const t of [...tree].reverse()) await db.run(sql`DELETE FROM threads WHERE id = ${t.id}`);
  return removed;
}

/**
 * Deletes sessions outside any thread (a call and the sessions handed off from it,
 * `listSessionTree`'s answer) with what hangs on them, as `deleteChats` does for a chat: run
 * costs go into `spend` (kind `deleted_chat`, ref `ref`), approvals are deleted, and the sessions
 * go with their messages, runs, run events, folders and work. Call it inside a transaction.
 */
export async function deleteSessionTree(
  db: Db,
  sessions: Session[],
  ref: string,
): Promise<DeletedChats> {
  const ids = sessions.map((s) => s.id);
  const removed = await settleBeforeDelete(db, ids, [], ref);
  await db.run(sql`DELETE FROM sessions WHERE id IN ${sql.in(ids)}`);
  return removed;
}

/**
 * What both deletes do first: reads the sessions' extra folders and runs (of the sessions, or of
 * the chats), charges each run's cost to `spend` under `ref`, and deletes the approvals of the
 * sessions and runs.
 */
async function settleBeforeDelete(
  db: Db,
  sessionIds: string[],
  threadIds: string[],
  ref: string,
): Promise<DeletedChats> {
  const folders = (
    await db.all(sql`SELECT * FROM session_workspaces WHERE session_id IN ${sql.in(sessionIds)}`)
  ).map((r) => sessionWorkspaceRow(r, db.kind));
  const runs = await db.all<Record<string, unknown>>(sql`
    SELECT id, agent_id, cost_microusd + tool_cost_microusd AS cost, cost_estimated, created_at
    FROM runs WHERE session_id IN ${sql.in(sessionIds)} OR thread_id IN ${sql.in(threadIds)}`);
  for (const r of runs) {
    const cost = num(r.cost);
    if (cost <= 0) continue;
    await db.run(sql`
      INSERT INTO spend (id, kind, ref, agent_id, microusd, estimated, created_at)
      VALUES (${newId()}, 'deleted_chat', ${ref}, ${r.agent_id ?? null}, ${cost},
        ${bool.enc(bool.dec(r.cost_estimated, db.kind), db.kind)},
        ${ts.enc(ts.dec(r.created_at, db.kind), db.kind)})`);
  }
  const runIds = runs.map((r) => r.id as string);
  await db.run(sql`
    DELETE FROM approvals
    WHERE session_id IN ${sql.in(sessionIds)} OR run_id IN ${sql.in(runIds)}`);
  return { folders, runIds };
}

/** Kept so nothing else breaks: the same function under the old name. */
export const getOrCreateAgentThread = getOrCreateDefaultThread;
/** The agent's default chat, or null. (An agent has many chats; this is the default one.) */
export const getThreadByAgent = getDefaultThread;
