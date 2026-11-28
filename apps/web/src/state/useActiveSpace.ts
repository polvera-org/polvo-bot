import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { useSpaces, type Space } from "../api/spaces";
import { setActiveSpaceId, useActiveSpaceId } from "./activeSpace";
import { endLiveCall } from "./liveCall";

/** Resolve the active space from the store, falling back to the first space. */
export function resolveActiveSpace(spaces: Space[], id: string | null): Space | undefined {
  return spaces.find((s) => s.id === id) ?? spaces[0];
}

export function useActiveSpace(): { space: Space | undefined; spaces: Space[] } {
  const spaces = useSpaces().data ?? [];
  const id = useActiveSpaceId();
  return { space: resolveActiveSpace(spaces, id), spaces };
}

/**
 * Switch space: end a call that is going (its hang-up still carries the old space), update the
 * store (-> `x-space-id`) and refetch every space-scoped query.
 */
export function useSwitchSpace(): (id: string) => void {
  const qc = useQueryClient();
  return useCallback(
    (id: string) => {
      void endLiveCall();
      setActiveSpaceId(id);
      void qc.invalidateQueries({ queryKey: ["space"] });
    },
    [qc],
  );
}
