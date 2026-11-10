import type {
  MessageCreateResult,
  ThreadDto,
  ThreadItem,
  ThreadResetInput,
  ThreadTranscript,
} from "@polvo/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";

import { useActiveSpaceId } from "../state/activeSpace";
import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";
import { spaceKey } from "./queryClient";

/**
 * Threads: the one conversation with each agent, and the place each routine posts its runs. The
 * chat list reads `GET /threads`; a thread screen reads `GET /threads/:id/messages` and follows
 * the active run over SSE (`subscribeRun` in `sse.ts`).
 */
export type Thread = ThreadDto;
export type { ThreadItem, ThreadTranscript };

const t = (id: string) => `/threads/${encodeURIComponent(id)}`;

function browserTimezone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

export const listThreads = async () => (await request<{ items: Thread[] }>("/threads")).items;
export const getThread = (id: string) => request<Thread>(t(id));
export const getThreadTranscript = (id: string) => request<ThreadTranscript>(`${t(id)}/messages`);
export const sendThreadMessage = (id: string, text: string) =>
  request<MessageCreateResult>(`${t(id)}/messages`, {
    method: "POST",
    body: { text, timezone: browserTimezone() },
  });
/** `/new` (keep the earlier messages above a divider) or `/clear` (hide them too). */
export const resetThread = (id: string, mode: ThreadResetInput["mode"]) =>
  request<Thread>(`${t(id)}/reset`, { method: "POST", body: { mode } });
export const markThreadRead = (id: string) => request<Thread>(`${t(id)}/read`, { method: "POST" });

/** How often the chat list asks again, so "working" and unread badges stay live without a socket. */
export const THREADS_REFRESH_MS = 4000;

/** Every thread of the space, newest activity first. */
export const useThreads = () => useSpaceQuery(["threads"], listThreads);

/**
 * Keeps the thread list fresh while the app is open and visible. Mounted once, by the shell;
 * every `useThreads()` on screen then updates together.
 */
export function useKeepThreadsFresh(): void {
  const spaceId = useActiveSpaceId();
  const qc = useQueryClient();
  useInterval(
    useCallback(() => {
      void qc.invalidateQueries({ queryKey: spaceKey(spaceId, "threads"), exact: true });
    }, [qc, spaceId]),
    spaceId !== null ? THREADS_REFRESH_MS : null,
  );
}

export const useThread = (id: string) =>
  useSpaceQuery(["threads", id], () => getThread(id), id !== "");
export const useThreadTranscript = (id: string) =>
  useSpaceQuery(["threads", id, "messages"], () => getThreadTranscript(id), id !== "");

/** Refetch a thread's scroll (after a run ends, to fold the live view into history). */
export function useRefreshThread(id: string): () => Promise<void> {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  return useCallback(async () => {
    await qc.invalidateQueries({ queryKey: spaceKey(spaceId, "threads"), refetchType: "none" });
    await Promise.all([
      qc.refetchQueries({ queryKey: spaceKey(spaceId, "threads", id, "messages") }),
      qc.refetchQueries({ queryKey: spaceKey(spaceId, "threads"), exact: true }),
    ]);
  }, [qc, spaceId, id]);
}

export function useSendThreadMessage(id: string) {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: (text: string) => sendThreadMessage(id, text),
    onSuccess: () => invalidate("threads"),
  });
}

export function useResetThread(id: string) {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: (mode: ThreadResetInput["mode"]) => resetThread(id, mode),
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
