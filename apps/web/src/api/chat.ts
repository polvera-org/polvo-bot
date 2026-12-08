import {
  approvalDecidedDetails,
  type ApprovalRemember,
} from "@polvo/shared";
import type {
  ApprovalDto,
  AttachmentDto,
  CommitResult,
  MessageCreateResult,
  MessageDto,
  RunDto,
  SessionCreateInput,
  SessionDetail,
  SessionDiff,
  SessionDto,
  SessionPatchInput,
  SessionFreshness,
  SessionSyncResult,
} from "@polvo/shared";
import { useIsMutating, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { getActiveSpaceId, useActiveSpaceId } from "../state/activeSpace";
import { ApiError, apiBase, request } from "./client";
import { isMockTransport, transportFetch } from "./transport";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";
import { spaceKey } from "./queryClient";

/**
 * The engine side of chat: sessions (one conversation of a thread, or a piece of handed-off
 * work), runs, the changes a session made, and approvals. Screens talk to threads (`threads.ts`);
 * what is here acts on the session a thread is currently in.
 */
export type Session = SessionDto;
export type Approval = ApprovalDto;
export type Attachment = AttachmentDto;
export type { MessageCreateResult, MessageDto, RunDto, SessionDetail, SessionDiff };

const s = (id: string) => `/sessions/${encodeURIComponent(id)}`;
const a = (id: string) => `/approvals/${encodeURIComponent(id)}`;

/** Browser IANA zone, so the agent reads "today" in the owner's local time. */
export function browserTimezone(): string | undefined {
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

/** Absent `workspaceId`: the chat's default folder; else one of its extra folders. */
export const getSessionDiff = (id: string, workspaceId?: string) =>
  request<SessionDiff>(
    `${s(id)}/diff${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ""}`,
  );
/** Each git folder of the chat against its base branch (the server fetches at most once a minute). */
export const getSessionFreshness = (id: string) => request<SessionFreshness>(`${s(id)}/freshness`);
/** How often an open chat asks again how far its folders are from their base. */
const FRESHNESS_MS = 60_000;
/**
 * Each git folder of the conversation against its base branch: the status line's "behind" and
 * "ahead", and the Changes sheet's "Fetch and sync". One read for both, asked again once a minute.
 */
export function useSessionFreshness(sessionId: string | null) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "sessions", sessionId ?? "", "freshness"),
    queryFn: () => getSessionFreshness(sessionId!),
    enabled: spaceId !== null && sessionId !== null,
    refetchInterval: FRESHNESS_MS,
    staleTime: FRESHNESS_MS / 2,
    retry: false,
  });
}
/** Fetch the base and move a clean copy of one folder to it. Absent `workspaceId`: the default folder. */
export const syncSession = (id: string, workspaceId?: string) =>
  request<SessionSyncResult>(`${s(id)}/sync`, {
    method: "POST",
    body: workspaceId ? { workspaceId } : {},
  });
/**
 * Keep the changes. Private files are left out; `skipped` names them. `message` only when the
 * owner typed one: otherwise the server writes it (never the agent's chat reply).
 */
export const commitSession = (id: string, message?: string) =>
  request<CommitResult>(`${s(id)}/commit`, {
    method: "POST",
    body: message ? { message } : {},
  });
/**
 * Throw the changes away. When that would also drop commits made in the app, the server asks
 * first (409, `details.reason = "needs_confirm"`); call again with `confirm`.
 */
export const discardSession = (id: string, opts: { confirm?: boolean } = {}) =>
  request<Session>(`${s(id)}/discard`, {
    method: "POST",
    ...(opts.confirm ? { body: { confirm: true } } : {}),
  });
/**
 * Ask to open a pull request. Nothing leaves the machine yet: the answer is an approval that
 * says exactly what would be pushed, and it happens when that approval is approved. Without a
 * title the server has the chat's agent write the branch name, title and description.
 */
export const requestPullRequest = (id: string, title?: string, body?: string) =>
  request<Approval>(`${s(id)}/pr`, {
    method: "POST",
    body: { ...(title ? { title } : {}), ...(body ? { body } : {}) },
  });

/** Approvals still waiting (default) or with any status. */
export const listApprovals = async (status?: Approval["status"]) =>
  (await request<{ items: Approval[] }>("/approvals", { query: { status } })).items;
export const getApproval = (id: string) => request<Approval>(a(id));
/**
 * Answer an approval. The first answer wins; a second one fails with 409 and `details.status`, the
 * answer that was stored (`approvalAnsweredOf`). `remember` ("always allow") goes with approve only.
 * An approval that ran out while the owner was deciding comes back `expired`.
 */
export const decideApproval = (
  id: string,
  decision: "approve" | "deny",
  remember?: ApprovalRemember,
) =>
  request<Approval>(`${a(id)}/decision`, {
    method: "POST",
    body: { decision, ...(remember && decision === "approve" ? { remember } : {}) },
  });

/** The stored answer, when deciding failed because the approval was answered already. */
export function approvalAnsweredOf(err: unknown): Approval["status"] | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const parsed = approvalDecidedDetails.safeParse(err.details);
  return parsed.success ? parsed.data.status : null;
}

