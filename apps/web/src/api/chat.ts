import type {
  CommitResult,
  MessageCreateResult,
  MessageDto,
  PullRequestResult,
  RunDto,
  SessionCreateInput,
  SessionDetail,
  SessionDiff,
  SessionDto,
  SessionPatchInput,
} from "@polvo/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { useActiveSpaceId } from "../state/activeSpace";
import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";
import { spaceKey } from "./queryClient";

export type Session = SessionDto;
export type { MessageCreateResult, MessageDto, RunDto, SessionDetail, SessionDiff };

const s = (id: string) => `/sessions/${encodeURIComponent(id)}`;

/** Browser IANA zone, so the agent reads "today" in the owner's local time. */
function browserTimezone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

export const listSessions = async () => (await request<{ items: Session[] }>("/sessions")).items;
export const createSession = (body: SessionCreateInput) =>
  request<Session>("/sessions", { method: "POST", body });
export const getSession = (id: string) => request<SessionDetail>(s(id));
export const updateSession = (id: string, body: SessionPatchInput) =>
  request<Session>(s(id), { method: "PATCH", body });
export const sendMessage = (sessionId: string, text: string) =>
  request<MessageCreateResult>(`${s(sessionId)}/messages`, {
    method: "POST",
    body: { text, timezone: browserTimezone() },
  });
export const cancelRun = (runId: string) =>
  request<RunDto>(`/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });
/** Answer an approval request. 409 when the run is no longer waiting on it. */
export const decideApproval = (runId: string, approvalId: string, decision: "approve" | "deny") =>
  request<{ approvalId: string; decision: "approve" | "deny" }>(
    `/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(approvalId)}`,
    { method: "POST", body: { decision } },
  );
export const getSessionDiff = (id: string) => request<SessionDiff>(`${s(id)}/diff`);
export const commitSession = (id: string, message: string) =>
  request<CommitResult>(`${s(id)}/commit`, { method: "POST", body: { message } });
export const discardSession = (id: string) =>
  request<Session>(`${s(id)}/discard`, { method: "POST" });
export const openPullRequest = (id: string, title: string, body?: string) =>
  request<PullRequestResult>(`${s(id)}/pr`, { method: "POST", body: { title, body } });

export const useSessions = () => useSpaceQuery(["sessions"], listSessions);
export const useSession = (id: string) =>
  useSpaceQuery(["sessions", id], () => getSession(id), id !== "");
export const useSessionDiff = (id: string, enabled = true) =>
  useSpaceQuery(["sessions", id, "diff"], () => getSessionDiff(id), id !== "" && enabled);

/** New session with an agent + its first prompt. Resolves to the session (navigate to it). */
export function useStartSession() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: async (input: { agentId: string; text: string; workspaceId?: string | null }) => {
      const session = await createSession({
        agentId: input.agentId,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
      });
      const sent = await sendMessage(session.id, input.text);
      return { session, ...sent };
    },
    onSuccess: () => invalidate("sessions"),
  });
}

export function useSendMessage(sessionId: string) {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: (text: string) => sendMessage(sessionId, text),
    onSuccess: () => invalidate("sessions"),
  });
}

/** Refetch a session's detail (after a run ends, to fold the live view into history). */
export function useRefreshSession(id: string): () => Promise<void> {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  return useCallback(async () => {
    await qc.invalidateQueries({ queryKey: spaceKey(spaceId, "sessions") });
    await qc.refetchQueries({ queryKey: spaceKey(spaceId, "sessions", id) });
  }, [qc, spaceId, id]);
}

function useSessionAction<A, R>(fn: (a: A) => Promise<R>) {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: fn, onSuccess: () => invalidate("sessions") });
}

export const useCommitSession = () =>
  useSessionAction(({ id, message }: { id: string; message: string }) =>
    commitSession(id, message),
  );
export const useDiscardSession = () => useSessionAction(discardSession);
export const useOpenPullRequest = () =>
  useSessionAction(({ id, title }: { id: string; title: string }) => openPullRequest(id, title));
export const useUpdateSession = () =>
  useSessionAction(({ id, patch }: { id: string; patch: SessionPatchInput }) =>
    updateSession(id, patch),
  );
