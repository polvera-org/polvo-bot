import { json, nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import { sql } from "../sql.js";
import type { ReviewDecisionAction, ReviewDecisionKind, ReviewDecisionSource } from "../types.js";
import { int, newId, now, table } from "./rows.js";

/**
 * The Review page's decision log (#754, `review_decisions`): one row per decision the owner took
 * on the page. Rows are kept for good, never pruned or updated: they are training data for
 * decision models. Only a read limits its window.
 *
 * A decision taken on the page (`source: "review"`) carries the client's id, so a retried write
 * lands once. One read from a browser's old local log (`source: "import"`) has no entry id,
 * action, snapshot, note or choice; a unique index on (when, kind, wait) among imports keeps the same log,
 * imported from several devices or tabs, to one row per decision.
 */

export interface ReviewDecision {
  id: string;
  decidedAt: Date;
  entryKind: ReviewDecisionKind;
  /** The queue entry's stable id (`<kind>:<sourceId>`); null for an import. */
  entryId: string | null;
  /** The button pressed; null for an import. */
  action: ReviewDecisionAction | null;
  /** From the entry's `since` to the decision. */
  waitedMs: number;
  /** The queue entry as the owner saw it; null for an import. */
  entrySnapshot: unknown;
  /** The owner's free text at decision time (a send back's note, a GitHub answer's note). */
  note: string | null;
  /** The option picked in a GitHub answer (its text is its value); only `answer` sets it. */
  choice: string | null;
  source: ReviewDecisionSource;
  /** The user who decided (or imported). */
  decidedBy: string;
  /** When the row was written: for an import, later than `decidedAt`. */
  createdAt: Date;
}

/** What a read of the window returns: every column but the snapshot, the note and the choice. */
export type ReviewDecisionSummary = Omit<ReviewDecision, "entrySnapshot" | "note" | "choice">;

export type ReviewDecisionInput =
  | {
      source: "review";
      id: string;
      decidedAt: Date;
      entryKind: ReviewDecisionKind;
      entryId: string;
      action: ReviewDecisionAction;
      waitedMs: number;
      entrySnapshot: unknown;
      note?: string | null;
      choice?: string | null;
      decidedBy: string;
    }
  | {
      source: "import";
      decidedAt: Date;
      entryKind: ReviewDecisionKind;
      waitedMs: number;
      decidedBy: string;
    };

const T = table<ReviewDecision>("review_decisions", {
  id: "id",
  decidedAt: ["decided_at", ts],
  entryKind: "entry_kind",
  entryId: "entry_id",
  action: "action",
  waitedMs: ["waited_ms", int],
  entrySnapshot: ["entry_snapshot", nullable(json())],
  note: "note",
  choice: "choice",
  source: "source",
  decidedBy: "decided_by",
  createdAt: ["created_at", ts],
});

const S = table<ReviewDecisionSummary>("review_decisions", {
  id: "id",
  decidedAt: ["decided_at", ts],
  entryKind: "entry_kind",
  entryId: "entry_id",
  action: "action",
  waitedMs: ["waited_ms", int],
  source: "source",
  decidedBy: "decided_by",
  createdAt: ["created_at", ts],
});

/**
 * Writes decisions, all or none: call it in one transaction (`spaceTxFns`). One already written
 * (the same id, or the same imported decision) is left as it is and counted as `kept`.
 */
export async function recordReviewDecisions(
  db: Db,
  inputs: readonly ReviewDecisionInput[],
): Promise<{ created: number; kept: number }> {
  let created = 0;
  for (const input of inputs) {
    const row: Partial<ReviewDecision> =
      input.source === "review"
        ? { ...input, note: input.note ?? null, choice: input.choice ?? null, createdAt: now() }
        : {
            ...input,
            id: newId(),
            entryId: null,
            action: null,
            entrySnapshot: null,
            createdAt: now(),
          };
    // No conflict target: either the primary key or the import key may be the one that holds.
    const made = await db.one(
      sql`INSERT INTO ${T.ref} ${T.values(row, db.kind)} ON CONFLICT DO NOTHING RETURNING id`,
    );
    if (made) created++;
  }
  return { created, kept: inputs.length - created };
}

/** Decisions from `since` on, oldest first; with more than `limit`, the newest `limit`. */
export async function listReviewDecisions(
  db: Db,
  { since, limit = 10_000 }: { since: Date; limit?: number },
): Promise<ReviewDecisionSummary[]> {
  const rows = await S.all(
    db,
    sql`SELECT id, decided_at, entry_kind, entry_id, action, waited_ms, source, decided_by, created_at
      FROM ${S.ref} WHERE decided_at >= ${ts.enc(since, db.kind)}
      ORDER BY decided_at DESC, id DESC LIMIT ${limit}`,
  );
  return rows.reverse();
}
