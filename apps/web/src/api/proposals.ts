import type {
  ProposalCreateInput,
  ProposalDecisionInput,
  ProposalDecisionResult,
  ProposalDiff,
  ProposalDto,
  ProposalList,
  ProposalOutcome,
  ProposalPatchInput,
  ProposalStackInput,
  ProposalStackResult,
  ProposalState,
} from "@polvo/shared";
import { useMutation, useQuery } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { ApiError, request } from "./client";
import { useInvalidateSpace } from "./hooks";
import { spaceKey } from "./queryClient";

/**
 * Pull request proposals, on the real API (`apps/api/src/modules/proposals/proposals.routes.ts`;
 * pr-proposals design 2.7): a chat's branch, pinned at a commit, that becomes a pull request once
 * the owner approves it. They show on the lead chat (the chat itself when it is not a child).
 *
 * - `GET /api/threads/:id/proposals` → `{ items }`: the live ones bottom-up (each after the one it
 *   sits on, `parentId`), then the last ten that ended. A child's chat answers its lead's stack.
 * - `POST /api/threads/:id/proposals` `{ workspaceId?, title?, body?, draft?, stack }` → 201 the
 *   proposal (owner). `stack: "none"` targets the folder's base branch.
 * - `GET /api/proposals/:id`; `PATCH /api/proposals/:id` `{ title?, body?, draft?, refresh? }`.
 * - `GET /api/proposals/:id/diff` → what it changes as pinned (`baseSha..tipSha`), in the chat's
 *   diff shapes: "View changes".
 * - `POST /api/proposals/:id/decision` `{ decision: approve | reject | retry, note?, tipSha?,
 *   textVersion? }` → `{ proposal, outcome }`; `POST /api/proposals/:id/approve-stack`
 *   `{ items: [{ id, tipSha, textVersion }] }` → `{ items }`, one decision per proposal from the
 *   bottom of the stack up to this one; `POST /api/proposals/:id/withdraw`.
 * - An approval carries what the card on screen showed: the commit (`tipSha`) and the text
 *   version. When the proposal moved or its text changed since, the answer is `changed`, nothing
 *   goes out, and the card is read again for the owner to look at.
 * - Refusals are 409 `{ error: { code: "conflict", message, details: { reason } } }`: the
 *   `message` is written for the owner.
 */
export type Proposal = ProposalDto;
export type {
  ProposalCreateInput,
  ProposalDecisionInput,
  ProposalDecisionResult,
  ProposalDiff,
  ProposalOutcome,
  ProposalPatchInput,
  ProposalStackInput,
  ProposalStackResult,
  ProposalState,
};

/** What a card showed, sent with its approval: `{ tipSha, textVersion }`. */
export const seenOf = (p: Pick<Proposal, "tipSha" | "textVersion">) => ({
  tipSha: p.tipSha,
  textVersion: p.textVersion,
});

const proposal = (id: string) => `/proposals/${encodeURIComponent(id)}`;

export const listThreadProposals = async (threadId: string) =>
  (await request<ProposalList>(`/threads/${encodeURIComponent(threadId)}/proposals`)).items;
export const proposeFromThread = (threadId: string, body: ProposalCreateInput) =>
  request<Proposal>(`/threads/${encodeURIComponent(threadId)}/proposals`, {
    method: "POST",
    body,
  });
export const getProposal = (id: string) => request<Proposal>(proposal(id));
export const getProposalDiff = (id: string) => request<ProposalDiff>(`${proposal(id)}/diff`);
export const updateProposal = (id: string, body: ProposalPatchInput) =>
  request<Proposal>(proposal(id), { method: "PATCH", body });
export const decideProposal = (id: string, body: ProposalDecisionInput) =>
  request<ProposalDecisionResult>(`${proposal(id)}/decision`, { method: "POST", body });
export const approveProposalStack = (id: string, body: ProposalStackInput) =>
  request<ProposalStackResult>(`${proposal(id)}/approve-stack`, { method: "POST", body });
