import type {
  AgentCreateInput,
  AgentDraftInput,
  AgentDto,
  AgentEditorOptions,
  AgentHelpResult,
  AgentPatch,
  AgentProgramOption,
  AgentReviseInput,
  AgentToolOption,
  PromptVersion,
} from "@polvo/shared";
import { useMutation } from "@tanstack/react-query";

import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";

export type Agent = AgentDto;
export type { AgentEditorOptions, AgentHelpResult, AgentProgramOption, AgentToolOption, PromptVersion };

const path = (id: string) => `/agents/${encodeURIComponent(id)}`;

export const listAgents = async () => (await request<{ items: Agent[] }>("/agents")).items;
export const getAgent = (id: string) => request<Agent>(path(id));
export const createAgent = (body: AgentCreateInput) =>
  request<Agent>("/agents", { method: "POST", body });
export const updateAgent = (id: string, body: AgentPatch) =>
  request<Agent>(path(id), { method: "PATCH", body });
export const deleteAgent = (id: string) => request<void>(path(id), { method: "DELETE" });
/** Makes the agent the space's main agent: Can lead on, the main agent's skills added. */
export const makeMainAgent = (id: string) => request<Agent>(`${path(id)}/main`, { method: "POST" });

/** The saved system prompts of an agent, newest first. */
export const listPromptVersions = async (id: string) =>
  (await request<{ items: PromptVersion[] }>(`${path(id)}/prompt-versions`)).items;
/** Restores a saved prompt as a new version (the space owner only). */
export const rollbackPrompt = (id: string, versionId: string) =>
  request<Agent>(`${path(id)}/prompt-versions/${encodeURIComponent(versionId)}/rollback`, {
    method: "POST",
  });

export const useAgents = () => useSpaceQuery(["agents"], listAgents);
export const useAgent = (id: string) =>
  useSpaceQuery(["agents", id], () => getAgent(id), id !== "");

/**
 * An agent's thread changes with it (made with a chat agent, renamed, archived on delete), and so
 * may the main agent (`mainAgentId` in the space settings): it is worked out from the agents.
 */
const agentsAndChats = (invalidate: ReturnType<typeof useInvalidateSpace>) =>
  Promise.all([
    invalidate("agents"),
    invalidate("threads"),
    invalidate("team"),
    // The profile joins what an edit changes (skills, tools, program, limits, helpers).
    invalidate("agent-profile"),
    invalidate("space-settings"),
  ]).then(() => undefined);

export function useCreateAgent() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: createAgent, onSuccess: () => agentsAndChats(invalidate) });
}

export function useUpdateAgent() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: AgentPatch }) => updateAgent(id, patch),
    onSuccess: () => agentsAndChats(invalidate),
  });
}

/** Read only while the history is open: `enabled` false makes no request. */
export const usePromptVersions = (id: string, enabled: boolean) =>
  useSpaceQuery(["agents", id, "prompt-versions"], () => listPromptVersions(id), enabled && id !== "");

export function useRollbackPrompt() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, versionId }: { id: string; versionId: string }) => rollbackPrompt(id, versionId),
    onSuccess: () => agentsAndChats(invalidate),
  });
}

export function useDeleteAgent() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: deleteAgent, onSuccess: () => agentsAndChats(invalidate) });
}

/** The main agent's skills may be added to the space too, so the skills are read again. */
export function useMakeMainAgent() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: makeMainAgent,
    onSuccess: () =>
      Promise.all([agentsAndChats(invalidate), invalidate("skills")]).then(() => undefined),
  });
}

/** Writing help for the editor. Answers 503 `not_configured` when no key is set. */
export const draftAgentInstructions = (body: AgentDraftInput) =>
  request<AgentHelpResult>("/agent-editor/draft", { method: "POST", body });
export const reviseAgentInstructions = (body: AgentReviseInput) =>
  request<AgentHelpResult>("/agent-editor/revise", { method: "POST", body });

/** Tools in plain words, and the programs this machine has (switched on, installed, signed in). */
export const getAgentEditorOptions = () =>
  request<AgentEditorOptions>("/agent-editor/options");
export const useAgentEditorOptions = () =>
  useSpaceQuery(["agent-editor", "options"], getAgentEditorOptions);
