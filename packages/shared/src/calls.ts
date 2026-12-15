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

/**
 * A hand-off as the call screen shows it: running, done, failed, or stopped before it finished
 * (the talker's `stop_work`, the call ending, or the owner's Stop on its run).
 */
export const CALL_TASK_STATES = ["running", "done", "failed", "stopped"] as const;
export const callTaskState = z.enum(CALL_TASK_STATES);
export type CallTaskState = z.infer<typeof callTaskState>;

export const callEventSchema = z.discriminatedUnion("type", [
  /** The talker has the owner's words and is working on a reply. */
  z.object({ type: z.literal("thinking") }),
  /** A screen tool was handed back to ElevenLabs for the page to run. */
  z.object({ type: z.literal("tool"), callId: z.string(), name: z.string() }),
  /** Work handed to the agent started, finished, failed or was stopped. */
  z.object({ type: z.literal("task"), id: z.string(), state: callTaskState, title: z.string() }),
  /**
   * Work handed off from the call asks for the owner's OK (`waiting`): the call screen shows the
   * app's approval card for approval `id` (read with `GET /api/approvals/:id`, answered through the
   * approval routes). `waiting: false`: it was answered, ran out or was cancelled. `title` is the
   * approval's action ("Run a command"). `agent`: the name of the agent that asks, when it is not
   * the call's own agent (one the hand-off delegated to). The talker is told, and can never answer
   * it.
   */
  z.object({
    type: z.literal("approval"),
    id: z.string(),
    title: z.string(),
    waiting: z.boolean(),
    agent: z.string().optional(),
  }),
  /** One turn's times: to the first word (null: no word) and to its end, in milliseconds. */
  z.object({
    type: z.literal("timing"),
    ttftMs: z.number().int().nonnegative().nullable(),
    totalMs: z.number().int().nonnegative(),
  }),
  /**
   * The talker ended the call with `end_call` (the owner said goodbye) and its last reply, the
   * goodbye, has all been sent to the voice. The page hangs up as its Hang up button does, once the
   * agent has finished speaking, and at most {@link CALL_ENDING_WAIT_MS} after this event. A page
   * that is gone leaves the call to the server's own end paths (the reaper).
   */
  z.object({ type: z.literal("ending") }),
  /** The call is over (hung up, or the plugin was switched off). The last event. */
  z.object({ type: z.literal("ended") }),
]);
export type CallEvent = z.infer<typeof callEventSchema>;

/** After an `ending` event, the longest the page waits for the agent to finish speaking before it hangs up. */
export const CALL_ENDING_WAIT_MS = 8_000;
/** After an `ending` event, how long the page waits for the goodbye to start being spoken; none by then, it hangs up. */
export const CALL_ENDING_START_MS = 2_500;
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

// --- the call itself (voice calls plan §8, ticket 8) ------------------------------------------
//
// `POST /api/calls` starts a call with an agent, `GET /api/calls/:id/events` follows it (SSE of
// `CallEvent`s, closing after `ended`), `POST /api/calls/:id/end` hangs up. The call's id is its
// call session's id. The transcript is written on the server by the talker, not sent by the page.

/** Live calls one space may have at once. A call the page lost is ended by the server's reaper. */
export const MAX_LIVE_CALLS = 2;

/**
 * `GET /api/dictation`, with whether calls are on as well: the chat reads both in one request.
 * `calls`: the Voice calls plugin's "Calls on" is switched on and its lock is open, so the chat
 * shows the Call button.
 */
export const voiceAvailabilitySchema = dictationStatusSchema.extend({ calls: z.boolean() });
export type VoiceAvailability = z.infer<typeof voiceAvailabilitySchema>;

/** `POST /api/calls`: the agent to call, and the chat the call is placed from (its card lands there after the hang-up). */
export const callStartInput = z.object({
  agentId: z.uuid(),
  threadId: z.uuid().optional(),
});
export type CallStartInput = z.infer<typeof callStartInput>;

/** The agent called, as the call screen draws it (`@polvo/character`). */
export const callAgentSchema = z.object({
  id: z.string(),
  name: z.string(),
  avatarSeed: z.string().nullable(),
  /** As saved. Null, `polvo`, `dither` or an unknown id: drawn as `silhouette`. */
  characterStyle: z.string().nullable(),
  /** The style's stored look. Null: the look from the seed (else the name). */
  characterLook: z.record(z.string(), z.unknown()).nullable(),
});
export type CallAgent = z.infer<typeof callAgentSchema>;

/**
 * `POST /api/calls` (201): the call's id (its call session), ElevenLabs' conversation id and the
 * WebRTC conversation token the browser SDK starts with. The token is for this one conversation.
 */
export const callStartSchema = z.object({
  callId: z.string(),
  conversationId: z.string(),
  token: z.string(),
  agent: callAgentSchema,
});
export type CallStarted = z.infer<typeof callStartSchema>;

/**
 * Why `POST /api/calls` refused (409 `conflict`, `details.reason`): calls are not on in this space
 * (`calls_off`), the agent takes no direct chat or is paused, the space already has
 * {@link MAX_LIVE_CALLS} live calls (`too_many_calls`), or no fast-model key this agent may use is
 * found (`no_key`). The message says it in plain words.
 */
export const CALL_REFUSALS = ["calls_off", "no_direct_chat", "paused", "too_many_calls", "no_key"] as const;
export const callRefusalSchema = z.object({ reason: z.enum(CALL_REFUSALS) });
export type CallRefusal = z.infer<typeof callRefusalSchema>["reason"];

