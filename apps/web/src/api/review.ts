import type {
  ReviewDecisionInput,
  ReviewDecisionResult,
  ReviewItemDto,
  ReviewList,
} from "@polvo/shared";
import { useMutation, useQuery } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { ApiError, request } from "./client";
import { useInvalidateSpace } from "./hooks";
import { spaceKey } from "./queryClient";

/**
 * The owner's review queue, on the real API (`apps/api/src/routes/review.ts`; design 4.3, 12.6):
 * a child's merge past a limit or touching a sensitive path, and an independent child's pull
 * request to tick off.
 *
 * - `GET /api/review` → `{ items, open }`: items open or approved (still merging), oldest first;
 *   `open` is the dock's badge.
 * - `POST /api/review/:id/decision` `{ decision, note? }` → `{ item, outcome }`. `approve`,
 *   `reject`, `send_back` for a `child_merge` item, `done` for a `pull_request` item. 400 for a
 *   send back without a note; 404; 409 `not_open` (already decided) or `wrong_kind`.
 */
export type ReviewItem = ReviewItemDto;
export type { ReviewDecisionInput, ReviewDecisionResult };

export const listReview = () => request<ReviewList>("/review");
export const decideReview = (id: string, body: ReviewDecisionInput) =>
  request<ReviewDecisionResult>(`/review/${encodeURIComponent(id)}/decision`, {
    method: "POST",
    body,
  });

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
