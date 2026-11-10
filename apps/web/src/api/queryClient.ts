import { QueryClient } from "@tanstack/react-query";

import { ApiError } from "./client";

/**
 * TanStack Query: the app is server-state heavy (spaces, sessions, agents, runs) and needs cache
 * invalidation on space switch, dedupe and background refetch.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        refetchOnWindowFocus: false,
        retry: (count, err) =>
          !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
      },
    },
  });
}

/**
 * Key helper for space-scoped data: `spaceKey(spaceId, "agents")`. Everything under the "space"
 * root is refetched when the active space changes. Host-level data (me, spaces, plugins,
 * harnesses, market) uses its own roots.
 */
export function spaceKey(spaceId: string | null, ...parts: unknown[]): unknown[] {
  return ["space", spaceId, ...parts];
}
