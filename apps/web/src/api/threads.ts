import {
  MAX_ATTACHMENT_BYTES,
  type AgentThreadsPage,
  type AttachmentDto,
  type ThreadCreateInput,
  type MessageCreateResult,
  type ThreadDto,
  type ThreadItem,
  type ThreadResetInput,
  type ThreadSettingsInput,
  type ThreadTranscript,
  type ThreadWorkspaceDto,
  type UnsavedWorkDetails,
  type WorkDecision,
  unsavedWorkDetails,
} from "@polvo/shared";
import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect } from "react";

import { useActiveSpaceId } from "../state/activeSpace";
import { browserTimezone } from "./chat";
import { ApiError, request } from "./client";
import { isMockTransport } from "./transport";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";
import { spaceKey } from "./queryClient";

/**
 * Threads: the one conversation with each agent, and the place each routine posts its runs. The
 * chat list reads `GET /threads`; a thread screen reads `GET /threads/:id/messages` a page at a
 * time, newest first, and follows the active run over SSE (`subscribeRun` in `sse.ts`).
 */
export type Thread = ThreadDto;
export type { ThreadItem, ThreadTranscript, UnsavedWorkDetails, WorkDecision };

const t = (id: string) => `/threads/${encodeURIComponent(id)}`;

export const listThreads = async () => (await request<{ items: Thread[] }>("/threads")).items;
export const getThread = (id: string) => request<Thread>(t(id));
/**
 * One page of the scroll. Without `before`: the newest page (with the run in flight, the current
 * conversation's session and the approvals still waiting). With `before` (the `prevCursor` of the
 * page after it): the page before that one.
 */
export const getThreadTranscript = (id: string, page: { before?: string; limit?: number } = {}) =>
  request<ThreadTranscript>(`${t(id)}/messages`, {
    query: { before: page.before, limit: page.limit },
  });
/**
 * Say something. While the agent is busy the message waits its turn: it comes back `queued`, with
 * no run, and starts one when the current run ends.
 */
export const sendThreadMessage = (id: string, text: string, attachmentIds: string[] = []) =>
  request<MessageCreateResult>(`${t(id)}/messages`, {
    method: "POST",
    body: { text, attachmentIds, timezone: browserTimezone() },
  });
/** Take back a message that is still waiting its turn. 409 once it was sent. */
export const removeQueuedMessage = (id: string, messageId: string) =>
  request<void>(`${t(id)}/messages/${encodeURIComponent(messageId)}`, { method: "DELETE" });
/** What the conversation thinks with and where it works. See `ThreadSettingsInput`. */
export const updateThreadSettings = (id: string, body: ThreadSettingsInput) =>
  request<Thread>(t(id), { method: "PATCH", body });
/** What the composer's strip shows: the program and model, and each folder with its branch. */
export const getThreadWorkspace = (id: string) =>
  request<ThreadWorkspaceDto>(`${t(id)}/workspace`);
/**
 * Deletes a chat for good, with its messages, runs and files. 409 with `reason` when it may not
 * go (`default_chat`, `protected`, `child_chat`, `lead_chat`) or is working (`busy`). A deleted
 * agent's lead chat drops its open children first; when one of them could not be stopped and
 * dropped it answers `child_busy` or `unavailable` and the chat stays.
 */
export const deleteThread = (id: string) => request<void>(t(id), { method: "DELETE" });

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const unreadable = () => reject(new ApiError(0, "unreadable", "That file could not be read"));
    reader.onload = () =>
      typeof reader.result === "string" ? resolve(reader.result) : unreadable();
    reader.onerror = unreadable;
    reader.readAsDataURL(file);
  });
}

/** The refusal of a file over the cap, the server's own words. */
export const TOO_LARGE_MESSAGE = "That file is larger than 50 MB.";

/**
 * Upload a file of any type for the next message; its id goes in `attachmentIds`. The one place
 * that knows how a file travels: multipart (`FormData`) to the real API, which streams it and
 * decides its type from the bytes; a data URL in JSON to the in-browser mock. At most 50 MB
 * (50,000,000 bytes), checked here too so a large file is not sent only to be refused. The server
 * keeps the file for the chat and serves it from `attachment.url` (with `?space=`, because an
 * `<img>` sends no headers).
 */
