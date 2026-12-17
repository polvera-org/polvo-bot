// The Review page's decision log (#754), in the space's database: the streak, the matrix and the
// average wait read it on every device, and every decision is kept for good (training data for
// decision models; never pruned, only the read is limited to a window). Only the space's owner
// reads or records it, the same rule as deciding an entry (`requireSpaceOwner`).
//
// `POST` takes one decision taken on the page, or a batch: a browser's old local log, imported
// once. Both are idempotent: a decision carries the client's id, an imported one its (when, kind,
// wait), so a retry, another tab or another device adds nothing twice. A decision may carry the
// owner's note (up to `REVIEW_DECISION_NOTE_MAX`), and an answer the option picked; the read
// leaves snapshots, notes and choices out.
import { listReviewDecisions, recordReviewDecisions } from "@polvo/db";
import type { ReviewDecisionInput } from "@polvo/db";
import {
  REVIEW_DECISIONS_MAX_READ,
  REVIEW_DECISIONS_WINDOW_MS,
  reviewDecisionsInput,
  reviewDecisionsList,
  reviewDecisionsQuery,
  reviewDecisionsResult,
} from "@polvo/shared";
import type { ReviewDecisionRecordInput } from "@polvo/shared";

import type { RouteContext, ZApp } from "../../app.js";
import { reviewDecisionDto } from "../../dto/review.js";
import { requireSpaceOwner, spaceOf, userOf } from "../../http/context.js";

/** A validated decision of the body, as the repository takes it. */
export function toReviewDecisionInput(d: ReviewDecisionRecordInput, decidedBy: string): ReviewDecisionInput {
  if (d.source === "import")
    return {
      source: "import",
      decidedAt: new Date(d.decidedAt),
      entryKind: d.kind,
      waitedMs: d.waitedMs,
      decidedBy,
    };
  return {
    source: "review",
    id: d.id,
    decidedAt: new Date(d.decidedAt),
    entryKind: d.entry.kind,
    entryId: d.entry.id,
    action: d.action,
    waitedMs: d.waitedMs,
    entrySnapshot: d.entry,
    note: d.note ?? null,
    choice: d.choice ?? null,
    decidedBy,
  };
}

export function reviewDecisionRoutes(app: ZApp, _ctx: RouteContext): void {
  app.get(
    "/api/review/decisions",
    { schema: { querystring: reviewDecisionsQuery, response: { 200: reviewDecisionsList } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can read the review decisions.");
      const since = new Date(req.query.since ?? Date.now() - REVIEW_DECISIONS_WINDOW_MS);
      const rows = await listReviewDecisions(spaceOf(req), {
        since,
        limit: REVIEW_DECISIONS_MAX_READ,
      });
      return { decisions: rows.map(reviewDecisionDto) };
    },
  );

  app.post(
    "/api/review/decisions",
    { schema: { body: reviewDecisionsInput, response: { 200: reviewDecisionsResult } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can record review decisions.");
      const by = userOf(req).id;
      return recordReviewDecisions(
        spaceOf(req),
        req.body.decisions.map((d) => toReviewDecisionInput(d, by)),
      );
    },
  );
}
