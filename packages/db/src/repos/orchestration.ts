import { and, asc, eq, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { children, runs, threads } from "../schema/tenant.js";
import type { ChildKind, ChildState } from "../schema/tenant.js";
import type { Thread } from "./threads.js";
import { one } from "./util.js";

/**
 * Orchestration: the children a lead chat started with `spawn`, their state, and the news
 * (`report`) waiting to be delivered to the lead. The life of a child and who moves it are the
 * engine's (`packages/engine/src/orchestration`); these functions only read and write rows.
 */

export type Child = typeof children.$inferSelect;

/** What a child may use: the kernel's `Grants` shape, stored as it is. */
export type ChildGrants = Child["grants"];

export interface ChildCreate {
  parentThreadId: string;
  childThreadId: string;
  kind: ChildKind;
  title: string;
  task: string;
  baseSha: string | null;
  grants: ChildGrants;
  spawnedByRunId: string | null;
}

export type ChildPatch = Partial<
  Pick<Child, "lastRunId" | "checks" | "checksSha" | "mergedSha" | "prUrl" | "baseSha" | "closedAt">
>;

export async function createChild(db: TenantDb, input: ChildCreate): Promise<Child> {
  return one(await db.insert(children).values(input).returning(), "insert children");
}

export async function getChild(db: TenantDb, id: string): Promise<Child | null> {
  const [row] = await db.select().from(children).where(eq(children.id, id));
  return row ?? null;
}

export async function getChildByThread(db: TenantDb, childThreadId: string): Promise<Child | null> {
  const [row] = await db.select().from(children).where(eq(children.childThreadId, childThreadId));
  return row ?? null;
}

/** The lead's children, oldest first. `open: true` leaves out rows with `closed_at` set. */
export function listChildren(
  db: TenantDb,
  parentThreadId: string,
  o: { open?: boolean } = {},
): Promise<Child[]> {
  return db
    .select()
    .from(children)
    .where(
      and(
        eq(children.parentThreadId, parentThreadId),
        o.open ? isNull(children.closedAt) : undefined,
      ),
    )
    .orderBy(asc(children.createdAt), asc(children.id));
}

/**
 * Rows with `closed_at` null, state other than `pr_open` and `done` (a scratch child that
 * answered), and a child chat that is not archived (deleting the child's agent archives its
 * chat). This is the number the limit of live children counts.
 */
export async function countLiveChildren(db: TenantDb, parentThreadId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(children)
    .innerJoin(threads, eq(threads.id, children.childThreadId))
    .where(
      and(
        eq(children.parentThreadId, parentThreadId),
        isNull(children.closedAt),
        notInArray(children.state, ["pr_open", "done"] satisfies ChildState[]),
        isNull(threads.archivedAt),
      ),
    );
  return row?.n ?? 0;
}

/**
 * Sets the state, and any of the other columns in `patch`. With `from`, the update happens only
 * when the current state is one of `from`; null is returned when it did not happen (or the row
 * does not exist).
 */
export async function setChildState(
  db: TenantDb,
  id: string,
  to: ChildState,
  o: { from?: readonly ChildState[]; patch?: ChildPatch } = {},
): Promise<Child | null> {
  if (o.from && o.from.length === 0) return null;
  const patch = Object.fromEntries(
    Object.entries(o.patch ?? {}).filter(([, v]) => v !== undefined),
  ) as ChildPatch;
  const [row] = await db
    .update(children)
    .set({ ...patch, state: to, updatedAt: sql`now()` })
    .where(and(eq(children.id, id), o.from ? inArray(children.state, [...o.from]) : undefined))
    .returning();
  return row ?? null;
}

/**
 * Stores news for the lead: `report = text`, or with `append` the old undelivered report, two
 * newlines and `text` (a delivered report is replaced, not appended to). Sets
 * `reported_at = now()` and `delivered_at = null`. Throws when the row does not exist.
 */
export async function storeChildReport(
  db: TenantDb,
  id: string,
  text: string,
  o: { append?: boolean } = {},
): Promise<Child> {
  const report = o.append
    ? sql`case
        when ${children.report} is not null and ${children.reportedAt} is not null and ${children.deliveredAt} is null
          then ${children.report} || E'\\n\\n' || ${text}::text
        else ${text}::text
      end`
    : sql`${text}::text`;
  return one(
    await db
      .update(children)
      .set({
        report,
        // Millisecond precision, so the value survives a round trip through a JS `Date` and
        // `markChildrenDelivered` can compare it exactly; and always later than the previous
        // report, so a report stored after a reader saw the row never compares equal.
        reportedAt: sql`greatest(date_trunc('milliseconds', clock_timestamp()), ${children.reportedAt} + interval '1 millisecond')`,
        deliveredAt: null,
        updatedAt: sql`now()`,
      })
      .where(eq(children.id, id))
      .returning(),
    `child ${id}`,
  );
}

/** Rows with `reported_at` set and `delivered_at` null, oldest report first. Without a lead: of every lead. */
export function listUndeliveredChildren(db: TenantDb, parentThreadId?: string): Promise<Child[]> {
  return db
    .select()
    .from(children)
    .where(
      and(
        parentThreadId ? eq(children.parentThreadId, parentThreadId) : undefined,
        isNotNull(children.reportedAt),
        isNull(children.deliveredAt),
      ),
    )
    .orderBy(asc(children.reportedAt), asc(children.id));
}

/**
 * `delivered_at = now()` only for rows whose `reported_at` still equals the value given. A report
 * or note stored after the caller read the row has a newer `reported_at` and stays undelivered.
 * Returns the ids that were marked.
 */
export async function markChildrenDelivered(
  db: TenantDb,
  rows: { id: string; reportedAt: Date }[],
): Promise<string[]> {
  const marked: string[] = [];
  // One statement per row: the compare is on the exact timestamp the caller read.
  for (const r of rows) {
    const done = await db
      .update(children)
      .set({ deliveredAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(
          eq(children.id, r.id),
          eq(children.reportedAt, r.reportedAt),
          isNull(children.deliveredAt),
        ),
      )
      .returning({ id: children.id });
    if (done[0]) marked.push(done[0].id);
  }
  return marked;
}

/** Chats with origin `child`, not archived, that no `children` row points at (a crash inside spawn). */
export async function listOrphanChildThreads(db: TenantDb): Promise<Thread[]> {
  const rows = await db
    .select({ thread: threads })
    .from(threads)
    .leftJoin(children, eq(children.childThreadId, threads.id))
    .where(and(eq(threads.origin, "child"), isNull(threads.archivedAt), isNull(children.id)))
    .orderBy(asc(threads.createdAt));
  return rows.map((r) => r.thread);
}

/** Every child in one of these states, oldest first. For start-up. */
export function listChildrenInStates(
  db: TenantDb,
  states: readonly ChildState[],
): Promise<Child[]> {
  if (states.length === 0) return Promise.resolve([]);
  return db
    .select()
    .from(children)
    .where(inArray(children.state, [...states]))
    .orderBy(asc(children.createdAt), asc(children.id));
}

/** Distinct `parent_thread_id` of all rows. For start-up. */
export async function listLeadThreadIds(db: TenantDb): Promise<string[]> {
  const rows = await db
    .selectDistinct({ id: children.parentThreadId })
    .from(children)
    .orderBy(asc(children.parentThreadId));
  return rows.map((r) => r.id);
}

/** Sum of `runs.cost_microusd` of the runs whose thread is the child's chat. */
export async function childCost(db: TenantDb, childThreadId: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${runs.costMicrousd}), 0)` })
    .from(runs)
    .where(eq(runs.threadId, childThreadId));
  return Number(row?.total ?? 0);
}
