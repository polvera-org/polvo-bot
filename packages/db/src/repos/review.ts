import { and, asc, eq, inArray, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { reviewItems } from "../schema/tenant.js";
import type { ReviewKind, ReviewState } from "../schema/tenant.js";
import { one } from "./util.js";

/**
 * The owner's review queue: a child's merge past the limits, or a pull request to tick off. At
 * most one live item (`open` or `approved`) per child and kind (`review_items_live_uq`). Every
 * decision is a compare-and-set on the state.
 */

export type ReviewItem = typeof reviewItems.$inferSelect;

export interface ReviewItemCreate {
  kind: ReviewKind;
  childId: string;
  reasons: string[];
  files: number;
  lines: number;
  childSha: string | null;
  leadSha: string | null;
  state?: ReviewState;
  decidedBy?: string | null;
}

const LIVE_STATES = ["open", "approved"] as const satisfies readonly ReviewState[];

/** A second live item for the same child and kind is a unique violation (`review_items_live_uq`). */
export async function createReviewItem(db: TenantDb, input: ReviewItemCreate): Promise<ReviewItem> {
  const decided = input.state !== undefined && input.state !== "open";
  return one(
    await db
      .insert(reviewItems)
      .values({
        kind: input.kind,
        childId: input.childId,
        reasons: input.reasons,
        files: input.files,
        lines: input.lines,
        childSha: input.childSha,
        leadSha: input.leadSha,
        state: input.state ?? "open",
        decidedBy: input.decidedBy ?? null,
        decidedAt: decided ? sql`now()` : null,
      })
      .returning(),
    "insert review_items",
  );
}

export async function getReviewItem(db: TenantDb, id: string): Promise<ReviewItem | null> {
  const [row] = await db.select().from(reviewItems).where(eq(reviewItems.id, id));
  return row ?? null;
}

/** The item of this child in state open or approved, if any (of `kind` when given). */
export async function getLiveReviewItem(
  db: TenantDb,
  childId: string,
  kind?: ReviewKind,
): Promise<ReviewItem | null> {
  const [row] = await db
    .select()
    .from(reviewItems)
    .where(
      and(
        eq(reviewItems.childId, childId),
        inArray(reviewItems.state, [...LIVE_STATES]),
        kind ? eq(reviewItems.kind, kind) : undefined,
      ),
    )
    .orderBy(asc(reviewItems.createdAt))
    .limit(1);
  return row ?? null;
}

/** Default states: open and approved. Oldest first. */
export function listReviewItems(
  db: TenantDb,
  o: { states?: readonly ReviewState[] } = {},
): Promise<ReviewItem[]> {
  const states = o.states ?? LIVE_STATES;
  if (states.length === 0) return Promise.resolve([]);
  return db
    .select()
    .from(reviewItems)
    .where(inArray(reviewItems.state, [...states]))
    .orderBy(asc(reviewItems.createdAt), asc(reviewItems.id));
}

/** Rows in state open: the badge count. */
export async function countOpenReviewItems(db: TenantDb): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(reviewItems)
    .where(eq(reviewItems.state, "open"));
  return row?.n ?? 0;
}

/**
 * Moves the row only when its state is one of `from`. Sets `decided_at` and `decided_by` when
 * `by` is given; sets `note` when given. Null when it did not move.
 */
export async function setReviewState(
  db: TenantDb,
  id: string,
  to: ReviewState,
  o: { from: readonly ReviewState[]; note?: string | null; by?: string | null },
): Promise<ReviewItem | null> {
  if (o.from.length === 0) return null;
  const [row] = await db
    .update(reviewItems)
    .set({
      state: to,
      ...(o.note !== undefined ? { note: o.note } : {}),
      ...(o.by !== undefined ? { decidedBy: o.by, decidedAt: sql`now()` } : {}),
      updatedAt: sql`now()`,
    })
    .where(and(eq(reviewItems.id, id), inArray(reviewItems.state, [...o.from])))
    .returning();
  return row ?? null;
}
