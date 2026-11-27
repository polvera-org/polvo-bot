import {
  isDictationType,
  MAX_DICTATION_BYTES,
  type DictationStatus,
  type DictationUnavailable,
} from "@polvo/shared";

import { HttpError, route } from "../http";

/**
 * Stand-in for dictation (issue #64): no ElevenLabs, a fixed sentence after a short wait. The real
 * route needs the Voice calls plugin switched on with a key; `setDictationMock("off")` (or
 * `"no_api_key"`) plays a space without it. In a browser on the mock, the same switch is the
 * localStorage key `polvo.mock.dictation` (`off` or `no_api_key`; anything else is on), read on
 * every request.
 */
export const MOCK_TRANSCRIPT = "Can you check the dates on the second page?";

export type DictationMock = "on" | DictationUnavailable;

let state: DictationMock = "on";

export const setDictationMock = (s: DictationMock): void => {
  state = s;
};

const STORAGE_KEY = "polvo.mock.dictation";

function current(): DictationMock {
  try {
    const stored = typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
    if (stored === "off" || stored === "no_api_key") return stored;
  } catch {
    // ignore: no storage, so the switch in memory decides
  }
  return state;
}

const REFUSALS: Record<DictationUnavailable, string> = {
  off: "Voice input needs the Voice calls plugin. Switch it on in its settings.",
  no_api_key:
    "Voice input needs an ElevenLabs API key. Add it in the Voice calls plugin's settings.",
};

export const routes = [
  route("GET", "/dictation", (ctx): DictationStatus => {
    ctx.space();
    const s = current();
    return s === "on" ? { available: true } : { available: false, reason: s };
  }),

  route("POST", "/dictation", async (ctx) => {
    ctx.space();
    const s = current();
    if (s !== "on") throw new HttpError("conflict", REFUSALS[s], { reason: s });
    const audio = ctx.body;
    if (!(audio instanceof Blob) || !isDictationType(audio.type))
      throw new HttpError("validation_error", "Send the recording as WebM, Ogg or MP4 audio.");
    if (audio.size > MAX_DICTATION_BYTES)
      throw new HttpError(
        "validation_error",
        "That recording is larger than 10 MB. Record a shorter one.",
      );
    if (audio.size === 0)
      throw new HttpError("validation_error", "The recording is empty. Record again.");
    await new Promise<void>((done) => ctx.later(700, done));
    return { text: MOCK_TRANSCRIPT };
  }),
];