export async function uploadAttachment(id: string, file: File): Promise<AttachmentDto> {
  if (file.size > MAX_ATTACHMENT_BYTES)
    throw new ApiError(400, "validation_error", TOO_LARGE_MESSAGE, {
      reason: "too_large",
      limit: MAX_ATTACHMENT_BYTES,
    });
  if (isMockTransport()) {
    const dataUrl = await readAsDataUrl(file);
    return request<AttachmentDto>(`${t(id)}/attachments`, {
      method: "POST",
      body: { name: file.name || "file", dataUrl },
    });
  }
  const form = new FormData();
  form.append("file", file, file.name || "file");
  return request<AttachmentDto>(`${t(id)}/attachments`, { method: "POST", body: form });
}

/** Takes back an upload no message has sent yet (the composer's remove). */
export const deleteAttachment = (id: string, attachmentId: string) =>
  request<void>(`${t(id)}/attachments/${attachmentId}`, { method: "DELETE" });

/** The owner's answer to "there is unsaved work", sent again with the call that was refused. */
export interface WorkAnswer {
  decision: WorkDecision;
  /** With `commit`. Omitted: a message the app writes. */
  commitMessage?: string;
}

/**
 * `/clear` (hide the earlier messages and start fresh) or `compact`. `/new` is gone: another
 * conversation is another chat (`createThread`); the server answers `"new"` with 400. With unsaved
 * work and no `answer` it fails with 409: read it with `unsavedWorkOf`, ask, and call again with
 * the answer. An archived chat answers 409 `archived`.
 */
export const resetThread = (id: string, mode: ThreadResetInput["mode"], answer?: WorkAnswer) =>
  request<Thread>(`${t(id)}/reset`, { method: "POST", body: { mode, ...answer } });

/**
 * The 409 that asks "what about the unsaved work?" (from `/new`, `/clear`, or changing what the
 * conversation thinks with or where it works). Null for any other failure.
 */
export function unsavedWorkOf(err: unknown): UnsavedWorkDetails | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const parsed = unsavedWorkDetails.safeParse(err.details);
  return parsed.success ? parsed.data : null;
}
export const markThreadRead = (id: string) => request<Thread>(`${t(id)}/read`, { method: "POST" });

/* ---- many chats per agent ---- */

const agentThreads = (agentId: string) => `/agents/${encodeURIComponent(agentId)}/threads`;

/** One page of an agent's chats, newest first. `archived`: the archived ones instead. */
export const listAgentThreads = (
  agentId: string,
  q: { archived?: boolean; children?: boolean; before?: string; limit?: number } = {},
) =>
  request<AgentThreadsPage>(agentThreads(agentId), {
    query: {
      archived: q.archived === undefined ? undefined : String(q.archived),
      children: q.children === undefined ? undefined : String(q.children),
      before: q.before,
      limit: q.limit,
    },
  });
/**
 * The agent's main chat, made the first time it is asked for: an agent need not have one yet
 * (an instance whose chats were not carried over has none). Asking again answers the same chat.
 */
export const openAgentChat = (agentId: string) =>
  request<Thread>(`/agents/${encodeURIComponent(agentId)}/chat`, { method: "POST" });
/** A new chat with the agent, besides its default one. */
export const createThread = (agentId: string, body: ThreadCreateInput = {}) =>
  request<Thread>(agentThreads(agentId), { method: "POST", body });

/** Chats of one agent per page on the "All chats" screen. */
export const AGENT_THREADS_PAGE = 20;

/**
 * An agent's chats, a page at a time ("Show more" calls `fetchNextPage`). Read again as often as
 * the chat list, so a chat that starts working or gets a message shows it here too. `nextCursor`
 * is the server's `<lastActivityAt ISO>|<id>`: passed back untouched as `before`.
 */
