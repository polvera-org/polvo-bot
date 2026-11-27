// What the talker says itself when the model cannot answer: plain spoken lines, never a broken
// stream (ElevenLabs would retry it, then drop the call). The line for a slow model is in
// `guard.ts`. Each names what to do next, and none carries a code or a key.
import type { FastModelErrorCode } from "@polvo/kernel";

export const NO_KEY_LINE =
  "I can't answer right now: there is no key for my voice model. Add an OpenRouter key under Keys and logins, then call again.";
export const BUDGET_LINE =
  "I've used up my budget for the week, so I can't answer on this call. The budget can be raised in my settings.";
export const NO_MODEL_LINE =
  "I can't answer right now: the voice model is not available in this Polvo.";
export const LOST_LINE =
  "Sorry, I lost my train of thought for a second. Could you say that again?";

/** What `ask_agent` answers where work cannot be handed off: no runs service, no call session. */
export const HAND_OFF_NOT_AVAILABLE =
  "Handing work off from this call is not available. Tell the owner in one sentence that you cannot start that work from the call, and offer to talk it through now instead.";

/** Why a turn got no words from the model: the service's code, or no service at all. */
export type TurnFailure = FastModelErrorCode | "no_service";

/** The line for a model call that failed before it said anything. */
export function lineFor(code: TurnFailure): string {
  if (code === "no_key") return NO_KEY_LINE;
  if (code === "budget") return BUDGET_LINE;
  if (code === "no_service") return NO_MODEL_LINE;
  return LOST_LINE;
}
