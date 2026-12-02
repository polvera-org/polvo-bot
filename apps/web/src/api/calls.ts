import {
  callRefusalSchema,
  dictationRefusalSchema,
  type CallAgent,
  type CallDetailDto,
  type CallList,
  type CallSummary,
  type CallEvent,
  type CallRefusal,
  type CallScreen,
  type CallStarted,
  type CallStartInput,
  type CallVoice,
  type CallVoices,
  type DictationResult,
  type DictationStatus,
  type DictationUnavailable,
  type VoiceAvailability,
} from "@polvo/shared";

import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { ApiError, request } from "./client";
import { useSpaceQuery } from "./hooks";
import { spaceKey } from "./queryClient";

export type { CallVoice, CallVoices, DictationStatus, DictationUnavailable };

/**
 * Voice (issue #64). Dictation: whether the composer's microphone records in this space, and the
 * words of one recording; the same answer says whether calls are on. Calls: the account's voices
 * for the agent editor, and the call itself (start, hang up; its events are `subscribeCallEvents`
 * in `sse.ts`).
 */
export const getDictationStatus = () => request<VoiceAvailability>("/dictation");

/**
 * The words of one recording (`MediaRecorder`'s blob, sent as it is with its own type). Empty
 * when nothing was heard. Rejects with a 409 whose `dictationRefusalOf` says why when the space
 * cannot take it.
 */
export const transcribeRecording = async (audio: Blob, signal?: AbortSignal) =>
  (
    await request<DictationResult>("/dictation", {
      method: "POST",
      body: audio,
      ...(signal ? { signal } : {}),
    })
  ).text;

/**
 * Whether the Voice calls plugin can reach ElevenLabs here (on, with a key): the microphone
 * records, and the agent editor shows its voice picker. `calls`: the chat shows its Call button.
 * Read when a chat or the editor opens.
 */
export const useDictationStatus = () => useSpaceQuery(["dictation"], getDictationStatus);

/** The ElevenLabs voices and the plugin's default voice. A 409 `dictationRefusalOf` says why not. */
export const getCallVoices = () => request<CallVoices>("/calls/voices");

/** The voices, read only while `enabled` (the plugin is available). */
export const useCallVoices = (enabled = true) =>
  useSpaceQuery(["calls", "voices"], getCallVoices, enabled);

/** Why dictation was refused (the plugin is off, or has no key), or null for any other failure. */
export function dictationRefusalOf(err: unknown): DictationUnavailable | null {
  if (!(err instanceof ApiError) || err.code !== "conflict") return null;
  const parsed = dictationRefusalSchema.safeParse(err.details);
  return parsed.success ? parsed.data.reason : null;
}

/* ---- the call itself (voice calls plan §8) ---- */

export type { CallAgent, CallEvent, CallRefusal, CallScreen, CallStarted, VoiceAvailability };

/**
 * Starts a call with an agent: the server makes the call session and asks ElevenLabs for a
 * conversation token. `threadId`: the chat it is placed from (its summary goes to the prompt).
 * Rejects with a 409 whose `callRefusalOf` says why when calls are off, the agent cannot be called
 * or the space has its calls going.
 */
export const startCall = (input: CallStartInput) =>
  request<CallStarted>("/calls", { method: "POST", body: input });

/**
 * Hangs up. A second one is fine. `keepalive`: sent while the tab closes (the page's `pagehide`),
 * so it still arrives; a `sendBeacon` could not carry the space header.
 */
export const endCall = (callId: string, o: { keepalive?: boolean } = {}) =>
  request<void>(`/calls/${encodeURIComponent(callId)}/end`, {
    method: "POST",
    ...(o.keepalive ? { keepalive: true } : {}),
  });

/**
 * What the owner sees now, for the talker (`PUT /calls/:id/screen`, 204): the call screen in
 * front or not, the page's area and name, the call screen's cards and the one in front. A 404 means
 * the call is over; a 429 (`ApiError.retryAfterS`) means too many reports this minute. Sent by
 * `layout/ScreenReport.tsx` when the screen changes, never on a timer.
 */
export const reportCallScreen = (callId: string, screen: CallScreen) =>
  request<void>(`/calls/${encodeURIComponent(callId)}/screen`, { method: "PUT", body: screen });

/** Why a call could not start, or null for any other failure. */
export function callRefusalOf(err: unknown): CallRefusal | null {
  if (!(err instanceof ApiError) || err.code !== "conflict") return null;
  const parsed = callRefusalSchema.safeParse(err.details);
  return parsed.success ? parsed.data.reason : null;
}