export function useAgentThreads(agentId: string, archived: boolean) {
  const spaceId = useActiveSpaceId();
  return useInfiniteQuery({
    refetchInterval: THREADS_REFRESH_MS,
    queryKey: spaceKey(spaceId, "threads", "agent", agentId, { archived }),
    queryFn: ({ pageParam }) =>
      listAgentThreads(agentId, {
        archived,
        limit: AGENT_THREADS_PAGE,
        ...(pageParam ? { before: pageParam } : {}),
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: spaceId !== null && agentId !== "",
  });
}

/** At most this many chats in a step's chat picker. */
export const AGENT_CHAT_CHOICES = 100;

/**
 * The agent's newest open, ordinary chats for a step's chat picker, newest first. Off without one.
 * One page only: a chat missing from it is not gone (read it with `useThread`), and the main chat
 * may be older than the page (`useThreads` carries every agent's main chat).
 */
export const useAgentChatChoices = (agentId: string) =>
  useSpaceQuery(
    ["threads", "agent", agentId, "choices"],
    () =>
      listAgentThreads(agentId, { archived: false, children: false, limit: AGENT_CHAT_CHOICES }),
    agentId !== "",
  );

export function useCreateThread() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ agentId, title }: { agentId: string; title?: string }) =>
      createThread(agentId, title ? { title } : {}),
    onSuccess: () => invalidate("threads"),
  });
}

/** Get or make the agent's main chat (`openAgentChat`); the chat list then carries it. */
export function useOpenAgentChat() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: (agentId: string) => openAgentChat(agentId),
    onSuccess: () => invalidate("threads"),
  });
}

/** Rename or archive a chat that is not an agent's default one. */
export function useEditThread() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; title?: string; archived?: boolean }) =>
      updateThreadSettings(id, body),
    onSuccess: () => invalidate("threads"),
  });
}

/**
 * Deletes a chat (`deleteThread`). The chat lists read again; the deleted chat's own reads are
 * left alone (read again they would answer 404 on the screen that is leaving it).
 */
export function useDeleteThread() {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  return useMutation({
    mutationFn: (id: string) => deleteThread(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: spaceKey(spaceId, "threads"), exact: true });
      void qc.invalidateQueries({ queryKey: spaceKey(spaceId, "threads", "agent") });
    },
  });
}

/** How often the chat list asks again, so "working" and unread badges stay live without a socket. */
export const THREADS_REFRESH_MS = 4000;

/**
 * The chats of an agent whose chat the sidebar may open when its row is clicked: not archived,
 * not a child chat (its lead opened it, the owner reads it there), the agent's own. Routine
 * threads are not its.
 */
export function isAgentChat(t: Thread): boolean {
  return t.kind === "agent" && !t.archived && !t.parentThreadId;
}

/** Newest first, a missing time last; then the id, so a tie never depends on the list's order. */
const newerFirst = (a: string | null | undefined, b: string | null | undefined) =>
  (b ?? "").localeCompare(a ?? "") || 0;

/**
 * Best chat first for the sidebar's click: the one the owner was last active in (their last
 * message there), then the newest created, then the newest activity, then the id.
 */
function byOwnerActivity(a: Thread, b: Thread): number {
  const owner = newerFirst(a.lastOwnerAt, b.lastOwnerAt);
  if (owner !== 0) return owner;
  return newerFirst(a.createdAt, b.createdAt) || newerFirst(a.updatedAt, b.updatedAt) || newerFirst(a.id, b.id);
}

/**
 * The chat a plain click on the agent opens: its most recent chat by the owner's activity, from
 * the chat list already loaded (no request). `undefined`: the list has no chat of it to open, so
 * the caller asks the server for the main chat (which it makes when missing).
 */
export function lastChatOf(
  threads: readonly Thread[] | undefined,
  agentId: string,
): Thread | undefined {
  if (agentId === "") return undefined;
  return (threads ?? [])
    .filter((t) => t.agentId === agentId && isAgentChat(t))
    .sort(byOwnerActivity)[0];
}

/** Every thread of the space, newest activity first. */
export const useThreads = () => useSpaceQuery(["threads"], listThreads);

/** Lists being held by the owner (a row lifted to reorder it). While any is, the poll waits. */
let heldLists = 0;

/**
 * A reorderable list tells the poll to wait while one of its rows is lifted, so nothing refetches
 * under the owner's hand. Call with `true` on lift and `false` on drop; calls must pair.
 */
export function holdThreadsPoll(held: boolean): void {
  heldLists = Math.max(0, heldLists + (held ? 1 : -1));
}

/**
 * Keeps the thread list fresh while the app is open and visible. Mounted once, by the shell;
 * every `useThreads()` on screen then updates together.
 */
