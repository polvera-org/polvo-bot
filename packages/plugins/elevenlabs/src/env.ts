// Where ElevenLabs is and where it reaches Polvo. Host env only (voice calls plan §10), through the
// kernel's `HostContext.env`, never plugin settings: a settings edit cannot send the API key
// elsewhere or point the agents at another brain.
//
//   POLVO_ELEVENLABS_API_BASE  the API root, for a fake ElevenLabs in dev and tests. Unset: the real one.
//   POLVO_VOICE_URL            the voice listener's public address; ElevenLabs calls `<it>/v1/responses`.

export interface ElevenLabsEnv {
  /** API root, no trailing slash. Default `https://api.elevenlabs.io`. */
  apiBase: string;
  /** The voice listener's public address, no trailing slash. Null: calls cannot work. */
  voiceUrl: string | null;
}

export const DEFAULT_API_BASE = "https://api.elevenlabs.io";

const trimSlash = (s: string) => s.replace(/\/+$/, "");

export function elevenLabsEnv(
  env: Readonly<Record<string, string | undefined>> = {},
  over: { apiBase?: string; voiceUrl?: string | null } = {},
): ElevenLabsEnv {
  const apiBase = trimSlash(over.apiBase ?? (env.POLVO_ELEVENLABS_API_BASE?.trim() || DEFAULT_API_BASE));
  const voiceUrl = over.voiceUrl !== undefined ? over.voiceUrl : env.POLVO_VOICE_URL?.trim() || null;
  return { apiBase, voiceUrl: voiceUrl ? trimSlash(voiceUrl) : null };
}
