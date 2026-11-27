// The voice listener on the development stack (docs/dev.md, "A first real call"). Its port is
// published only while the stack's polvo.env sets POLVO_VOICE_URL: dev-stack.mjs then adds
// deploy/workspace/compose.voice.yaml (127.0.0.1:4440, loopback only) to every compose command, so
// a machine where 4440 is taken is unaffected while voice is off.

/** The voice listener's port, inside the container (compose.yaml) and on the host's loopback. */
export const VOICE_PORT = 4440;

/** The compose file that publishes it, beside compose.yaml. */
export const VOICE_COMPOSE = "compose.voice.yaml";

/**
 * True when an env file's text sets POLVO_VOICE_URL to a value. The last line for it wins, as for
 * Compose's `env_file`; a commented or empty one does not count.
 */
export function voiceOn(envText) {
  let value = "";
  for (const line of envText.split("\n")) {
    const m = /^POLVO_VOICE_URL=(.*)$/.exec(line.trim());
    if (m) value = m[1].trim();
  }
  return value !== "";
}
