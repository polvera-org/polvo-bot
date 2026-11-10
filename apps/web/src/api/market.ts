import type { MarketEntryDto, MarketInstallResult } from "@polvo/shared";
import { useMutation } from "@tanstack/react-query";

import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";

export type MarketEntry = MarketEntryDto;
export type { MarketInstallResult };

/** Catalog of installable agents, skills and automations. `installed` is per space. */
export const listMarket = async () => (await request<{ items: MarketEntry[] }>("/market")).items;
export const installMarketEntry = (id: string) =>
  request<MarketInstallResult>(`/market/${encodeURIComponent(id)}/install`, { method: "POST" });

export const useMarket = () => useSpaceQuery(["market"], listMarket);

export function useInstallMarketEntry() {
  const invalidate = useInvalidateSpace();
  // Installing adds an agent, skill or automation: refresh the whole space.
  return useMutation({ mutationFn: installMarketEntry, onSuccess: () => invalidate() });
}
