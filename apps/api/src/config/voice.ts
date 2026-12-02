// The voice listener (voice calls plan §4): a second listener beside the API that serves only
// ElevenLabs' `POST /v1/responses`, so a public address (a Tailscale Funnel, one reverse-proxy
// host) exposes that one route and not the app with its sign-in page.
import type { Reader } from "./read.js";

export interface VoiceSettings {
  /** `POLVO_VOICE_URL`: the listener's public address, https (http on loopback only), no trailing `/`. */
  url: string;
  /** `POLVO_VOICE_PORT`, default 4440: 0 to 65535, 0 picks one. */
  port: number;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Both variables. `POLVO_VOICE_URL` unset: null, and the voice listener does not start. It must be
 * https: ElevenLabs sends the voice key to it on every turn, so plain http would carry the key in
 * clear across the internet. http is accepted for localhost and 127.0.0.1 only (tests, a local proxy).
 */
export function voiceFrom(r: Reader, problems: string[]): VoiceSettings | null {
  const port = r.int("POLVO_VOICE_PORT", 4440, 0, 65535);
  const url = r.url("POLVO_VOICE_URL", ["http:", "https:"]);
  if (!url) return null;
  const parsed = new URL(url);
  if (parsed.protocol === "http:" && !LOOPBACK_HOSTS.has(parsed.hostname)) {
    problems.push(
      `POLVO_VOICE_URL must be an https:// address (got "${url}"): ElevenLabs sends the voice key to it, and over http the key would travel in clear. Use the https address of your Tailscale Funnel or reverse proxy.`,
    );
    return null;
  }
  return { url, port };
}
