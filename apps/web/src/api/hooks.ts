import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { useActiveSpaceId } from "../state/activeSpace";
import { spaceKey } from "./queryClient";

/**
 * A query scoped to the active space: keyed under `["space", id, ...parts]` and disabled until a
 * space is pinned, so no request goes out without `x-space-id`.
 */
export function useSpaceQuery<T>(parts: unknown[], fn: () => Promise<T>, enabled = true) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, ...parts),
    queryFn: fn,
    enabled: spaceId !== null && enabled,
  });
}

/** Invalidate space-scoped queries under `parts` (all of them when empty). */
export function useInvalidateSpace(): (...parts: unknown[]) => Promise<void> {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  return useCallback(
    (...parts: unknown[]) => qc.invalidateQueries({ queryKey: spaceKey(spaceId, ...parts) }),
    [qc, spaceId],
  );
}
