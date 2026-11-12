import type {
  ReviewDecisionInput,
  ReviewDecisionResult,
  ReviewItemDto,
  ReviewList,
} from "@polvo/shared";
import { useMutation, useQuery } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { request } from "./client";
import { useInvalidateSpace } from "./hooks";
import { spaceKey } from "./queryClient";

/**
 * The owner's review queue: a child's merge past a limit or touching a sensitive path, and an
 * independent child's pull request to tick off. PROVISIONAL (web-proto, on the mock): design
 * sections 4.3 and 12.6; `web-wire-orch` checks them against the real API.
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
  });
}
