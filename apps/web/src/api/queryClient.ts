import { QueryClient } from "@tanstack/react-query";

import { getActiveSpaceId, setActiveSpaceId } from "../state/activeSpace";
import { addApiErrorListener, ApiError, isSignedOutError } from "./client";

/**
 * TanStack Query: the app is server-state heavy (spaces, sessions, agents, runs) and needs cache
 * invalidation on space switch, dedupe and background refetch.
 *
 * The client also answers two failures wherever they happen, so no screen has to:
 * - a 401 outside sign-in means the sign-in ran out: "who is signed in" becomes nobody, and the
 *   auth guard sends the owner to `/sign-in`, remembering where they were (`RequireAuth`);
 * - `space_forbidden` means the active space is gone (archived, or another install's id left in
 *   this browser): forget it and read the spaces again, so the guard pins one that exists.
 */
export function createQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        refetchOnWindowFocus: false,
        retry: (count, err) =>
          !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
      },
    },
  });
  addApiErrorListener((err, path) => {
    if (isSignedOutError(err, path)) {
      if (client.getQueryData(["me"]) !== null) client.setQueryData(["me"], null);
      return;
    }
    if (err.code === "space_forbidden" && getActiveSpaceId() !== null) {
      setActiveSpaceId(null);
      void client.invalidateQueries({ queryKey: ["spaces"] });
    }
  });
  return client;
}

/**
 * Key helper for space-scoped data: `spaceKey(spaceId, "agents")`. Everything under the "space"
 * root is refetched when the active space changes. Host-level data (me, spaces, plugins,
 * harnesses, market) uses its own roots.
 */
export function spaceKey(spaceId: string | null, ...parts: unknown[]): unknown[] {
  return ["space", spaceId, ...parts];
}
