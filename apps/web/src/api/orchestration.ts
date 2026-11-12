import type { CapacityDto, ChildDto, ChildList, ChildMergeResult } from "@polvo/shared";
import { useMutation, useQuery } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { request } from "./client";
import { useInvalidateSpace } from "./hooks";
import { spaceKey } from "./queryClient";

/**
 * Orchestration: a lead chat's children and the machine's run slots. The capacity call is wired to
 * the real API (web-wire-chats). The children calls are still PROVISIONAL (web-proto, on the mock):
 * routes and shapes are those of `docs/plans/orchestration.design.md` sections 4.2, 11 and 12.6;
 * `web-wire-orch` checks them against the real API.
 */
export type Child = ChildDto;
export type { CapacityDto, ChildMergeResult };

const child = (id: string) => `/children/${encodeURIComponent(id)}`;

export const listChildren = async (threadId: string) =>
  (await request<ChildList>(`/threads/${encodeURIComponent(threadId)}/children`)).items;
/** Stop a child's run. `discard`: also throw its copy away (the child is closed). */
export const stopChild = (id: string, discard = false) =>
  request<Child>(`${child(id)}/stop`, { method: "POST", body: { discard } });
/** Merge a child into its lead's branch, or open its review item when it is over a limit. */
export const mergeChild = (id: string) =>
  request<ChildMergeResult>(`${child(id)}/merge`, { method: "POST" });
/**
 * Host-level: how many runs the machine runs at once, and how many wait now. Any signed-in user,
 * no space (`GET /api/instance/capacity`, design 8.7), so no `x-space-id`.
 */
export const getCapacity = () => request<CapacityDto>("/instance/capacity", { space: false });

/** How often a lead's children are read again while any of them is not closed. */
export const CHILDREN_REFRESH_MS = 3000;
/** How often the slot meter is read again. */
export const CAPACITY_REFRESH_MS = 5000;

/** A lead chat's children, oldest first; polled while any is still open. */
export function useChildren(threadId: string, enabled = true) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "children", threadId),
    queryFn: () => listChildren(threadId),
    enabled: spaceId !== null && threadId !== "" && enabled,
    refetchInterval: (q) =>
      (q.state.data ?? []).some((c) => !c.closed) ? CHILDREN_REFRESH_MS : false,
  });
}

export function useStopChild() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, discard }: { id: string; discard?: boolean }) => stopChild(id, discard),
    onSuccess: () => Promise.all([invalidate("children"), invalidate("threads")]),
  });
}

export function useMergeChild() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: (id: string) => mergeChild(id),
    onSuccess: () =>
      Promise.all([invalidate("children"), invalidate("threads"), invalidate("review")]),
  });
}

/** The slot meter's numbers. Host-level, so not keyed by space. */
export const useCapacity = () =>
  useQuery({
    queryKey: ["capacity"],
    queryFn: getCapacity,
    refetchInterval: CAPACITY_REFRESH_MS,
  });
