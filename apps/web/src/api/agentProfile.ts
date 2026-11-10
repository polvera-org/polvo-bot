import type { AgentPauseInput, AgentProfileDto, AgentStatusDto } from "@polvo/shared";
import { useMutation } from "@tanstack/react-query";

import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";

export type AgentProfileData = AgentProfileDto;
export type AgentStatus = AgentStatusDto;

const path = (id: string) => `/agents/${encodeURIComponent(id)}`;

export const getAgentProfile = (id: string) => request<AgentProfileData>(`${path(id)}/profile`);
export const listAgentStatus = async () =>
  (await request<{ items: AgentStatus[] }>("/agent-status")).items;
export const setAgentPaused = (id: string, body: AgentPauseInput) =>
  request<AgentStatus>(`${path(id)}/pause`, { method: "POST", body });

export const useAgentProfile = (id: string) =>
  useSpaceQuery(["agent-profile", id], () => getAgentProfile(id), id !== "");
export const useAgentStatus = () => useSpaceQuery(["agent-profile", "status"], listAgentStatus);

/** Pause or resume. Refreshes the profile and the list. */
export function usePauseAgent() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, paused }: { id: string; paused: boolean }) => setAgentPaused(id, { paused }),
    onSuccess: () => invalidate("agent-profile"),
  });
}
