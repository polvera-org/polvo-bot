import {
  dictationRefusalSchema,
  type DictationResult,
  type DictationStatus,
  type DictationUnavailable,
} from "@polvo/shared";

import { ApiError, request } from "./client";
import { useSpaceQuery } from "./hooks";

export type { DictationStatus, DictationUnavailable };

/**
 * Voice (issue #64). Dictation only for now: whether the composer's microphone records in this
 * space, and the words of one recording. Calls will add their routes here.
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

/** Whether the microphone records here. Read when a chat opens. */
export const useDictationStatus = () => useSpaceQuery(["dictation"], getDictationStatus);

/** Why dictation was refused (the plugin is off, or has no key), or null for any other failure. */
export function dictationRefusalOf(err: unknown): DictationUnavailable | null {
  if (!(err instanceof ApiError) || err.code !== "conflict") return null;
  const parsed = dictationRefusalSchema.safeParse(err.details);
  return parsed.success ? parsed.data.reason : null;
}
