import {
  dictationRefusalSchema,
  type CallVoice,
  type CallVoices,
  type DictationResult,
  type DictationStatus,
  type DictationUnavailable,
} from "@polvo/shared";

import { ApiError, request } from "./client";
import { useSpaceQuery } from "./hooks";

export type { CallVoice, CallVoices, DictationStatus, DictationUnavailable };

/**
 * Voice (issue #64). Dictation: whether the composer's microphone records in this space, and the
 * words of one recording. Calls: the account's voices for the agent editor. The call screen will
 * add its routes here.
 */
export const getDictationStatus = () => request<DictationStatus>("/dictation");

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
 * records, and the agent editor shows its voice picker. Read when a chat or the editor opens.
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