export function useKeepThreadsFresh(): void {
  const spaceId = useActiveSpaceId();
  const qc = useQueryClient();
  useInterval(
    useCallback(() => {
      if (heldLists > 0) return;
      void qc.invalidateQueries({ queryKey: spaceKey(spaceId, "threads"), exact: true });
    }, [qc, spaceId]),
    spaceId !== null ? THREADS_REFRESH_MS : null,
  );
}

export const useThread = (id: string) =>
  useSpaceQuery(["threads", id], () => getThread(id), id !== "");
/** Several threads by id, in the order asked, each read and cached as `useThread` reads it. */
export function useThreadsById(ids: readonly string[]) {
  const spaceId = useActiveSpaceId();
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: spaceKey(spaceId, "threads", id),
      queryFn: () => getThread(id),
      enabled: spaceId !== null,
    })),
  });
}
/** The newest page of a thread. Earlier pages are fetched on demand with `getThreadTranscript`. */
export const useThreadTranscript = (id: string) =>
  useSpaceQuery(["threads", id, "messages"], () => getThreadTranscript(id), id !== "");

/**
 * This thread as the chat list last read it, and when that was, to tell when the open chat is
 * behind it (#474): the list is read again every few seconds, the open chat's newest page only
 * when something asks. A chat the list does not carry is read on its own, as often.
 */
export function useListedThread(id: string): { thread: Thread | undefined; readAt: number } {
  const list = useThreads();
  const listed = list.data?.find((t) => t.id === id);
  const spaceId = useActiveSpaceId();
  const alone = useQuery({
    queryKey: spaceKey(spaceId, "threads", id),
    queryFn: () => getThread(id),
    enabled: spaceId !== null && id !== "" && list.isSuccess && listed === undefined,
    refetchInterval: THREADS_REFRESH_MS,
  });
  return listed
    ? { thread: listed, readAt: list.dataUpdatedAt }
    : { thread: alone.data, readAt: alone.dataUpdatedAt };
}

/**
 * Refetch a thread's newest page (after a run ends, to fold the live view into history). Rejects
 * when the page could not be read; the chat list is read again too, its failure not reported.
 */
export function useRefreshThread(id: string): () => Promise<void> {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  return useCallback(async () => {
    await qc.invalidateQueries({ queryKey: spaceKey(spaceId, "threads"), refetchType: "none" });
    // What a run did may have asked for an OK: the cards in the conversation show the question's
    // real state, so it is read again too (not waited for).
    void qc.invalidateQueries({ queryKey: spaceKey(spaceId, "approvals") });
    await Promise.all([
      qc.refetchQueries(
        { queryKey: spaceKey(spaceId, "threads", id, "messages") },
        { throwOnError: true },
      ),
      qc.refetchQueries({ queryKey: spaceKey(spaceId, "threads"), exact: true }),
    ]);
  }, [qc, spaceId, id]);
}

export function useSendThreadMessage(id: string) {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ text, attachmentIds }: { text: string; attachmentIds?: string[] }) =>
      sendThreadMessage(id, text, attachmentIds),
    onSuccess: () => invalidate("threads"),
  });
}

export function useRemoveQueuedMessage(id: string) {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: (messageId: string) => removeQueuedMessage(id, messageId),
    onSettled: () => invalidate("threads"),
  });
}

/**
 * The chat's setup for the composer's strip. Under the thread's key, so every change to the
 * thread (a pick applied, a run that made a branch) reads it again.
 */
export function useThreadWorkspace(id: string) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "threads", id, "workspace"),
    queryFn: () => getThreadWorkspace(id),
    enabled: spaceId !== null && id !== "",
  });
}

export function useUpdateThreadSettings(id: string) {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: (body: ThreadSettingsInput) => updateThreadSettings(id, body),
    onSuccess: () => invalidate("threads"),
  });
}

export function useResetThread(id: string) {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: (
      mode: ThreadResetInput["mode"] | { mode: ThreadResetInput["mode"]; answer?: WorkAnswer },
    ) =>
      typeof mode === "string" ? resetThread(id, mode) : resetThread(id, mode.mode, mode.answer),
    onSuccess: () => invalidate("threads"),
  });
}

export function useMarkThreadRead() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: markThreadRead, onSuccess: () => invalidate("threads") });
}

function useInterval(fn: () => void, ms: number | null) {
  useEffect(() => {
    if (ms === null) return;
    const timer = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState !== "hidden") fn();
    }, ms);
    return () => clearInterval(timer);
  }, [fn, ms]);
}
