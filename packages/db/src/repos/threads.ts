import { randomUUID } from "node:crypto";

import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import {
  agents,
  automations,
  channelBindings,
  messages,
  runs,
  sessions,
  threads,
} from "../schema/tenant.js";
import type { PickedBy, SegmentReason, ThreadOrigin, ThreadState } from "../schema/tenant.js";
import type { ChannelBinding } from "./channels.js";
import type { Message } from "./messages.js";
import type { Run } from "./runs.js";
import type { Session } from "./sessions.js";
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

export type Thread = typeof threads.$inferSelect;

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
}

// ── Get or create ──────────────────────────────────────────────────────────

/** The agent's default chat, or null. */
export async function getDefaultThread(db: TenantDb, agentId: string): Promise<Thread | null> {
  const [row] = await db
    .select()
    .from(threads)
    .where(and(eq(threads.agentId, agentId), eq(threads.isDefault, true)));
  return row ?? null;
}

/**
 * The agent's default chat, created on first use. Safe under concurrency: the partial unique
 * index `threads_default_uq` lets exactly one insert win; the others read it.
 */
export async function getOrCreateDefaultThread(
  db: TenantDb,
  agentId: string,
  opts: { title?: string } = {},
): Promise<Thread> {
  const existing = await getDefaultThread(db, agentId);
  if (existing) return existing;
  const title =
    opts.title ??
    one(
      await db.select({ name: agents.name }).from(agents).where(eq(agents.id, agentId)),
      `agent ${agentId}`,
    ).name;
  await db
    .insert(threads)
    .values({ kind: "agent", agentId, title, isDefault: true, origin: "owner" })
    .onConflictDoNothing();
  return one(
    await db
      .select()
      .from(threads)
      .where(and(eq(threads.agentId, agentId), eq(threads.isDefault, true))),
    "agent default thread",
  );
}

/** Kept so nothing else breaks: the same function under the old name. */
export const getOrCreateAgentThread = getOrCreateDefaultThread;

/**
 * A chat of the agent that is not the default one. `origin: "child"` needs `parentThreadId`,
 * `origin: "channel"` needs `originKey` (check constraints). A second chat with a taken channel
 * key is a unique violation (`threads_origin_key_uq`).
 */
export async function createThread(
  db: TenantDb,
  input: {
    agentId: string;
    title?: string;
    origin: ThreadOrigin;
    originKey?: string | null;
    parentThreadId?: string | null;
  },
): Promise<Thread> {
  return one(
    await db
      .insert(threads)
      .values({
        kind: "agent",
        agentId: input.agentId,
        title: input.title ?? "",
        isDefault: false,
        origin: input.origin,
        originKey: input.originKey ?? null,
        parentThreadId: input.parentThreadId ?? null,
      })
      .returning(),
    "insert threads",
  );
}

/** The chat a channel conversation made (`<channelId>:<conversationKey>`), or null. */
export async function getThreadByOriginKey(
  db: TenantDb,
  originKey: string,
): Promise<Thread | null> {
  const [row] = await db
    .select()
    .from(threads)
    .where(and(eq(threads.origin, "channel"), eq(threads.originKey, originKey)));
  return row ?? null;
}

/**
 * One agent's chats, newest activity first (keyset: pass the last row's `{ lastActivityAt, id }`
 * as `before`). `archived: false` (default) lists live chats, `true` only archived ones.
 * `children: false` (default) leaves out child chats, `true` lists them too.
 */
