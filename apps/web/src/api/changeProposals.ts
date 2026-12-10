import { useMutation, useQuery } from "@tanstack/react-query";
import type { ChangeProposalDetail, ChangeProposalDecision } from "@polvo/shared";
import { useActiveSpaceId } from "../state/activeSpace";
import { request } from "./client";
import { useInvalidateSpace } from "./hooks";
import { spaceKey } from "./queryClient";

const path = (id: string) => `/change-proposals/${encodeURIComponent(id)}`;
export function useChangeProposal(id: string) {
  const space = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(space, "change-proposals", id),
    enabled: !!space,
    queryFn: () => request<ChangeProposalDetail>(path(id)),
  });
}
export function useDecideChangeProposal() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, ...body }: ChangeProposalDecision & { id: string }) =>
      request<{ proposal: ChangeProposalDetail }>(path(id) + "/decision", { method: "POST", body }),
    onSuccess: () =>
      Promise.all(
        ["review", "change-proposals", "skills", "agents", "automations"].map((key) =>
          invalidate(key),
        ),
      ),
    onError: () => invalidate("change-proposals"),
  });
}
