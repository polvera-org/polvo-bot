import {
  REVIEW_DECISIONS_MAX_READ,
  REVIEW_DECISIONS_WINDOW_MS,
  reviewDecisionsInput,
  reviewDecisionsQuery,
  type ReviewDecisionRecord,
  type ReviewDecisionsList,
  type ReviewDecisionsResult,
} from "@polvo/shared";

import { parse, route } from "../http";

/**
 * `/api/review/decisions` in the demo (#754): the Review page's decision log per space, kept for
 * good. The same window on GET, the same 400 for a bad body, and the same idempotence on POST: a
 * decision taken on the page by its id, an imported one by (when, kind, wait).
 */

export const REVIEW_DECISIONS_TABLE = "reviewDecisions";

type Row = ReviewDecisionRecord & { spaceId: string; at: number };

export const routes = [
  route("GET", "/review/decisions", (ctx): ReviewDecisionsList => {
    const space = ctx.space();
    const q = parse(reviewDecisionsQuery, Object.fromEntries(ctx.query));
    const since = q.since ?? Date.parse(ctx.now()) - REVIEW_DECISIONS_WINDOW_MS;
    const rows = ctx.db
      .table<Row>(REVIEW_DECISIONS_TABLE)
      .all()
      .filter((r) => r.spaceId === space && r.at >= since)
      .sort((a, b) => a.at - b.at)
      .slice(-REVIEW_DECISIONS_MAX_READ);
    return { decisions: rows.map(({ spaceId: _s, at: _a, ...dto }) => dto) };
  }),

  route("POST", "/review/decisions", (ctx): ReviewDecisionsResult => {
    const space = ctx.space();
    const { decisions } = parse(reviewDecisionsInput, ctx.body);
    const table = ctx.db.table<Row>(REVIEW_DECISIONS_TABLE);
    const mine = table.all().filter((r) => r.spaceId === space);
    let created = 0;
    for (const d of decisions) {
      const row: Row =
        d.source === "review"
          ? {
              id: d.id,
              spaceId: space,
              at: d.decidedAt,
              decidedAt: new Date(d.decidedAt).toISOString(),
              kind: d.entry.kind,
              entryId: d.entry.id,
              action: d.action,
              waitedMs: d.waitedMs,
              source: "review",
            }
          : {
              id: ctx.uuid(),
              spaceId: space,
              at: d.decidedAt,
              decidedAt: new Date(d.decidedAt).toISOString(),
              kind: d.kind,
              entryId: null,
              action: null,
              waitedMs: d.waitedMs,
              source: "import",
            };
      const dup =
        row.source === "review"
          ? table.get(row.id) !== undefined
          : mine.some(
              (r) => r.source === "import" && r.at === row.at && r.kind === row.kind && r.waitedMs === row.waitedMs,
            );
      if (dup) continue;
      table.insert(row);
      mine.push(row);
      created++;
    }
    return { created, kept: decisions.length - created };
  }),
];
