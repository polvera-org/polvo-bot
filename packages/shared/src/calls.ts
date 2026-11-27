import { z } from "zod";

/**
 * Voice calls (docs/plans/polvo-voice-calls.md). Shapes the calls routes and the call screen share.
 * Each step of the voice flow keeps its schemas in its own block below, so parallel steps merge
 * cleanly.
 */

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
