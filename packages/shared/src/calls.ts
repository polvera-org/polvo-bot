import { z } from "zod";

/**
 * Voice (issue #64). Dictation: the composer's microphone records in the browser, sends the
 * recording once when the owner stops, and gets the words back as text for the box. Nothing is
 * sent as a message: the owner still presses Send. The Voice calls plugin (`elevenlabs`) does the
 * speech-to-text with its own API key, which never leaves the server. Routes: `GET` and
 * `POST /api/dictation`, in the active space.
 *
 * Calls (docs/plans/polvo-voice-calls.md): each step of the voice flow keeps its shapes in its
 * own block below.
 */

/**
 * What a browser's `MediaRecorder` makes, by media type without parameters: WebM/Opus (Chrome,
 * Edge, newer Safari and Firefox), Ogg/Opus (Firefox), MP4/AAC (Safari). The recording is the raw
 * request body with one of these as its content type (`audio/webm;codecs=opus` is fine).
 */
export const DICTATION_MEDIA_TYPES = ["audio/webm", "audio/ogg", "audio/mp4"] as const;
export type DictationMediaType = (typeof DICTATION_MEDIA_TYPES)[number];

/** The largest recording the server takes. */
export const MAX_DICTATION_BYTES = 10 * 1024 * 1024;

/**
 * The longest recording the composer makes: it stops by itself here. At the bit rate it asks for
 * (`DICTATION_BITS_PER_SECOND`) that is under 2.5 MB, well inside {@link MAX_DICTATION_BYTES}
 * even where a browser ignores the request and records at 256 kbit/s.
 */
export const MAX_DICTATION_MS = 5 * 60_000;

/** The audio bit rate the composer asks `MediaRecorder` for. Speech needs no more. */
export const DICTATION_BITS_PER_SECOND = 64_000;

/** Why dictation cannot work in this space: the plugin is off, or it has no ElevenLabs key. */
export const DICTATION_UNAVAILABLE = ["off", "no_api_key"] as const;
export const dictationUnavailable = z.enum(DICTATION_UNAVAILABLE);
export type DictationUnavailable = z.infer<typeof dictationUnavailable>;

/** `GET /api/dictation`: whether the microphone records, and if not, why. */
export const dictationStatusSchema = z.object({
  available: z.boolean(),
  reason: dictationUnavailable.optional(),
});
export type DictationStatus = z.infer<typeof dictationStatusSchema>;

/** `POST /api/dictation`: the words heard. Empty when nothing was heard. */
export const dictationResultSchema = z.object({ text: z.string() });
export type DictationResult = z.infer<typeof dictationResultSchema>;

/**
 * `details` of the 409 `POST /api/dictation` answers when dictation cannot work in the space, so
 * the app can say why and point to the plugin's settings.
 */
export const dictationRefusalSchema = z.object({ reason: dictationUnavailable });
export type DictationRefusal = z.infer<typeof dictationRefusalSchema>;

/** The media type of a `Content-Type` header without its parameters, lower case. */
export const mediaTypeOf = (contentType: string | null | undefined): string =>
  (contentType ?? "").split(";")[0]!.trim().toLowerCase();

/** Whether a content type is one {@link DICTATION_MEDIA_TYPES} takes. */
export const isDictationType = (contentType: string | null | undefined): boolean =>
  (DICTATION_MEDIA_TYPES as readonly string[]).includes(mediaTypeOf(contentType));

// --- call page events (the talker, voice calls plan §6) ----------------------------------------
//
// What the talker tells the call screen while a call is live, one event at a time, in order. The
// screen tools themselves do not travel here: the talker hands them back to ElevenLabs as function
// calls, and the page runs them through ElevenLabs' client tools. `tool` only says one was handed
// back, for the screen's "using a tool" state.

/** A finished or running hand-off, as the call screen shows it. */
export const CALL_TASK_STATES = ["running", "done", "failed"] as const;
export const callTaskState = z.enum(CALL_TASK_STATES);
export type CallTaskState = z.infer<typeof callTaskState>;

export const callEventSchema = z.discriminatedUnion("type", [
  /** The talker has the owner's words and is working on a reply. */
  z.object({ type: z.literal("thinking") }),
  /** A screen tool was handed back to ElevenLabs for the page to run. */
  z.object({ type: z.literal("tool"), callId: z.string(), name: z.string() }),
  /** Work handed to the agent started, finished or failed. */
  z.object({ type: z.literal("task"), id: z.string(), state: callTaskState, title: z.string() }),
  /** One turn's times: to the first word (null: no word) and to its end, in milliseconds. */
  z.object({
    type: z.literal("timing"),
    ttftMs: z.number().int().nonnegative().nullable(),
    totalMs: z.number().int().nonnegative(),
  }),
  /** The call is over (hung up, or the plugin was switched off). The last event. */
  z.object({ type: z.literal("ended") }),
]);
export type CallEvent = z.infer<typeof callEventSchema>;
export type CallEventType = CallEvent["type"];

// --- voices (the agent editor's picker): `GET /api/calls/voices` ------------------------------

/**
 * One ElevenLabs voice, for the agent editor's picker. `previewUrl`: a short public sample on
 * ElevenLabs' CDN (HTTPS only; null when ElevenLabs gives none), played by the browser directly.
 */
export const callVoiceSchema = z.object({
  voiceId: z.string(),
  name: z.string(),
  /** ElevenLabs' kind of voice: `premade`, `cloned`, `generated`, `professional`. */
  category: z.string().nullable(),
  previewUrl: z.string().nullable(),
});
export type CallVoice = z.infer<typeof callVoiceSchema>;

/**
 * `GET /api/calls/voices`: the account's voices, in ElevenLabs' order. `truncated`: the account has
 * more than the plugin reads (500). `defaultVoiceId`: the plugin's Default voice setting, which an
 * agent with no voice of its own speaks with; null when it is not set. Refused with the 409
 * `conflict` of dictation (`details` as {@link dictationRefusalSchema}) when the plugin is off or
 * has no key.
 */
export const callVoicesSchema = z.object({
  items: z.array(callVoiceSchema),
  truncated: z.boolean(),
  defaultVoiceId: z.string().nullable(),
});
export type CallVoices = z.infer<typeof callVoicesSchema>;
