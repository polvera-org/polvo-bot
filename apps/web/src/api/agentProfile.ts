import type { AgentScorecardDto, AgentPauseInput, AgentProfileDto, AgentSkillDto, AgentStatusDto } from "@polvo/shared";
import { useMutation } from "@tanstack/react-query";

import { ApiError, request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";

export type AgentProfileData = AgentProfileDto;
export type AgentStatus = AgentStatusDto;
export type AgentSkill = AgentSkillDto;

const path = (id: string) => `/agents/${encodeURIComponent(id)}`;

export const getAgentProfile = (id: string) => request<AgentProfileData>(`${path(id)}/profile`);
export const listAgentStatus = async () =>
  (await request<{ items: AgentStatus[] }>("/agent-status")).items;
/** The agent's skills, name and description, as "/" in the composer offers them. */
export const listAgentSkills = async (id: string) =>
  (await request<{ items: AgentSkill[] }>(`${path(id)}/skills`)).items;
export const setAgentPaused = (id: string, body: AgentPauseInput) =>
  request<AgentStatus>(`${path(id)}/pause`, { method: "POST", body });

/**
 * True when the server refused new work because the owner paused the agent (409 with
 * `details.reason: "paused"`). The owner can fix that with one tap, so it is not a plain error.
 */
export function isPausedRefusal(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 409) return false;
  const details = err.details;
  return (
    typeof details === "object" &&
    details !== null &&
    (details as { reason?: unknown }).reason === "paused"
  );
}

export const useAgentProfile = (id: string) =>
  useSpaceQuery(["agent-profile", id], () => getAgentProfile(id), id !== "");
/** Under "agent-profile": an edit of the agent (its skills) refreshes it. */
export const useAgentSkills = (id: string) =>
  useSpaceQuery(["agent-profile", id, "skills"], () => listAgentSkills(id), id !== "");
export const useAgentStatus = () => useSpaceQuery(["agent-profile", "status"], listAgentStatus);

/** Pause or resume. Refreshes the profile and the list. */
export function usePauseAgent() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, paused }: { id: string; paused: boolean }) => setAgentPaused(id, { paused }),
    // A resumed agent picks up what was left waiting, so its chat is read again too.
    onSuccess: () => Promise.all([invalidate("agent-profile"), invalidate("threads")]),
  });
}

export const useAgentScorecard = (id: string, days: number, cursor?: string) =>
  useSpaceQuery(["agent-scorecard", id, days, cursor], () => {
    const query = new URLSearchParams({ days: String(days) });
    if (cursor) query.set("cursor", cursor);
    return request<AgentScorecardDto>(`${path(id)}/scorecard?${query}`);
  }, id !== "");