export async function listAgentThreads(
  db: TenantDb,
  agentId: string,
  o: {
    archived?: boolean;
    children?: boolean;
    before?: { lastActivityAt: Date; id: string };
    limit?: number;
  } = {},
): Promise<Thread[]> {
  return db
    .select()
    .from(threads)
    .where(
      and(
        eq(threads.agentId, agentId),
        o.archived ? isNotNull(threads.archivedAt) : isNull(threads.archivedAt),
        o.children ? undefined : ne(threads.origin, "child"),
        o.before
          ? or(
              lt(threads.lastActivityAt, o.before.lastActivityAt),
              and(eq(threads.lastActivityAt, o.before.lastActivityAt), lt(threads.id, o.before.id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(threads.lastActivityAt), desc(threads.id))
    .limit(Math.max(1, Math.min(o.limit ?? 30, 500)));
}

/** Chats of the agent that are not default, not archived and not children. */
export async function countOtherThreads(db: TenantDb, agentId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(threads)
    .where(
      and(
        eq(threads.agentId, agentId),
        eq(threads.isDefault, false),
        isNull(threads.archivedAt),
        ne(threads.origin, "child"),
      ),
    );
  return row?.n ?? 0;
}

/** Archives every chat of the agent that is not archived yet. Returns how many. */
export async function archiveAgentThreads(db: TenantDb, agentId: string): Promise<number> {
  const rows = await db
    .update(threads)
    .set({ archivedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(threads.agentId, agentId), isNull(threads.archivedAt)))
    .returning({ id: threads.id });
  return rows.length;
}

/** The newest channel binding of any segment of the chat, by `created_at`. */
export async function latestChannelBindingOfThread(
  db: TenantDb,
  threadId: string,
): Promise<ChannelBinding | null> {
  const [row] = await db
    .select({ binding: channelBindings })
    .from(channelBindings)
    .innerJoin(sessions, eq(sessions.id, channelBindings.sessionId))
    .where(eq(sessions.threadId, threadId))
    .orderBy(desc(channelBindings.createdAt), desc(channelBindings.updatedAt))
    .limit(1);
  return row?.binding ?? null;
}

/** The routine's thread (AUTO-14), created on first use. */
export async function getOrCreateRoutineThread(
  db: TenantDb,
  automationId: string,
  opts: { title?: string } = {},
): Promise<Thread> {
  const existing = await getThreadByAutomation(db, automationId);
  if (existing) return existing;
  const title =
    opts.title ??
    one(
      await db
        .select({ name: automations.name })
        .from(automations)
        .where(eq(automations.id, automationId)),
      `automation ${automationId}`,
    ).name;
  await db.insert(threads).values({ kind: "routine", automationId, title }).onConflictDoNothing();
  return one(
    await db.select().from(threads).where(eq(threads.automationId, automationId)),
    "routine thread",
  );
}

export async function getThread(db: TenantDb, id: string): Promise<Thread | null> {
  const [row] = await db.select().from(threads).where(eq(threads.id, id));
  return row ?? null;
}

/** The agent's default chat, or null. (An agent has many chats; this is the default one.) */
export function getThreadByAgent(db: TenantDb, agentId: string): Promise<Thread | null> {
  return getDefaultThread(db, agentId);
}

export async function getThreadByAutomation(
  db: TenantDb,
  automationId: string,
): Promise<Thread | null> {
  const [row] = await db.select().from(threads).where(eq(threads.automationId, automationId));
  return row ?? null;
}

// ── The chat list ──────────────────────────────────────────────────────────

/** How many chats besides the default one the sidebar shows per agent. */
export const SIDEBAR_OTHER_CHATS = 5;

/**
 * The sidebar list, most recent activity first, with the agent or automation each thread talks
 * to: per agent the default chat and the `SIDEBAR_OTHER_CHATS` newest other chats that are not
 * archived and not children, then the routine threads, as before. `all: true` lists every
 * thread (recovery needs every one). Keyset paging: pass the last row's `{ lastActivityAt, id }`
 * as `after`.
 */
export async function listThreads(
  db: TenantDb,
  opts: {
    limit?: number;
    after?: { lastActivityAt: Date; id: string };
    includeArchived?: boolean;
    all?: boolean;
  } = {},
): Promise<ThreadListItem[]> {
  const sidebar = opts.all
    ? undefined
    : or(
        eq(threads.kind, "routine"),
        eq(threads.isDefault, true),
        sql`${threads.id} in (
          select ranked.id from (
            select o.id, row_number() over (
              partition by o.agent_id order by o.last_activity_at desc, o.id desc
            ) as rn
            from threads o
            where o.kind = 'agent' and not o.is_default and o.origin <> 'child'
              and o.archived_at is null
          ) ranked
          where ranked.rn <= ${SIDEBAR_OTHER_CHATS}
        )`,
      );
  const rows = await db
    .select({
      thread: threads,
      agent: {
        id: agents.id,
        name: agents.name,
        slug: agents.slug,
        avatarSeed: agents.avatarSeed,
        deletedAt: agents.deletedAt,
      },
      automation: {
        id: automations.id,
        name: automations.name,
        enabled: automations.enabled,
        deletedAt: automations.deletedAt,
      },
    })
    .from(threads)
    .leftJoin(agents, eq(agents.id, threads.agentId))
    .leftJoin(automations, eq(automations.id, threads.automationId))
    .where(
      and(
        opts.includeArchived ? undefined : isNull(threads.archivedAt),
        sidebar,
        opts.after
          ? or(
              lt(threads.lastActivityAt, opts.after.lastActivityAt),
              and(
                eq(threads.lastActivityAt, opts.after.lastActivityAt),
                lt(threads.id, opts.after.id),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(desc(threads.lastActivityAt), desc(threads.id))
    .limit(opts.limit ?? 100);
  return rows.map((r) => ({
    thread: r.thread,
    agent: r.agent?.id ? r.agent : null,
    automation: r.automation?.id ? r.automation : null,
  }));
}

// ── The transcript ─────────────────────────────────────────────────────────

/**
 * A page of the thread's transcript, newest backwards from `before` (exclusive; omit for the
 * newest page). Items hidden by `/clear` (`seq < cleared_before`) are skipped unless
 * `includeCleared`. One indexed query picks the page; rows are then loaded by primary key.
 */
export async function pageThread(
  db: TenantDb,
  threadId: string,
  opts: { before?: number; limit?: number; includeCleared?: boolean } = {},
): Promise<ThreadPage> {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 500));
  const thread = await getThread(db, threadId);
  if (!thread) return { items: [], nextBefore: null, segments: [] };
  const floor = opts.includeCleared ? 0 : (thread.clearedBefore ?? 0);
  const before = opts.before ?? Number.MAX_SAFE_INTEGER;

  // Each branch walks its (thread_id, seq) index backwards and stops after limit + 1 rows.
  const window = await db.execute<{
    kind: "message" | "run";
    id: string;
    seq: string;
    session_id: string;
  }>(sql`
    (select 'message' as kind, id, seq, session_id from messages
       where thread_id = ${threadId} and seq < ${before} and seq >= ${floor}
       order by seq desc limit ${limit + 1})
    union all
    (select 'run' as kind, id, seq, session_id from runs
       where thread_id = ${threadId} and seq < ${before} and seq >= ${floor}
       order by seq desc limit ${limit + 1})
    order by seq desc
    limit ${limit + 1}`);

  const picked = window.rows.slice(0, limit);
  const hasMore = window.rows.length > limit;
  const messageIds = picked.filter((r) => r.kind === "message").map((r) => r.id);
  const runIds = picked.filter((r) => r.kind === "run").map((r) => r.id);
  const sessionIds = [...new Set(picked.map((r) => r.session_id))];

  // One client runs one query at a time: sequential, never Promise.all over `db`.
  const messageRows = messageIds.length
    ? await db.select().from(messages).where(inArray(messages.id, messageIds))
    : [];
  const runRows = runIds.length ? await db.select().from(runs).where(inArray(runs.id, runIds)) : [];
  const segmentRows = sessionIds.length
    ? await db.select().from(sessions).where(inArray(sessions.id, sessionIds))
    : [];
  const byMessage = new Map(messageRows.map((m) => [m.id, m]));
  const byRun = new Map(runRows.map((r) => [r.id, r]));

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
  const segments = segmentRows.sort((a, b) => (a.segmentIndex ?? 0) - (b.segmentIndex ?? 0));
  return { items, nextBefore: hasMore && items[0] ? items[0].seq : null, segments };
}

// ── Segments ───────────────────────────────────────────────────────────────

/** The open segment, or null before the first message. */
/** The thread's segment with this index, or null. */
export async function getSegment(
  db: TenantDb,
  threadId: string,
  segmentIndex: number,
): Promise<Session | null> {
  const [row] = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.threadId, threadId), eq(sessions.segmentIndex, segmentIndex)));
  return row ?? null;
}

export async function getCurrentSegment(db: TenantDb, threadId: string): Promise<Session | null> {
  const [row] = await db
    .select({ session: sessions })
    .from(threads)
    .innerJoin(sessions, eq(sessions.id, threads.currentSessionId))
    .where(eq(threads.id, threadId));
  return row?.session ?? null;
}

/**
 * Ends the current segment (if any) and opens the next one, in ONE statement: the thread
 * row is locked by the update, `segment_index` is allocated from `segment_count`, and for
 * `clear` the thread's `cleared_before` moves to a fresh transcript seq, which hides every
 * earlier item. The new session takes the agent (or automation) and title of the thread.
 * Null when the thread does not exist.
 *
 * Messages still `queued` in the ended segment follow the thread into the new one (they take a
 * fresh transcript seq, in their order, so they show below the divider and survive `/clear`).
 * Call inside `withTenantDbTx` to make that move atomic with the segment change.
 *
 * Uncommitted work in the old segment's checkout is the engine's to resolve first
 * (direction 2: the owner commits or discards).
 */
export async function startSegment(
  db: TenantDb,
  threadId: string,
  start: SegmentStart,
): Promise<Session | null> {
  const opened = await insertSegment(db, threadId, start, false);
  return opened ? openedSegment(db, opened) : null;
}

/**
 * The one statement that opens a segment. With `onlyIfNone` it opens one only while the thread
 * has no current segment: the thread row lock taken by the update makes a concurrent second
 * caller re-check `current_session_id` once the first has committed, and insert nothing.
 * `reason: null` means `first` for a thread that never had a segment, else `new`.
 */
async function insertSegment(
  db: TenantDb,
  threadId: string,
  start: Omit<SegmentStart, "reason"> & { reason: SegmentReason | null },
  onlyIfNone: boolean,
): Promise<{ id: string; previous: string | null } | null> {
  const id = randomUUID();
  const hasWorkspace = start.workspaceId !== undefined;
  const res = await db.execute<{ id: string; previous: string | null }>(sql`
    with prev as (
      select current_session_id from threads where id = ${threadId}
    ),
    t as (
      update threads set
        segment_count = segment_count + 1,
        current_session_id = ${id}::uuid,
        cleared_before = case when ${start.reason}::text = 'clear' then nextval('transcript_seq') else cleared_before end,
        last_activity_at = now(),
        updated_at = now()
      where id = ${threadId} and (not ${onlyIfNone}::boolean or current_session_id is null)
      returning id, kind, agent_id, automation_id, title, segment_count - 1 as idx
    ),
    ended as (
      update sessions set ended_at = now(), updated_at = now()
      where id = (select current_session_id from prev) and ended_at is null
        and exists (select 1 from t)
      returning id
    )
    insert into sessions (
      id, kind, agent_id, automation_id, title, thread_id, segment_index, started_reason, summary,
      workspace_id, harness, model, picked_by, pick_reason, origin_kind
    )
    select
      ${id}::uuid,
      case t.kind when 'agent' then 'chat' else 'routine' end,
      t.agent_id, t.automation_id, t.title, t.id, t.idx,
      coalesce(${start.reason}::text, case when t.idx = 0 then 'first' else 'new' end),
      ${start.summary ?? null},
      case
        when ${hasWorkspace} then ${start.workspaceId ?? null}::uuid
        when p.current_session_id is not null then (select s.workspace_id from sessions s where s.id = p.current_session_id)
        else (select a.default_workspace_id from agents a where a.id = t.agent_id)
      end,
      ${start.harness ?? null}, ${start.model ?? null}, ${start.pickedBy ?? null}, ${start.pickReason ?? null},
      case t.kind when 'agent' then 'owner' else 'automation' end
    from t cross join prev p
    returning id, (select current_session_id from prev) as previous`);
  // (`ended` runs although nothing reads it: a data-modifying WITH always runs to completion.)
  const row = res.rows[0];
  return row ? { id: row.id, previous: row.previous } : null;
}

/** Moves what was still queued in the previous segment into the new one, then reads the new one. */
async function openedSegment(
  db: TenantDb,
  opened: { id: string; previous: string | null },
): Promise<Session | null> {
  if (opened.previous) await moveQueuedMessages(db, opened.previous, opened.id);
  const [row] = await db.select().from(sessions).where(eq(sessions.id, opened.id));
  return row ?? null;
}

/**
 * Moves the messages still `queued` in one session to another, oldest first, each with a fresh
 * transcript seq (so a thread shows them after the new segment's divider). Returns the moved
 * messages in their new order. `startSegment` calls it; call it yourself only for sessions
 * outside a thread.
 */
export async function moveQueuedMessages(
  db: TenantDb,
  fromSessionId: string,
  toSessionId: string,
): Promise<Message[]> {
  const waiting = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.sessionId, fromSessionId), eq(messages.status, "queued")))
    .orderBy(asc(messages.seq));
  const moved: Message[] = [];
  for (const { id } of waiting) {
    const [row] = await db
      .update(messages)
      .set({
        sessionId: toSessionId,
        threadId: sql`(select ${sessions.threadId} from ${sessions} where ${sessions.id} = ${toSessionId})`,
        seq: sql`nextval('transcript_seq')`,
        updatedAt: sql`now()`,
      })
      .where(and(eq(messages.id, id), eq(messages.status, "queued")))
      .returning();
    if (row) moved.push(row);
  }
  return moved;
}

