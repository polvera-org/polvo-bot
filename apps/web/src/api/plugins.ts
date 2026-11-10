import type { HarnessDto, PluginDto, PluginPatchInput } from "@polvo/shared";
import { useMutation } from "@tanstack/react-query";

import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";

export type Plugin = PluginDto;
export type Harness = HarnessDto;

/** Manifests are host-level; enablement is per space, so everything here is space-scoped. */
export const listPlugins = async () => (await request<{ items: Plugin[] }>("/plugins")).items;
export const updatePlugin = (id: string, body: PluginPatchInput) =>
  request<Plugin>(`/plugins/${encodeURIComponent(id)}`, { method: "PATCH", body });
/** Harnesses contributed by the plugins enabled in this space, with their models. */
export const listHarnesses = async () => (await request<{ items: Harness[] }>("/harnesses")).items;

export const usePlugins = () => useSpaceQuery(["plugins"], listPlugins);
export const useHarnesses = () => useSpaceQuery(["harnesses"], listHarnesses);

export function useUpdatePlugin() {
  const invalidate = useInvalidateSpace();
  // Enabling a plugin adds harnesses, node types and bundled content: refresh the whole space.
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: PluginPatchInput }) => updatePlugin(id, patch),
    onSuccess: () => invalidate(),
  });
}
