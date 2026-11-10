import type { SkillCreateInput, SkillDto, SkillPatch } from "@polvo/shared";
import { useMutation } from "@tanstack/react-query";

import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";

export type Skill = SkillDto;

const path = (id: string) => `/skills/${encodeURIComponent(id)}`;

export const listSkills = async () => (await request<{ items: Skill[] }>("/skills")).items;
export const getSkill = (id: string) => request<Skill>(path(id));
export const createSkill = (body: SkillCreateInput) =>
  request<Skill>("/skills", { method: "POST", body });
export const updateSkill = (id: string, body: SkillPatch) =>
  request<Skill>(path(id), { method: "PATCH", body });
export const deleteSkill = (id: string) => request<void>(path(id), { method: "DELETE" });

export const useSkills = () => useSpaceQuery(["skills"], listSkills);
export const useSkill = (id: string) =>
  useSpaceQuery(["skills", id], () => getSkill(id), id !== "");

export function useCreateSkill() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: createSkill, onSuccess: () => invalidate("skills") });
}

export function useUpdateSkill() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: SkillPatch }) => updateSkill(id, patch),
    onSuccess: () => invalidate("skills"),
  });
}

export function useDeleteSkill() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: deleteSkill, onSuccess: () => invalidate("skills") });
}
