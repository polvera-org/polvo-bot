import type {
  MarketEntryDetail,
  MarketEntryDto,
  MarketExtras,
  MarketInstallResult,
  MarketRemoveResult,
  MarketTeamResult,
  MarketUpdateInput,
  MarketUpdateResult,
} from "@polvo/shared";
import { useMutation } from "@tanstack/react-query";

import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";
import { isMockTransport } from "./transport";

export type MarketEntry = MarketEntryDto;
export type {
  MarketAddItem,
  MarketChange,
  MarketContent,
  MarketEntryDetail,
  MarketExtras,
  MarketInstallResult,
  MarketKind,
  MarketNeed,
  MarketRemoval,
  MarketRemoveResult,
  MarketStarter,
  MarketTeamLine,
  MarketTraits,
  MarketUpdateResult,
} from "@polvo/shared";

/** Ids are bundle keys (`core/juno`): one path segment, so percent-encode. */
const path = (id: string) => `/market/${encodeURIComponent(id)}`;

/** Catalog of ready-made agents, skills and automations. Everything about "in this space" is per space. */
export const listMarket = async () => (await request<{ items: MarketEntry[] }>("/market")).items;
export const getMarketEntry = (id: string) => request<MarketEntryDetail>(path(id));
/** First-run picks and the suggested team shape. */
export const getMarketExtras = () => request<MarketExtras>("/market/extras");
export const installMarketEntry = (id: string) =>
  request<MarketInstallResult>(`${path(id)}/install`, { method: "POST" });
export const undoMarketInstall = (id: string, ids: string[]) =>
  request<void>(`${path(id)}/undo`, { method: "POST", body: { ids } });
export const updateMarketEntry = (id: string, body: MarketUpdateInput) =>
  request<MarketUpdateResult>(`${path(id)}/update`, { method: "POST", body });
export const removeMarketEntry = (id: string) =>
  request<MarketRemoveResult>(path(id), { method: "DELETE" });
export const applyMarketTeam = (entryIds: string[]) =>
  request<MarketTeamResult>("/market/team", { method: "POST", body: { entryIds } });

export const useMarket = () => useSpaceQuery(["market"], listMarket);
export const useMarketEntry = (id: string) =>
  useSpaceQuery(["market", "entry", id], () => getMarketEntry(id), id !== "");
export const useMarketExtras = () => useSpaceQuery(["market", "extras"], getMarketExtras);

/** Adding creates agents, skills and routines: refresh the whole space. */
export function useInstallMarketEntry() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: installMarketEntry, onSuccess: () => invalidate() });
}

export function useUndoMarketInstall() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, ids }: { id: string; ids: string[] }) => undoMarketInstall(id, ids),
    onSuccess: () => invalidate(),
  });
}

export function useUpdateMarketEntry() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string } & MarketUpdateInput) =>
      updateMarketEntry(id, body),
    onSuccess: () => invalidate(),
  });
}

export function useRemoveMarketEntry() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: removeMarketEntry, onSuccess: () => invalidate() });
}

export function useApplyMarketTeam() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: applyMarketTeam, onSuccess: () => invalidate("team") });
}

/** True while the mock transport is on: the marketplace then offers "Demo states". */
export const canPretendMarketStates = isMockTransport;

export type MarketDemoScenario =
  "empty" | "some" | "update" | "edited-update" | "needs-plugin" | "add-fails" | "all";

/** Mock only. Put the space in one of the states the marketplace can show. */
export function usePretendMarketState() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: (scenario: MarketDemoScenario) =>
      request<void>("/market/demo", { method: "POST", body: { scenario } }),
    onSuccess: () => invalidate(),
  });
}