export const useSessions = () => useSpaceQuery(["sessions"], listSessions);
export const useSession = (id: string) =>
  useSpaceQuery(["sessions", id], () => getSession(id), id !== "");
export const useSessionDiff = (id: string, enabled = true, workspaceId?: string) =>
  useSpaceQuery(
    ["sessions", id, "diff", ...(workspaceId ? [workspaceId] : [])],
    () => getSessionDiff(id, workspaceId),
    id !== "" && enabled,
  );
export const useApproval = (id: string, enabled = true) =>
  useSpaceQuery(["approvals", id], () => getApproval(id), id !== "" && enabled);

/** Session actions change what the thread shows (state, changes), so both are refreshed. */
function useSessionAction<A, R>(fn: (a: A) => Promise<R>, mutationKey?: readonly string[]) {
  const invalidate = useInvalidateSpace();
  return useMutation({
    ...(mutationKey ? { mutationKey } : {}),
    mutationFn: fn,
    onSuccess: () => Promise.all([invalidate("sessions"), invalidate("threads")]),
  });
}

/**
 * Keep and "Open a pull request" wait while the agent writes the commit message or the pull
 * request text (up to 90 s). Keyed, so every button for it can show the wait and refuse a second
 * click: the changes sheet's buttons and the `/commit` and `/pr` commands send the same request.
 */
export const COMMIT_MUTATION_KEY = ["session-action", "commit"] as const;
export const PR_MUTATION_KEY = ["session-action", "pr"] as const;

/** True while a Keep (`commit`) or a pull request request (`pr`) is in flight, from any button. */
export const useSessionActionPending = (kind: "commit" | "pr"): boolean =>
  useIsMutating({ mutationKey: kind === "commit" ? COMMIT_MUTATION_KEY : PR_MUTATION_KEY }) > 0;

export const useCommitSession = () =>
  useSessionAction(
    ({ id, message }: { id: string; message?: string }) => commitSession(id, message),
    COMMIT_MUTATION_KEY,
  );
export const useDiscardSession = () =>
  useSessionAction((id: string | { id: string; confirm?: boolean }) =>
    typeof id === "string" ? discardSession(id) : discardSession(id.id, { confirm: id.confirm }),
  );

/** The 409 that says discarding would also drop commits made in the app. */
export const needsDiscardConfirm = (err: unknown): boolean =>
  err instanceof ApiError &&
  err.status === 409 &&
  typeof err.details === "object" &&
  err.details !== null &&
  (err.details as { reason?: unknown }).reason === "needs_confirm";
export const useRequestPullRequest = () =>
  useSessionAction(
    ({ id, title }: { id: string; title?: string }) => requestPullRequest(id, title),
    PR_MUTATION_KEY,
  );
export const useUpdateSession = () =>
  useSessionAction(({ id, patch }: { id: string; patch: SessionPatchInput }) =>
    updateSession(id, patch),
  );

export function useDecideApproval() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({
      id,
      decision,
      remember,
    }: {
      id: string;
      decision: "approve" | "deny";
      remember?: ApprovalRemember;
    }) => decideApproval(id, decision, remember),
    // Also on failure: a 409 means someone (or the clock) answered first, so read it again. An
    // approved publish puts a page live, so pages are read again too.
    onSettled: () =>
      Promise.all([
        invalidate("approvals"),
        invalidate("threads"),
        invalidate("sessions"),
        invalidate("pages"),
      ]),
  });
}

export function useCancelRun() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: cancelRun, onSettled: () => invalidate("threads") });
}

/* ---- a picture an agent read ---- */

/**
 * Where a picture an agent read is served: from its run's folders (`GET /runs/:id/image`), with
 * `?space=` because an `<img>` sends no headers.
 */
export function runImageUrl(runId: string, path: string): string {
  const qs = new URLSearchParams({ path });
  const space = getActiveSpaceId();
  if (space) qs.set("space", space);
  return `${apiBase()}/runs/${encodeURIComponent(runId)}/image?${qs.toString()}`;
}

/**
 * The `src` of a picture an agent read. The API serves it at `runImageUrl`, which the `<img>` loads
 * itself (lazily, cached). The mock answers inside the page, where an `<img>` cannot reach it: its
 * picture comes through the transport and is handed over as an object URL, freed when it changes.
 * `src` is null until there is one; `failed`: the mock had none (the real one says so with the
 * `<img>`'s own error).
 */
export function useRunImage(runId: string, path: string): { src: string | null; failed: boolean } {
  const url = runImageUrl(runId, path);
  const mock = isMockTransport();
  const [loaded, setLoaded] = useState<{ url: string; src: string | null } | null>(null);
  useEffect(() => {
    if (!mock) return;
    let gone = false;
    let made: string | null = null;
    const space = getActiveSpaceId();
    transportFetch(url, { headers: space ? { "x-space-id": space } : {} })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (gone) return;
        made = blob ? URL.createObjectURL(blob) : null;
        setLoaded({ url, src: made });
      })
      .catch(() => {
        if (!gone) setLoaded({ url, src: null });
      });
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [mock, url]);
  if (!mock) return { src: url, failed: false };
  const now = loaded?.url === url ? loaded : null;
  return { src: now?.src ?? null, failed: now !== null && now.src === null };
}
