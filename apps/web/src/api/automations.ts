import type {
  AutomationDto,
  AutomationInput,
  AutomationNodeType,
  AutomationPatch,
  AutomationRunDto,
} from "@polvo/shared";
import { useMutation } from "@tanstack/react-query";

import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";

export type Automation = AutomationDto;
export type AutomationRun = AutomationRunDto;
export type { AutomationNodeType };

const path = (id: string) => `/automations/${encodeURIComponent(id)}`;

export const listAutomations = async () =>
  (await request<{ items: Automation[] }>("/automations")).items;
export const listNodeTypes = async () =>
  (await request<{ items: AutomationNodeType[] }>("/automations/node-types")).items;
export const getAutomation = (id: string) => request<Automation>(path(id));
export const createAutomation = (body: AutomationInput) =>
  request<Automation>("/automations", { method: "POST", body });
export const updateAutomation = (id: string, body: AutomationPatch) =>
  request<Automation>(path(id), { method: "PATCH", body });
export const deleteAutomation = (id: string) => request<void>(path(id), { method: "DELETE" });
export const runAutomation = (id: string) =>
  request<AutomationRun>(`${path(id)}/run`, { method: "POST" });
export const listAutomationRuns = async (id: string) =>
  (await request<{ items: AutomationRun[] }>(`${path(id)}/runs`)).items;
export const getAutomationRun = (runId: string) =>
  request<AutomationRun>(`/automation-runs/${encodeURIComponent(runId)}`);

export const useAutomations = () => useSpaceQuery(["automations"], listAutomations);
export const useNodeTypes = () => useSpaceQuery(["automations", "node-types"], listNodeTypes);
export const useAutomation = (id: string) =>
  useSpaceQuery(["automations", id], () => getAutomation(id), id !== "");
export const useAutomationRuns = (id: string) =>
  useSpaceQuery(["automations", id, "runs"], () => listAutomationRuns(id), id !== "");

export function useCreateAutomation() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: createAutomation, onSuccess: () => invalidate("automations") });
}

export function useUpdateAutomation() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: AutomationPatch }) =>
      updateAutomation(id, patch),
    onSuccess: () => invalidate("automations"),
  });
}

export function useDeleteAutomation() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: deleteAutomation, onSuccess: () => invalidate("automations") });
}

export function useRunAutomation() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: runAutomation, onSuccess: () => invalidate("automations") });
}