/** Whether the Call button shows: the Voice calls plugin's Calls on, from the dictation answer. */
export const useCallsOn = () => useDictationStatus().data?.calls === true;

/**
 * The call's voice, whoever provides it: the ElevenLabs browser SDK (`routes/call/voice.ts`), the
 * mock's scripted call (`mock/domains/calls.ts`), or a test's fake. The call screen knows only this.
 */
export interface CallVoiceEvents {
  /** Connected. The conversation id as the voice service reports it (the server's is what counts). */
  onConnect(conversationId: string): void;
  /** The agent started talking (`speaking`) or stopped (`listening`). */
  onMode(mode: "speaking" | "listening"): void;
  /** A finished line: the owner's as speech-to-text heard it, or the agent's. */
  onLine(role: "owner" | "agent", text: string): void;
  /** The other side ended the call (`agent`), or the connection dropped (`error`). */
  onDisconnect(why: "agent" | "error", message?: string): void;
}

/** The screen tools, by name, as ElevenLabs runs them: arguments in, a short sentence back. */
export type CallClientTools = Record<string, (args: Record<string, unknown>) => string>;

export interface CallVoiceStart {
  callId: string;
  conversationId: string;
  token: string;
  clientTools: CallClientTools;
  events: CallVoiceEvents;
}

export interface CallVoiceLink {
  setMuted(muted: boolean): void;
  /** The agent's voice in this page, 0 (silent) to 1. The conversation goes on either way. */
  setVolume(volume: number): void;
  /** How loud the agent is right now, 0 to 1. */
  level(): number;
  /** Work handed off came back: let the agent say so (the talker reads it as nobody speaking). */
  nudge(): void;
  /** Leaves the conversation. Calling it twice is fine. */
  end(): void;
}

export type CallVoiceStarter = (start: CallVoiceStart) => Promise<CallVoiceLink>;

/** Why the voice could not start: the browser refused the microphone, or nothing connected. */
export class CallVoiceError extends Error {
  readonly code: "mic_denied" | "connect_failed";
  constructor(code: "mic_denied" | "connect_failed", message: string) {
    super(message);
    this.name = "CallVoiceError";
    this.code = code;
  }
}

/* ---- the Calls list (voice calls plan §8) ---- */

export type { CallDetailDto, CallList, CallSummary };

/** Calls per page of the Calls list. */
export const CALLS_PAGE = 20;

/** One page of the space's calls, newest first; one agent's with `agentId`. */
export const listCalls = (q: { agentId?: string; before?: string; limit?: number } = {}) =>
  request<CallList>("/calls", { query: { agentId: q.agentId, before: q.before, limit: q.limit } });

/** One call: every line, and the work handed off in it with its state now. 404 once deleted. */
export const getCall = (callId: string) =>
  request<CallDetailDto>(`/calls/${encodeURIComponent(callId)}`);

/**
 * Deletes an ended call: its transcript and the work handed off in it. Refused (409) while it is
 * live or its work is still going. The card in the chat stays, marked as deleted.
 */
export const deleteCall = (callId: string) =>
  request<void>(`/calls/${encodeURIComponent(callId)}`, { method: "DELETE" });

/** An agent's calls, a page at a time ("Show more" calls `fetchNextPage`). */
export function useCalls(agentId: string) {
  const spaceId = useActiveSpaceId();
  return useInfiniteQuery({
    queryKey: spaceKey(spaceId, "calls", "list", agentId),
    queryFn: ({ pageParam }) =>
      listCalls({ agentId, limit: CALLS_PAGE, ...(pageParam ? { before: pageParam } : {}) }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: spaceId !== null && agentId !== "",
  });
}

/**
 * One call, read when `enabled` (a card in the chat reads it once, when it is drawn with work
 * still running or its transcript opened; no polling).
 */
export const useCall = (callId: string, enabled = true) =>
  useSpaceQuery(["calls", "one", callId], () => getCall(callId), enabled && callId !== "");

export function useDeleteCall() {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  return useMutation({
    mutationFn: (callId: string) => deleteCall(callId),
    onSuccess: (_v, callId) => {
      qc.removeQueries({ queryKey: spaceKey(spaceId, "calls", "one", callId) });
      void qc.invalidateQueries({ queryKey: spaceKey(spaceId, "calls", "list") });
      // The card in the chat says the call is gone.
      void qc.invalidateQueries({ queryKey: spaceKey(spaceId, "threads") });
    },
  });
}
