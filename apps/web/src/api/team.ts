import type { DelegationEdgeDto, DelegationEdgeInput } from "@polvo/shared";
import { useMutation } from "@tanstack/react-query";

import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";

export type DelegationEdge = DelegationEdgeDto;

/** Who may delegate to whom. The team canvas draws these over the agents list. */
export const listEdges = async () =>
  (await request<{ items: DelegationEdge[] }>("/team/edges")).items;
export const createEdge = (body: DelegationEdgeInput) =>
  request<DelegationEdge>("/team/edges", { method: "POST", body });
export const deleteEdge = (id: string) =>
  request<void>(`/team/edges/${encodeURIComponent(id)}`, { method: "DELETE" });

export const useEdges = () => useSpaceQuery(["team", "edges"], listEdges);

export function useCreateEdge() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: createEdge, onSuccess: () => invalidate("team") });
}

export function useDeleteEdge() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: deleteEdge, onSuccess: () => invalidate("team") });
}
