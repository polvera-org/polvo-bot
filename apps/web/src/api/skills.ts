import type {
  SkillCreateInput,
  SkillDraftInput,
  SkillDraftResult,
  SkillDto,
  SkillDuplicateInput,
  SkillPatch,
} from "@polvo/shared";
import { useMutation } from "@tanstack/react-query";

import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";

export type Skill = SkillDto;
export type { SkillDraftInput, SkillDraftResult };

const path = (id: string) => `/skills/${encodeURIComponent(id)}`;

export const listSkills = async () => (await request<{ items: Skill[] }>("/skills")).items;
export const getSkill = (id: string) => request<Skill>(path(id));
export const createSkill = (body: SkillCreateInput) =>
  request<Skill>("/skills", { method: "POST", body });
export const updateSkill = (id: string, body: SkillPatch) =>
  request<Skill>(path(id), { method: "PATCH", body });
export const deleteSkill = (id: string) => request<void>(path(id), { method: "DELETE" });
/** A copy under a new name, support files included: the server copies them (the API never sends their content). */
export const duplicateSkill = (id: string, body: SkillDuplicateInput) =>
  request<Skill>(`${path(id)}/duplicate`, { method: "POST", body });

export const useSkills = () => useSpaceQuery(["skills"], listSkills);
export const useSkill = (id: string) =>
  useSpaceQuery(["skills", id], () => getSkill(id), id !== "");

/**
 * After a skill changes: the skills list, and every agent's skills (`useAgentSkills`, under
 * "agent-profile"), so the composer offers and marks the names the next run will have.
 */
const skillsAndAgents = (invalidate: ReturnType<typeof useInvalidateSpace>) =>
  Promise.all([invalidate("skills"), invalidate("agent-profile")]).then(() => undefined);

export function useCreateSkill() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: createSkill, onSuccess: () => skillsAndAgents(invalidate) });
}

export function useDuplicateSkill() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => duplicateSkill(id, { name }),
    onSuccess: () => skillsAndAgents(invalidate),
  });
}

export function useUpdateSkill() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: SkillPatch }) => updateSkill(id, patch),
    onSuccess: () => skillsAndAgents(invalidate),
  });
}

export function useDeleteSkill() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: deleteSkill, onSuccess: () => skillsAndAgents(invalidate) });
}

/** "Help me write it". Answers 503 `not_configured` when no key is set. */
export const draftSkill = (body: SkillDraftInput) =>
  request<SkillDraftResult>("/skill-editor/draft", { method: "POST", body });
