// Errors this plugin throws. Each has a stable `code` callers branch on (the calls routes map them
// to answers), and a message for the owner that says what to do next. No message carries a key:
// the ElevenLabs API key never leaves `ctx.secrets.use`, and the voice key never leaves `publish`.
import { CodedError, type CodedErrorOptions } from "@polvo/base";

export type ElevenLabsErrorCode =
  /** The plugin is not switched on in this space. */
  | "off"
  /** No ElevenLabs API key is saved. */
  | "no_api_key"
  /** Set up has not run: no voice key, or no ElevenLabs secret holding it. */
  | "not_set_up"
  /** `POLVO_VOICE_URL` is not set, so ElevenLabs has nowhere to send a call. */
  | "no_voice_url"
  /** Neither the agent nor the plugin names a voice. */
  | "no_voice"
  /** The Polvo agent does not exist, or was deleted. */
  | "unknown_agent"
  /** The host's fast model finds no key this agent may use: the message says what to do. */
  | "no_fast_model_key"
  /** ElevenLabs answered with an error status. `details.status` is the HTTP status. */
  | "upstream"
  /** ElevenLabs could not be reached, or its answer was not the shape expected. */
  | "network";

export class ElevenLabsError extends CodedError<ElevenLabsErrorCode, Record<string, unknown> | undefined> {
  constructor(code: ElevenLabsErrorCode, message: string, options?: CodedErrorOptions<Record<string, unknown>>) {
    super(code, message, options);
    this.name = "ElevenLabsError";
  }
}

export const isElevenLabsError = (err: unknown, code?: ElevenLabsErrorCode): err is ElevenLabsError =>
  err instanceof ElevenLabsError && (code === undefined || err.code === code);

/** The HTTP status of an `upstream` error, else null. */
export const upstreamStatus = (err: unknown): number | null =>
  isElevenLabsError(err, "upstream") && typeof err.details?.status === "number" ? err.details.status : null;

export const offError = () => new ElevenLabsError("off", "Switch on the Voice calls plugin first.");
