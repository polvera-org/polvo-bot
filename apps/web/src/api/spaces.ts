import type { SpaceDto } from "@polvo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { browserTimeZone, request } from "./client";

export type Space = SpaceDto;

export const listSpaces = async () =>
  (await request<{ items: Space[] }>("/spaces", { space: false })).items;
export const createSpace = (name: string) =>
  request<Space>("/spaces", {
    method: "POST",
    body: { name, ...browserTimeZone() },
    space: false,
  });
export const renameSpace = (id: string, name: string) =>
  request<Space>(`/spaces/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: { name },
    space: false,
  });

export function useSpaces() {
  return useQuery({ queryKey: ["spaces"], queryFn: listSpaces });
}

export function useCreateSpace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: createSpace,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["spaces"] }),
  });
}

export function useRenameSpace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => renameSpace(id, name),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["spaces"] }),
  });
}
