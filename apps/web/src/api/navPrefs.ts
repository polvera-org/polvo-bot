import type { NavPrefsDto, NavPrefsPut } from "@polvo/shared";
import { useToast } from "@polvo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { request } from "./client";
import { spaceKey } from "./queryClient";

/**
 * Sidebar order and dropdowns, per user and space (`/api/me/nav-prefs`; contract in
 * `docs/plans/ui-qol-pass-nav.contract.md`). The mock answers the same.
 */

export type NavPrefs = NavPrefsDto;

export const getNavPrefs = () => request<NavPrefsDto>("/me/nav-prefs");
export const putNavPrefs = (body: NavPrefsPut) =>
  request<NavPrefsDto>("/me/nav-prefs", { method: "PUT", body });

const NONE: readonly never[] = [];

/**
 * The three raw lists (empty while loading or when the read failed: the app draws today's order)
 * and `save(patch)`, which shows the change at once and puts it back, with a toast, if the server
 * refuses. A save sends only the list it names. `toggle: true` words the toast for a dropdown.
 */
export function useNavPrefs() {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  const { toast } = useToast();
  const key = spaceKey(spaceId, "navPrefs");
  const query = useQuery({ queryKey: key, queryFn: getNavPrefs, enabled: spaceId !== null });
  const mutation = useMutation({
    mutationFn: ({ patch }: { patch: NavPrefsPut; toggle: boolean }) => putNavPrefs(patch),
    onMutate: async ({ patch }) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<NavPrefsDto>(key);
      qc.setQueryData<NavPrefsDto>(key, {
        sectionOrder: [],
        agentOrder: [],
        agentOpen: [],
        updatedAt: null,
        ...before,
        ...patch,
      });
      return { before };
    },
    onError: (_err, { toggle }, ctx) => {
      if (ctx?.before) qc.setQueryData(key, ctx.before);
      else qc.removeQueries({ queryKey: key });
      toast({
        variant: "danger",
        title: toggle ? "Could not save that." : "Could not save the new order.",
      });
    },
    onSuccess: (saved) => qc.setQueryData(key, saved),
  });
  const data = query.data;
  return {
    sectionOrder: data?.sectionOrder ?? (NONE as NavPrefsDto["sectionOrder"]),
    agentOrder: data?.agentOrder ?? (NONE as NavPrefsDto["agentOrder"]),
    agentOpen: data?.agentOpen ?? (NONE as NavPrefsDto["agentOpen"]),
    isLoading: query.isLoading,
    save: (patch: NavPrefsPut, opts: { toggle?: boolean } = {}) =>
      mutation.mutate({ patch, toggle: opts.toggle ?? false }),
  };
}
