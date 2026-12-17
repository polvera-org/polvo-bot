import type {
  QueueAction,
  QueueEntryDto,
  QueueKind,
  ReviewDecisionAction,
  ReviewDecisionInput,
  ReviewDecisionRecord,
  ReviewDecisionRecordInput,
  ReviewDecisionResult,
  ReviewDecisionsList,
  ReviewDecisionsResult,
  ReviewItemDto,
  ReviewList,
} from "@polvo/shared";
import { useMutation, useQuery } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { ApiError, request } from "./client";
import { useInvalidateSpace } from "./hooks";
import { spaceKey } from "./queryClient";

/**
 * The owner's review queue, on the real API (`apps/api/src/modules/review/review.routes.ts`;
 * design 2.9, 4.3): one queue of everything that waits on the owner, whatever its source.
 *
 * - `GET /api/review` → `{ entries, count, ... }`: `entries` in the server's order (blocking
 *   first, then the soonest to expire, then the oldest); `count` is what waits on the owner, the
 *   number the strip's badge and the sidebar's pill both show. A decision goes to the route of
 *   the entry's kind with its `sourceId`: `approval` → `POST /api/approvals/:id/decision`;
 *   `merge`, `pr_tick` → `POST /api/review/:id/decision`. A child that ended with changes and no
 *   item is not an entry: its lead merges it or proposes its pull request (#517).
 * - `POST /api/review/:id/decision` `{ decision, note? }` → `{ item, outcome }`. `approve`,
 *   `reject`, `send_back` for a `child_merge` item, `done` for a `pull_request` item. 400 for a
 *   send back without a note; 404; 409 `not_open` (already decided) or `wrong_kind`.
 * - `GET /api/review/decisions?since=<ms>` → `{ decisions }`: the Review page's decision log kept
 *   in the space's database (#754), oldest first, 17 weeks without `since`. Owner only.
 * - `POST /api/review/decisions` `{ decisions }` → `{ created, kept }`: one decision taken on the
 *   page, or a batch (a browser's old local log, imported once). Idempotent; 400 for a decision
 *   that is not one; 403 for anyone but the owner. `routes/review/history.ts` drives both.
 */
export type ReviewItem = ReviewItemDto;
export type QueueEntry = QueueEntryDto;
export type {
  QueueAction,
  QueueKind,
  ReviewDecisionAction,
  ReviewDecisionInput,
  ReviewDecisionRecord,
  ReviewDecisionRecordInput,
  ReviewDecisionResult,
};

export const listReview = () => request<ReviewList>("/review");
export const decideReview = (id: string, body: ReviewDecisionInput) =>
  request<ReviewDecisionResult>(`/review/${encodeURIComponent(id)}/decision`, {
    method: "POST",
    body,
  });

export const listReviewDecisions = (since?: number) =>
  request<ReviewDecisionsList>("/review/decisions", { query: { since } });
export const postReviewDecisions = (decisions: ReviewDecisionRecordInput[]) =>
  request<ReviewDecisionsResult>("/review/decisions", { method: "POST", body: { decisions } });

/** How often the queue (and the dock's count) is read again. */
export const REVIEW_REFRESH_MS = 10_000;

export function useReview() {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "review"),
    queryFn: listReview,
    enabled: spaceId !== null,
    refetchInterval: REVIEW_REFRESH_MS,
  });
}

/**
 * What waits on the owner: the server's `count`. The strip's badge and the sidebar's pill read it
 * from the same query, so they always agree.
 */
export const useReviewCount = () => useReview().data?.count ?? 0;

export function useDecideReview() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, ...body }: ReviewDecisionInput & { id: string }) => decideReview(id, body),
    onSuccess: () =>
      Promise.all([invalidate("review"), invalidate("children"), invalidate("threads")]),
    // Already decided elsewhere, or the item is of another kind: show it as it is now.
    onError: (err) =>
      err instanceof ApiError && err.status === 409
        ? Promise.all([invalidate("review"), invalidate("children")])
        : undefined,
  });
}