/**
 * The open segment, or a `first` one opened now. Safe under concurrency: callers that race on a
 * thread with no open segment all get the same one (see `insertSegment`).
 */
export async function ensureCurrentSegment(
  db: TenantDb,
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
  one(await db.select().from(threads).where(eq(threads.id, threadId)), `thread ${threadId}`);
  throw new Error(`thread ${threadId}: could not start a segment`);
}

/** `/new`: a fresh segment; earlier messages stay visible above a divider. */
export function newSegment(
  db: TenantDb,
  threadId: string,
  start: Omit<SegmentStart, "reason"> = {},
): Promise<Session | null> {
  return startSegment(db, threadId, { ...start, reason: "new" });
}

/** `/clear`: a fresh segment, and everything earlier is hidden (kept in the database). */
export function clearThread(
  db: TenantDb,
  threadId: string,
  start: Omit<SegmentStart, "reason"> = {},
): Promise<Session | null> {
  return startSegment(db, threadId, { ...start, reason: "clear" });
}

// ── Read state, presence, preview ──────────────────────────────────────────

/** The owner opened the thread: unread to zero. */
export async function markThreadRead(db: TenantDb, threadId: string): Promise<Thread | null> {
  const [row] = await db
    .update(threads)
    .set({ unreadCount: 0, lastReadAt: sql`now()`, updatedAt: sql`now()` })
    .where(eq(threads.id, threadId))
    .returning();
  return row ?? null;
}

