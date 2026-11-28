// What the calls module's routes share about the Voice calls plugin (`elevenlabs`): whether it can
// work in a space, and its failures in plain words. Dictation and the voice list both refuse with
// the same 409 `conflict` and `details.reason` (`off`, `no_api_key`), each in its own words.
import type { SpaceRef } from "@polvo/kernel";
import type { DictationUnavailable, VoiceAvailability } from "@polvo/shared";

import type { ApiDeps } from "../../deps.js";
import { ApiError } from "../../http/errors.js";
import { ElevenLabsControl, isElevenLabsError, type ElevenLabsControlService } from "../../plugins/registry.js";

/** One route's words for the plugin's refusals and ElevenLabs' failures. */
export interface PluginWords {
  /** The plugin is off in this space (409). */
  off: string;
  /** The plugin is on without an ElevenLabs API key (409). */
  no_api_key: string;
  /** ElevenLabs refused what was sent (its 400 or 422). */
  rejected: string;
  /** Any other ElevenLabs failure. */
  failed: string;
}

/** The plugin's service, or null when the plugin is not loaded at all. */
export const controlOf = (deps: ApiDeps): ElevenLabsControlService | null =>
  deps.kernel.services.maybe(ElevenLabsControl) ?? null;

/** The 409 for a space where the plugin cannot work, with `details.reason`. */
export const refusal = (reason: DictationUnavailable, words: PluginWords): ApiError =>
  new ApiError("conflict", words[reason], { reason });

/**
 * Whether the plugin can reach ElevenLabs in this space, and if not, why; and whether calls are on
 * (switched on, with their lock open), so the chat knows both from one request.
 */
export async function availabilityOf(deps: ApiDeps, space: SpaceRef): Promise<VoiceAvailability> {
  const control = controlOf(deps);
  if (!control) return { available: false, reason: "off", calls: false };
  try {
    const s = await control.status(space);
    return s.apiKeySaved ? { available: true, calls: s.callsOn } : { available: false, reason: "no_api_key", calls: false };
  } catch (err) {
    if (isElevenLabsError(err, "off")) return { available: false, reason: "off", calls: false };
    throw err;
  }
}

/**
 * The plugin's failures in plain words, or null for an error that is not the plugin's. The
 * plugin's own message can quote ElevenLabs; this does not. A 5xx keeps the plugin's error as its
 * cause, so the error handler's log line has it.
 */
export function pluginErrorOf(err: unknown, words: PluginWords): ApiError | null {
  if (isElevenLabsError(err, "off")) return refusal("off", words);
  if (isElevenLabsError(err, "no_api_key")) return refusal("no_api_key", words);
  const upstream = (message: string) => new ApiError("upstream_error", message, undefined, undefined, { cause: err });
  if (isElevenLabsError(err, "network")) return upstream("ElevenLabs could not be reached. Try again in a minute.");
  if (!isElevenLabsError(err, "upstream")) return null;
  const status = typeof err.details?.status === "number" ? err.details.status : 0;
  if (status === 401 || status === 403)
    return upstream("ElevenLabs refused the API key. Check it in the Voice calls plugin's settings.");
  if (status === 429) return upstream("ElevenLabs is busy with this key. Wait a minute and try again.");
  if (status === 400 || status === 422) return upstream(words.rejected);
  return upstream(words.failed);
}
