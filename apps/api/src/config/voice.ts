// The voice listener (voice calls plan §4): a second listener beside the API that serves only
// ElevenLabs' `POST /v1/responses`, so a public address (a Tailscale Funnel, one reverse-proxy
// host) exposes that one route and not the app with its sign-in page.
import type { Reader } from "./read.js";

export interface VoiceSettings {
  /** `POLVO_VOICE_URL`: the listener's public address, an http(s) URL, no trailing `/`. */
  url: string;
  /** `POLVO_VOICE_PORT`, default 4440: 0 to 65535, 0 picks one. */
  port: number;
}

/** Both variables. `POLVO_VOICE_URL` unset: null, and the voice listener does not start. */
export function voiceFrom(r: Reader): VoiceSettings | null {
  const port = r.int("POLVO_VOICE_PORT", 4440, 0, 65535);
  const url = r.url("POLVO_VOICE_URL", ["http:", "https:"]);
  return url ? { url, port } : null;
}
