import type { CapacityDto, ChildDto, ChildList, ChildMergeResult } from "@polvo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { ApiError, request } from "./client";
import { useInvalidateSpace } from "./hooks";
import { spaceKey } from "./queryClient";

/**
 * Orchestration: a lead chat's children and the machine's run slots, on the real API
 * (`apps/api/src/modules/children/children.routes.ts`, `modules/instance/instance.routes.ts`;
 * design 4.2, 11.8, 12.6).
 *
 * - `GET /api/threads/:id/children` → `{ items }`, oldest first. 404 for a chat not in the space.
 * - `POST /api/children/:id/stop` `{ discard }` → the child. 409 `closed`, `child_busy` (discard
 *   of a child still working).
 * - `POST /api/children/:id/merge` → `{ child, outcome }`. `in_review`: over a limit, an item is
 *   open now and `child.reviewItemId` is set. 409 `closed`, `child_busy`, `in_review`,
 *   `lead_moved`, `needs_repository`, `no_folder` (a scratch child), `nothing_to_merge` (a child that
 *   changed nothing: `done`). An independent child answers `waiting`: its pull request waits for
 *   the owner's OK in its chat.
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

/**
 * Puts the child the server answered into its lead's list at once, so the row says what happened
 * (its review link, its closed look) before the next poll.
 */
function usePutChild() {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  return (c: Child) =>
    qc.setQueryData<Child[]>(spaceKey(spaceId, "children", c.leadThreadId), (list) =>
      list?.map((x) => (x.id === c.id ? c : x)),
    );
}

/** A 409 means the list on screen is behind: read it again. */
const isRefusal = (err: unknown) => err instanceof ApiError && err.status === 409;

export function useStopChild() {
  const invalidate = useInvalidateSpace();
  const put = usePutChild();
  return useMutation({
    mutationFn: ({ id, discard }: { id: string; discard?: boolean }) => stopChild(id, discard),
    onSuccess: (c) => {
      put(c);
      return Promise.all([invalidate("children"), invalidate("threads"), invalidate("review")]);
    },
    onError: (err) => (isRefusal(err) ? invalidate("children") : undefined),
  });
}

export function useMergeChild() {
  const invalidate = useInvalidateSpace();
  const put = usePutChild();
  return useMutation({
    mutationFn: (id: string) => mergeChild(id),
    onSuccess: (res) => {
      put(res.child);
      return Promise.all([invalidate("children"), invalidate("threads"), invalidate("review")]);
    },
    onError: (err) => (isRefusal(err) ? invalidate("children") : undefined),
  });
}

/** The slot meter's cache key. Host-level, so not keyed by space. The office writes to it too. */
export const CAPACITY_KEY = ["capacity"] as const;

/** The slot meter's numbers. */
export const useCapacity = () =>
  useQuery({
    queryKey: CAPACITY_KEY,
    queryFn: getCapacity,
    refetchInterval: CAPACITY_REFRESH_MS,
  });
