import { randomUUID } from "node:crypto";

import { bool, json, nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import type { ChildKind, ChildState } from "../types.js";
import { sql } from "../sql.js";
import { now, int, table, where } from "./rows.js";
import type { Thread } from "./threads.js";
import { one } from "./util.js";

/**
 * Orchestration: the children a lead chat started with `spawn`, their state, and the news
 * (`report`) waiting to be delivered to the lead. The life of a child and who moves it are the
 * engine's (`packages/engine/src/orchestration`); these functions only read and write rows.
 */

/** What a child may use: the kernel's `Grants` shape, stored as it is. */
export interface ChildGrants {
  tools: string[];
  credentials: string[] | "plugin_slots";
}

export interface Child {
  id: string;
  parentThreadId: string;
  childThreadId: string;
  kind: string;
  title: string;
  task: string;
  state: string;
  baseSha: string | null;
  grants: ChildGrants;
  spawnedByRunId: string | null;
  /** The pull request the child was started for (it may push to its branch), or null. */
  prNumber: number | null;
  lastRunId: string | null;
  report: string | null;
  reportedAt: Date | null;
  deliveredAt: Date | null;
  checks: string;
  checksSha: string | null;
  mergedSha: string | null;
  prUrl: string | null;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const T = table<Child>("children", {
  id: "id",
  parentThreadId: "parent_thread_id",
  childThreadId: "child_thread_id",
  kind: "kind",
  title: "title",
  task: "task",
  state: "state",
  baseSha: "base_sha",
  grants: ["grants", json<ChildGrants>()],
  spawnedByRunId: "spawned_by_run_id",
  prNumber: ["pr_number", nullable(int)],
  lastRunId: "last_run_id",
  report: "report",
  reportedAt: ["reported_at", nullable(ts)],
  deliveredAt: ["delivered_at", nullable(ts)],
  checks: "checks",
  checksSha: "checks_sha",
  mergedSha: "merged_sha",
  prUrl: "pr_url",
  closedAt: ["closed_at", nullable(ts)],
  createdAt: ["created_at", ts],
  updatedAt: ["updated_at", ts],
});

/** `threads` rows, for the orphan scan. The thread repository owns the table. */
const Threads = table<Thread>("threads", {
  id: "id",
  kind: "kind",
  agentId: "agent_id",
  automationId: "automation_id",
  title: "title",
  lastMessagePreview: "last_message_preview",
  lastMessageAt: ["last_message_at", nullable(ts)],
  lastActivityAt: ["last_activity_at", ts],
  unreadCount: "unread_count",
  lastReadAt: ["last_read_at", nullable(ts)],
  state: "state",
  clearedBefore: ["cleared_before", nullable(int)],
  currentSessionId: "current_session_id",
  segmentCount: "segment_count",
  archivedAt: ["archived_at", nullable(ts)],
  isDefault: ["is_default", bool],
  parentThreadId: "parent_thread_id",
  origin: "origin",
  originKey: "origin_key",
  protectedBy: "protected_by",
  createdAt: ["created_at", ts],
  updatedAt: ["updated_at", ts],
});

export interface ChildCreate {
  parentThreadId: string;
  childThreadId: string;
  kind: ChildKind;
  title: string;
  task: string;
  baseSha: string | null;
  grants: ChildGrants;
  spawnedByRunId: string | null;
  prNumber?: number | null;
}

export type ChildPatch = Partial<
  Pick<Child, "lastRunId" | "checks" | "checksSha" | "mergedSha" | "prUrl" | "baseSha" | "closedAt">
>;

export const createChild = async (db: Db, input: ChildCreate): Promise<Child> => {
  const at = now();
  const values = T.values({ id: randomUUID(), ...input, createdAt: at, updatedAt: at }, db.kind);
  return one(await T.all(db, sql`INSERT INTO ${T.ref} ${values} RETURNING *`), "insert children");
};

export const getChild = (db: Db, id: string): Promise<Child | null> =>
  T.one(db, sql`SELECT * FROM ${T.ref} WHERE id = ${id}`);

export const getChildByThread = (db: Db, childThreadId: string): Promise<Child | null> =>
  T.one(db, sql`SELECT * FROM ${T.ref} WHERE child_thread_id = ${childThreadId}`);

/** The lead's children, oldest first. `open: true` leaves out rows with `closed_at` set. */
export const listChildren = (
  db: Db,
  parentThreadId: string,
  o: { open?: boolean } = {},
): Promise<Child[]> =>
  T.all(
    db,
    sql`SELECT * FROM ${T.ref}
      ${where(sql`parent_thread_id = ${parentThreadId}`, o.open && sql`closed_at IS NULL`)}
      ORDER BY created_at ASC, id ASC`,
  );

/**
 * Rows with `closed_at` null, state other than `pr_open` and `done` (a scratch child that
 * answered), and a child chat that is not archived (deleting the child's agent archives its
 * chat). This is the number the limit of live children counts.
 */
export const countLiveChildren = async (db: Db, parentThreadId: string): Promise<number> => {
  const notLive = ["pr_open", "done"] satisfies ChildState[];
  const row = await db.one<{ n: unknown }>(
    sql`SELECT count(*) AS n FROM children c
      JOIN threads t ON t.id = c.child_thread_id
      WHERE c.parent_thread_id = ${parentThreadId}
        AND c.closed_at IS NULL
        AND c.state NOT IN ${sql.in(notLive)}
        AND t.archived_at IS NULL`,
  );
  return int.dec(row?.n ?? 0, db.kind);
};

/**
 * Sets the state, and any of the other columns in `patch`. With `from`, the update happens only
 * when the current state is one of `from`; null is returned when it did not happen (or the row
 * does not exist).
 */
export const setChildState = async (
  db: Db,
  id: string,
  to: ChildState,
  o: { from?: readonly ChildState[]; patch?: ChildPatch } = {},
): Promise<Child | null> => {
  if (o.from && o.from.length === 0) return null;
  const set = T.set({ ...o.patch, state: to, updatedAt: now() }, db.kind);
  return T.one(
    db,
    sql`UPDATE ${T.ref} SET ${sql.join(set)}
      ${where(sql`id = ${id}`, o.from && sql`state IN ${sql.in([...o.from])}`)}
      RETURNING *`,
  );
};

/**
 * Stores news for the lead: `report = text`, or with `append` the old undelivered report, two
 * newlines and `text` (a delivered report is replaced, not appended to). Sets
 * `reported_at = now()` and `delivered_at = null`. Throws when the row does not exist.
 */
export const storeChildReport = async (
  db: Db,
  id: string,
  text: string,
  o: { append?: boolean } = {},
): Promise<Child> => {
  // Read, then compare-and-set on what was read: a concurrent report or delivery in between
  // makes the write miss, and it reads again.
  for (let attempt = 0; attempt < 10; attempt++) {
    const cur = await getChild(db, id);
    if (!cur) throw new Error(`child ${id}: statement returned no row`);
    const undelivered = cur.report !== null && cur.reportedAt !== null && cur.deliveredAt === null;
    const report = o.append && undelivered ? `${cur.report}\n\n${text}` : text;
    // Always later than the previous report, so a report stored after a reader saw the row
    // never compares equal in `markChildrenDelivered`.
    const at = now();
    const prev = cur.reportedAt?.getTime() ?? -Infinity;
    const reportedAt = at.getTime() > prev ? at : new Date(prev + 1);
    const set = T.set({ report, reportedAt, deliveredAt: null, updatedAt: at }, db.kind);
    const row = await T.one(
      db,
      sql`UPDATE ${T.ref} SET ${sql.join(set)}
        WHERE id = ${id}
          AND ${cur.reportedAt ? sql`reported_at = ${ts.enc(cur.reportedAt, db.kind)}` : sql`reported_at IS NULL`}
          AND ${cur.deliveredAt ? sql`delivered_at = ${ts.enc(cur.deliveredAt, db.kind)}` : sql`delivered_at IS NULL`}
        RETURNING *`,
    );
    if (row) return row;
  }
  throw new Error(`child ${id}: report kept changing under the write`);
};

/** Rows with `reported_at` set and `delivered_at` null, oldest report first. Without a lead: of every lead. */
export const listUndeliveredChildren = (db: Db, parentThreadId?: string): Promise<Child[]> =>
  T.all(
    db,
    sql`SELECT * FROM ${T.ref}
      ${where(
        parentThreadId ? sql`parent_thread_id = ${parentThreadId}` : undefined,
        sql`reported_at IS NOT NULL`,
        sql`delivered_at IS NULL`,
      )}
      ORDER BY reported_at ASC, id ASC`,
  );

/**
 * `delivered_at = now()` only for rows whose `reported_at` still equals the value given. A report
 * or note stored after the caller read the row has a newer `reported_at` and stays undelivered.
 * Returns the ids that were marked.
 */
export const markChildrenDelivered = async (
  db: Db,
  rows: { id: string; reportedAt: Date }[],
): Promise<string[]> => {
  const marked: string[] = [];
  // One statement per row: the compare is on the exact timestamp the caller read.
  for (const r of rows) {
    const at = now();
    const done = await db.one<{ id: string }>(
      sql`UPDATE ${T.ref} SET ${sql.join(T.set({ deliveredAt: at, updatedAt: at }, db.kind))}
        WHERE id = ${r.id}
          AND reported_at = ${ts.enc(r.reportedAt, db.kind)}
          AND delivered_at IS NULL
        RETURNING id`,
    );
    if (done) marked.push(done.id);
  }
  return marked;
};

/** Chats with origin `child`, not archived, that no `children` row points at (a crash inside spawn). */
export const listOrphanChildThreads = (db: Db): Promise<Thread[]> =>
  Threads.all(
    db,
    sql`SELECT t.* FROM threads t
      LEFT JOIN children c ON c.child_thread_id = t.id
      WHERE t.origin = ${"child"} AND t.archived_at IS NULL AND c.id IS NULL
      ORDER BY t.created_at ASC`,
  );

/** Every child in one of these states, oldest first. For start-up. */
export const listChildrenInStates = async (
  db: Db,
  states: readonly ChildState[],
): Promise<Child[]> => {
  if (states.length === 0) return [];
  return T.all(
    db,
    sql`SELECT * FROM ${T.ref} WHERE state IN ${sql.in([...states])}
      ORDER BY created_at ASC, id ASC`,
  );
};

/** Distinct `parent_thread_id` of all rows. For start-up. */
export const listLeadThreadIds = async (db: Db): Promise<string[]> => {
  const rows = await db.all<{ id: string }>(
    sql`SELECT DISTINCT parent_thread_id AS id FROM ${T.ref} ORDER BY parent_thread_id ASC`,
  );
  return rows.map((r) => r.id);
};

/**
 * Of these chats, the ones that lead a child not closed (`closed_at` null): the delete of a live
 * agent's chat refuses them (`lead_chat`).
 */
export const listLeadsWithOpenChildren = async (
  db: Db,
  parentThreadIds: string[],
): Promise<Set<string>> => {
  if (parentThreadIds.length === 0) return new Set();
  const rows = await db.all<{ id: string }>(
    sql`SELECT DISTINCT parent_thread_id AS id FROM ${T.ref}
      WHERE parent_thread_id IN ${sql.in(parentThreadIds)} AND closed_at IS NULL`,
  );
  return new Set(rows.map((r) => r.id));
};

/** Sum of `runs.cost_microusd` of the runs whose thread is the child's chat. */
export const childCost = async (db: Db, childThreadId: string): Promise<number> => {
  const row = await db.one<{ total: unknown }>(
    sql`SELECT coalesce(sum(cost_microusd), 0) AS total FROM runs WHERE thread_id = ${childThreadId}`,
  );
  return int.dec(row?.total ?? 0, db.kind);
};
