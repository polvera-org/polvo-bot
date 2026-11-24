import { randomUUID } from "node:crypto";

import { arr, nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import type { ReviewKind, ReviewState } from "../schema/tenant.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import { now, num, table, where } from "./table.js";
import { one } from "./util.js";

/**
 * The owner's review queue: a child's merge past the limits, or a pull request to tick off. At
 * most one live item (`open` or `approved`) per child and kind (`review_items_live_uq`). Every
 * decision is a compare-and-set on the state.
 */

export interface ReviewItem {
  id: string;
  kind: string;
  childId: string;
  reasons: string[];
  files: number;
  lines: number;
  childSha: string | null;
  leadSha: string | null;
  state: string;
  note: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const T = table<ReviewItem>("review_items", {
  id: "id",
  kind: "kind",
  childId: "child_id",
  reasons: ["reasons", arr],
  files: "files",
  lines: "lines",
  childSha: "child_sha",
  leadSha: "lead_sha",
  state: "state",
  note: "note",
  decidedBy: "decided_by",
  decidedAt: ["decided_at", nullable(ts)],
  createdAt: ["created_at", ts],
  updatedAt: ["updated_at", ts],
});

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
export const createReviewItem = spaceFn(
  async (db: Db, input: ReviewItemCreate): Promise<ReviewItem> => {
    const at = now();
    const decided = input.state !== undefined && input.state !== "open";
    const values = T.values(
      {
        id: randomUUID(),
        kind: input.kind,
        childId: input.childId,
        reasons: input.reasons,
        files: input.files,
        lines: input.lines,
        childSha: input.childSha,
        leadSha: input.leadSha,
        state: input.state ?? "open",
        decidedBy: input.decidedBy ?? null,
        decidedAt: decided ? at : null,
        createdAt: at,
        updatedAt: at,
      },
      db.kind,
    );
    return one(
      await T.all(db, sql`INSERT INTO ${T.ref} ${values} RETURNING *`),
      "insert review_items",
    );
  },
);

export const getReviewItem = spaceFn(
  (db: Db, id: string): Promise<ReviewItem | null> =>
    T.one(db, sql`SELECT * FROM ${T.ref} WHERE id = ${id}`),
);

/** The item of this child in state open or approved, if any (of `kind` when given). */
export const getLiveReviewItem = spaceFn(
  (db: Db, childId: string, kind?: ReviewKind): Promise<ReviewItem | null> =>
    T.one(
      db,
      sql`SELECT * FROM ${T.ref}
        ${where(
          sql`child_id = ${childId}`,
          sql`state IN ${sql.in([...LIVE_STATES])}`,
          kind ? sql`kind = ${kind}` : undefined,
        )}
        ORDER BY created_at ASC LIMIT 1`,
    ),
);

/** Default states: open and approved. Oldest first. */
export const listReviewItems = spaceFn(
  async (db: Db, o: { states?: readonly ReviewState[] } = {}): Promise<ReviewItem[]> => {
    const states = o.states ?? LIVE_STATES;
    if (states.length === 0) return [];
    return T.all(
      db,
      sql`SELECT * FROM ${T.ref} WHERE state IN ${sql.in([...states])}
        ORDER BY created_at ASC, id ASC`,
    );
  },
);

/** Rows in state open: the badge count. */
export const countOpenReviewItems = spaceFn(async (db: Db): Promise<number> => {
  const row = await db.one<{ n: unknown }>(
    sql`SELECT count(*) AS n FROM ${T.ref} WHERE state = ${"open"}`,
  );
  return num.dec(row?.n ?? 0, db.kind);
});

/**
 * Moves the row only when its state is one of `from`. Sets `decided_at` and `decided_by` when
 * `by` is given; sets `note` when given. Null when it did not move.
 */
export const setReviewState = spaceFn(
  async (
    db: Db,
    id: string,
    to: ReviewState,
    o: { from: readonly ReviewState[]; note?: string | null; by?: string | null },
  ): Promise<ReviewItem | null> => {
    if (o.from.length === 0) return null;
    const at = now();
    const set = T.set(
      {
        state: to,
        ...(o.note !== undefined ? { note: o.note } : {}),
        ...(o.by !== undefined ? { decidedBy: o.by, decidedAt: at } : {}),
        updatedAt: at,
      },
      db.kind,
    );
    return T.one(
      db,
      sql`UPDATE ${T.ref} SET ${sql.join(set)}
        WHERE id = ${id} AND state IN ${sql.in([...o.from])} RETURNING *`,
    );
  },
);
