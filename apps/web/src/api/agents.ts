import type {
  AgentCreateInput,
  AgentDraftInput,
  AgentDto,
  AgentHelpResult,
  AgentPatch,
  AgentReviseInput,
  AgentToolOption,
} from "@polvo/shared";
import { useMutation } from "@tanstack/react-query";

import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";

export type Agent = AgentDto;
export type { AgentHelpResult, AgentToolOption };

const path = (id: string) => `/agents/${encodeURIComponent(id)}`;

export const listAgents = async () => (await request<{ items: Agent[] }>("/agents")).items;
export const getAgent = (id: string) => request<Agent>(path(id));
export const createAgent = (body: AgentCreateInput) =>
  request<Agent>("/agents", { method: "POST", body });
export const updateAgent = (id: string, body: AgentPatch) =>
  request<Agent>(path(id), { method: "PATCH", body });
export const deleteAgent = (id: string) => request<void>(path(id), { method: "DELETE" });

export const useAgents = () => useSpaceQuery(["agents"], listAgents);
export const useAgent = (id: string) =>
  useSpaceQuery(["agents", id], () => getAgent(id), id !== "");

export function useCreateAgent() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: createAgent, onSuccess: () => invalidate("agents") });
}

export function useUpdateAgent() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: AgentPatch }) => updateAgent(id, patch),
    onSuccess: () => invalidate("agents"),
  });
}

export function useDeleteAgent() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: deleteAgent, onSuccess: () => invalidate("agents") });
}

/** Writing help for the editor. Answers 503 `not_configured` when no key is set. */
export const draftAgentInstructions = (body: AgentDraftInput) =>
  request<AgentHelpResult>("/agent-editor/draft", { method: "POST", body });
export const reviseAgentInstructions = (body: AgentReviseInput) =>
  request<AgentHelpResult>("/agent-editor/revise", { method: "POST", body });

export const getAgentEditorOptions = () =>
  request<{ tools: AgentToolOption[] }>("/agent-editor/options");
export const useAgentEditorOptions = () =>
  useSpaceQuery(["agent-editor", "options"], getAgentEditorOptions);