export const withdrawProposal = (id: string) =>
  request<Proposal>(`${proposal(id)}/withdraw`, { method: "POST" });
/** "Sync with GitHub": what landed on an open pull request's branch comes into the chat. */
export const syncProposal = (id: string) => request<Proposal>(`${proposal(id)}/sync`, { method: "POST" });

/** Still in play: not merged, closed, rejected or withdrawn. */
export const isLiveProposal = (p: Pick<Proposal, "state">) =>
  p.state === "proposed" ||
  p.state === "approved" ||
  p.state === "publishing" ||
  p.state === "open" ||
  p.state === "failed" ||
  p.state === "blocked";

/**
 * How often a chat's proposals are read again: often while one is in play (the agent may propose
 * or a push may land any moment), seldom otherwise. The server tells the lead chat about every
 * change (`thread.changed`), but the web has no stream for that: this poll, and the reads after a
 * run ends and after every decision, are how it learns.
 */
export const PROPOSALS_REFRESH_MS = 5000;
export const PROPOSALS_IDLE_REFRESH_MS = 20_000;

/** The stack a chat shows (its lead's, for a child's chat), bottom first, then the ended ones. */
export function useThreadProposals(threadId: string, enabled = true) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "proposals", "thread", threadId),
    queryFn: () => listThreadProposals(threadId),
    enabled: spaceId !== null && threadId !== "" && enabled,
    refetchInterval: (q) =>
      (q.state.data ?? []).some(isLiveProposal) ? PROPOSALS_REFRESH_MS : PROPOSALS_IDLE_REFRESH_MS,
  });
}

/** One proposal (the review queue's entries carry only its id). */
export function useProposal(id: string | null) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "proposals", "one", id),
    queryFn: () => getProposal(id ?? ""),
    enabled: spaceId !== null && !!id,
  });
}

/**
 * What a proposal changes, as pinned. Keyed by its commit too: a re-pinned proposal is a new diff,
 * never the old one under the new card.
 */
export function useProposalDiff(
  p: Pick<Proposal, "id" | "tipSha" | "baseSha"> | null,
  enabled: boolean,
) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(
      spaceId,
      "proposals",
      "diff",
      p?.id ?? null,
      p?.baseSha ?? null,
      p?.tipSha ?? null,
    ),
    queryFn: () => getProposalDiff(p?.id ?? ""),
    enabled: spaceId !== null && !!p && enabled,
  });
}

/** After any change: the stacks, the queue, the helpers' rows and the chat list read again. */
function useAfterChange() {
  const invalidate = useInvalidateSpace();
  return () =>
    Promise.all([
      invalidate("proposals"),
      invalidate("review"),
      invalidate("children"),
      invalidate("threads"),
    ]);
}

/** A 409 means what is on screen is behind: read the proposals again. */
const isRefusal = (err: unknown) => err instanceof ApiError && err.status === 409;

function useProposalMutation<V, R>(fn: (v: V) => Promise<R>) {
  const after = useAfterChange();
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => after(),
    onError: (err) =>
      isRefusal(err) ? Promise.all([invalidate("proposals"), invalidate("review")]) : undefined,
  });
}

export const useProposeFromThread = () =>
  useProposalMutation(({ threadId, ...body }: ProposalCreateInput & { threadId: string }) =>
    proposeFromThread(threadId, body),
  );
export const useUpdateProposal = () =>
  useProposalMutation(({ id, ...body }: ProposalPatchInput & { id: string }) =>
    updateProposal(id, body),
  );
export const useDecideProposal = () =>
  useProposalMutation(({ id, ...body }: ProposalDecisionInput & { id: string }) =>
    decideProposal(id, body),
  );
export const useApproveProposalStack = () =>
  useProposalMutation(({ id, ...body }: ProposalStackInput & { id: string }) =>
    approveProposalStack(id, body),
  );
export const useWithdrawProposal = () => useProposalMutation((id: string) => withdrawProposal(id));
export const useSyncProposal = () => useProposalMutation((id: string) => syncProposal(id));
