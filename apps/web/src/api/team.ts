import type {
  DelegationEdgeDto,
  DelegationEdgeInput,
  DelegationLine,
  TeamSuggestion,
} from "@polvo/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";
import { spaceKey } from "./queryClient";
import { isMockTransport } from "./transport";

export type DelegationEdge = DelegationEdgeDto;
export type { DelegationLine, TeamSuggestion };

/** Who may ask whom. The team screen draws these over the agents. */
export const listEdges = async () =>
  (await request<{ items: DelegationEdge[] }>("/team/edges")).items;
/** Replace the whole set. Lines that stay keep their id. */
export const replaceEdges = async (lines: DelegationLine[]) =>
  (
    await request<{ items: DelegationEdge[] }>("/team/edges", {
      method: "PUT",
      body: { lines: lines.map(({ fromAgentId, toAgentId }) => ({ fromAgentId, toAgentId })) },
    })
  ).items;
export const createEdge = (body: DelegationEdgeInput) =>
  request<DelegationEdge>("/team/edges", { method: "POST", body });
export const deleteEdge = (id: string) =>
  request<void>(`/team/edges/${encodeURIComponent(id)}`, { method: "DELETE" });
/** The bundled catalog's team shape, for the bundled agents in this space. */
export const getTeamSuggestion = () => request<TeamSuggestion>("/team/suggested");

export const useEdges = () => useSpaceQuery(["team", "edges"], listEdges);
export const useTeamSuggestion = () => useSpaceQuery(["team", "suggested"], getTeamSuggestion);

/**
 * Replace the set, optimistically: the picture changes at once and goes back if the API refuses.
 * The caller says what to undo; this hook only applies.
 */
export function useReplaceEdges() {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  const key = spaceKey(spaceId, "team", "edges");
  return useMutation({
    mutationFn: replaceEdges,
    onMutate: async (lines) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<DelegationEdge[]>(key);
      if (before) {
        const kept = new Map(before.map((e) => [`${e.fromAgentId}>${e.toAgentId}`, e]));
        qc.setQueryData<DelegationEdge[]>(
          key,
          lines.map(
            (l) =>
              kept.get(`${l.fromAgentId}>${l.toAgentId}`) ?? {
                id: `pending:${l.fromAgentId}>${l.toAgentId}`,
                fromAgentId: l.fromAgentId,
                toAgentId: l.toAgentId,
                createdAt: new Date().toISOString(),
                inUse: false,
              },
          ),
        );
      }
      return { before };
    },
    onError: (_err, _lines, ctx) => {
      if (ctx?.before) qc.setQueryData(key, ctx.before);
    },
    onSuccess: (items) => qc.setQueryData(key, items),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
}

export function useCreateEdge() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: createEdge, onSuccess: () => invalidate("team") });
}

export function useDeleteEdge() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: deleteEdge, onSuccess: () => invalidate("team") });
}

// ---- demo data only ---------------------------------------------------------------------------

/** True only on the mock: the team screen offers "Demo states". */
export const canPretendTeamStates = isMockTransport;

export type TeamDemo =
  | { scenario: "ready-made" }
  | { scenario: "busy"; fromAgentId: string; toAgentId: string; seconds?: number }
  | { scenario: "calm" };

/** Mock only. Add the ready-made agents, or pretend a helper is busy for a while. */
export function useTeamDemo() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: (body: TeamDemo) => request<unknown>("/team/demo", { method: "POST", body }),
    onSuccess: async (_r, body) => {
      await Promise.all([invalidate("team"), invalidate("office")]);
      if (body.scenario === "ready-made")
        await Promise.all([invalidate("agents"), invalidate("threads")]);
    },
  });
}
