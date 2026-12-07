// Errors this plugin throws. Each has a stable `code` callers branch on, and a message for a person.
import { CodedError, type CodedErrorOptions } from "@polvo/base";

export type PiErrorCode =
  /** A path that is not where it must be (outside its folder, not relative, a link out). */
  | "bad_path"
  /** The run's settings contradict a rule of the plugin, or its folder could not be made safe. */
  | "refused_run"
  /** pi said something the plugin does not understand. */
  | "protocol"
  /** No provider, or one polvo cannot use, for a run that needs one. */
  | "provider";

export class PiError extends CodedError<PiErrorCode> {
  constructor(
    code: PiErrorCode,
    message: string,
    options?: CodedErrorOptions<Record<string, unknown>>,
  ) {
    super(code, message, options);
    this.name = "PiError";
  }
}