/** Presence in the chat list: `working` while a run is active, `waiting` on an approval. */
export async function setThreadState(
  db: TenantDb,
  threadId: string,
  state: ThreadState,
): Promise<void> {
  await db
    .update(threads)
    .set({ state, updatedAt: sql`now()` })
    .where(eq(threads.id, threadId));
}

/**
 * Activity that is not a message row, e.g. a run's final text: updates the preview and time
 * and, when `unread`, adds one to the unread count. `appendMessage` does this by itself.
 */
export async function recordThreadActivity(
  db: TenantDb,
  threadId: string,
  a: { preview?: string; unread?: boolean; state?: ThreadState },
): Promise<void> {
  await db
    .update(threads)
    .set({
      ...(a.preview !== undefined
        ? { lastMessagePreview: preview(a.preview), lastMessageAt: sql`now()` }
        : {}),
      ...(a.unread ? { unreadCount: sql`${threads.unreadCount} + 1` } : {}),
      ...(a.state ? { state: a.state } : {}),
      lastActivityAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(eq(threads.id, threadId));
}

export async function setThreadTitle(db: TenantDb, threadId: string, title: string): Promise<void> {
  await db
    .update(threads)
    .set({ title, updatedAt: sql`now()` })
    .where(eq(threads.id, threadId));
}

export async function setThreadArchived(
  db: TenantDb,
  threadId: string,
  archived: boolean,
): Promise<Thread | null> {
  const [row] = await db
    .update(threads)
    .set({ archivedAt: archived ? sql`now()` : null, updatedAt: sql`now()` })
    .where(eq(threads.id, threadId))
    .returning();
  return row ?? null;
}