// --- the Calls list and one call (voice calls plan §8, ticket 10) -----------------------------
//
// `GET /api/calls` lists the space's calls, newest first (one agent's with `agentId`), a page at a
// time. `GET /api/calls/:id` reads one: its transcript and the work handed off in it, each with its
// state now. `DELETE /api/calls/:id` deletes an ended call with its transcript and that work
// (refused while it is live, or while its work is still going).

/** Calls per page of `GET /api/calls` when `limit` is not given. */
export const CALLS_PAGE_SIZE = 30;

/** `GET /api/calls?agentId=&before=&limit=` */
export const callListQuery = z.object({
  agentId: z.uuid().optional(),
  /** `nextCursor` of the previous page. */
  before: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(CALLS_PAGE_SIZE),
});
export type CallListQuery = z.input<typeof callListQuery>;

/** One finished line of a call: who spoke, when (ISO), and what was heard or said. */
export const callLineSchema = z.object({
  id: z.string(),
  speaker: z.enum(["owner", "agent"]),
  at: z.string(),
  text: z.string(),
});
export type CallLineDto = z.infer<typeof callLineSchema>;

/** Work handed off in a call: its child session, and the state of its latest run now. */
export const callTaskSchema = z.object({
  sessionId: z.string(),
  title: z.string(),
  state: callTaskState,
});
export type CallTaskDto = z.infer<typeof callTaskSchema>;

/**
 * A call as the Calls list shows it. `endedAt` and `durationMs` are null while it is live.
 * `firstWords`: the start of its first line, empty when nothing was said.
 */
export const callSummarySchema = z.object({
  id: z.string(),
  agentId: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  live: z.boolean(),
  firstWords: z.string(),
  taskCount: z.number().int().nonnegative(),
});
export type CallSummary = z.infer<typeof callSummarySchema>;

/** `GET /api/calls` */
export const callListSchema = z.object({
  items: z.array(callSummarySchema),
  nextCursor: z.string().nullable(),
});
export type CallList = z.infer<typeof callListSchema>;

/** `GET /api/calls/:id`: the call, every line in order, and the work handed off in it. */
export const callDetailSchema = callSummarySchema.extend({
  lines: z.array(callLineSchema),
  tasks: z.array(callTaskSchema),
});
export type CallDetailDto = z.infer<typeof callDetailSchema>;

// --- what is on the owner's screen (issue #64, round 2): `PUT /api/calls/:id/screen` ----------
//
// The web app tells the talker what the owner sees while a call is live: whether the call screen
// is in front, which area of the app they are in and its name (never what the page holds), the
// cards on the call screen in order, and which one is in front. The server keeps the latest report
// in the live call's memory only: never stored, never logged, gone at the hang-up. Each turn's
// prompt then says it in a few lines, with every name the app sent fenced as data.

/** The app's areas, as its routes are split (`apps/web/src/routes/<area>/`); `home` is `/`. */
export const CALL_SCREEN_AREAS = [
  "home",
  "chat",
  "call",
  "agents",
  "team",
  "office",
  "review",
  "automations",
  "skills",
  "plugins",
  "market",
  "github",
  "settings",
  "other",
] as const;
export type CallScreenArea = (typeof CALL_SCREEN_AREAS)[number];

/** The kinds of card the screen tools put up: `show_page` and `show_sources`. */
export const CALL_CARD_KINDS = ["page", "sources"] as const;
export type CallCardKind = (typeof CALL_CARD_KINDS)[number];

/** The most cards one report lists. */
export const MAX_CALL_SCREEN_CARDS = 12;
/** The longest page name, card title and card id a report may carry, in characters. */
export const MAX_CALL_SCREEN_LABEL = 80;
export const MAX_CALL_CARD_TITLE = 120;
export const MAX_CALL_CARD_ID = 64;
/** The largest report body the route reads, in bytes. A full report is well under it. */
export const MAX_CALL_SCREEN_BYTES = 8 * 1024;
/**
 * Reports one call may send per minute. Send on a change (a card shown or closed, another card in
 * front, the owner moving to another page or back), not on a timer.
 */
export const CALL_SCREEN_REPORTS_PER_MINUTE = 30;

export const callScreenCardSchema = z.strictObject({
  id: z.string().min(1).max(MAX_CALL_CARD_ID),
  kind: z.enum(CALL_CARD_KINDS),
  title: z.string().max(MAX_CALL_CARD_TITLE),
});
export type CallScreenCard = z.infer<typeof callScreenCardSchema>;

/**
 * `PUT /api/calls/:id/screen` (204): what the owner sees now. `onCallScreen`: the call screen is
 * the page in front. `page`: where they are, by area and the name the top bar shows ("Chat with
 * Mila", "Tasks"), never the page's contents. `cards`: the call screen's cards in the order they
 * came. `focusedCardId`: the card in front, or null; an id not among `cards` counts as none.
 */
export const callScreenSchema = z.strictObject({
  onCallScreen: z.boolean(),
  page: z.strictObject({
    area: z.enum(CALL_SCREEN_AREAS),
    label: z.string().max(MAX_CALL_SCREEN_LABEL),
  }),
  cards: z.array(callScreenCardSchema).max(MAX_CALL_SCREEN_CARDS),
  focusedCardId: z.string().min(1).max(MAX_CALL_CARD_ID).nullable(),
});
export type CallScreen = z.infer<typeof callScreenSchema>;
