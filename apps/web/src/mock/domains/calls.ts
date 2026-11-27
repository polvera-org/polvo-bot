import {
  isDictationType,
  MAX_DICTATION_BYTES,
  type CallVoice,
  type CallVoices,
  type DictationStatus,
  type DictationUnavailable,
} from "@polvo/shared";

import { HttpError, route } from "../http";
import { T, type PluginStateRow } from "../types";
import { inSpace } from "./util";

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

/**
 * Stand-in for `GET /api/calls/voices`: a dozen voices and a default from the Voice calls plugin's
 * `defaultVoice` setting in this space (none set: Rachel). Refused like dictation when the switch
 * above says the plugin is off or has no key. `setVoicesMock` (or the localStorage key
 * `polvo.mock.voices`: `empty`, `error`, `truncated`) plays the other states. The samples are short
 * tones made here, so the mock reaches no CDN.
 */
export type VoicesMock = "ok" | "empty" | "error" | "truncated";

let voicesState: VoicesMock = "ok";

export const setVoicesMock = (s: VoicesMock): void => {
  voicesState = s;
};

const VOICES_KEY = "polvo.mock.voices";

function voicesNow(): VoicesMock {
  try {
    const stored = typeof localStorage === "undefined" ? null : localStorage.getItem(VOICES_KEY);
    if (stored === "empty" || stored === "error" || stored === "truncated") return stored;
  } catch {
    // ignore: no storage, so the switch in memory decides
  }
  return voicesState;
}

export const MOCK_DEFAULT_VOICE = "mock_voice_rachel";

/** Name, category and the pitch of its sample (Hz; 0: no sample). */
const VOICES: [string, string, number][] = [
  ["Rachel", "premade", 262],
  ["Adam", "premade", 294],
  ["Bella", "premade", 330],
  ["Domi", "premade", 349],
  ["Elli", "premade", 392],
  ["Josh", "premade", 440],
  ["Arnold", "premade", 0],
  ["Charlotte", "professional", 494],
  ["Matilda", "professional", 523],
  ["My voice", "cloned", 587],
  ["Narrator", "generated", 659],
  ["Studio Sam", "professional", 698],
];

/** A short tone as a WAV data URL: 8 kHz, 8-bit, mono, 0.6 s. */
function tone(hz: number): string {
  const rate = 8000;
  const n = Math.round(rate * 0.6);
  const bytes = new Uint8Array(44 + n);
  const v = new DataView(bytes.buffer);
  const text = (at: number, t: string) => {
    for (let i = 0; i < t.length; i++) v.setUint8(at + i, t.charCodeAt(i));
  };
  text(0, "RIFF");
  v.setUint32(4, 36 + n, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true);
  text(36, "data");
  v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) {
    const fade = Math.min(1, i / 400, (n - i) / 400);
    bytes[44 + i] = 128 + Math.round(60 * fade * Math.sin((2 * Math.PI * hz * i) / rate));
  }
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `data:audio/wav;base64,${btoa(bin)}`;
}

const mockVoices = (): CallVoice[] =>
  VOICES.map(([name, category, hz]) => ({
    voiceId: `mock_voice_${name.toLowerCase().replace(/\W+/g, "_")}`,
    name,
    category,
    previewUrl: hz ? tone(hz) : null,
  }));

const VOICE_REFUSALS: Record<DictationUnavailable, string> = {
  off: "Voices come from the Voice calls plugin. Switch it on in its settings.",
  no_api_key: "Voices need an ElevenLabs API key. Add it in the Voice calls plugin's settings.",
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

  route("GET", "/calls/voices", async (ctx): Promise<CallVoices> => {
    ctx.space();
    const s = current();
    if (s !== "on")
      throw new HttpError("conflict", VOICE_REFUSALS[s], { reason: s });
    await new Promise<void>((done) => ctx.later(300, done));
    const mode = voicesNow();
    if (mode === "error")
      throw new HttpError("upstream_error", "ElevenLabs could not list the voices. Try again.");
    const config = inSpace<PluginStateRow>(ctx, T.pluginStates).find(
      (p) => p.pluginId === "elevenlabs",
    )?.config;
    const set = typeof config?.defaultVoice === "string" ? config.defaultVoice.trim() : "";
    return {
      items: mode === "empty" ? [] : mockVoices(),
      truncated: mode === "truncated",
      defaultVoiceId: set || MOCK_DEFAULT_VOICE,
    };
  }),
];
