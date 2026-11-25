// Errors this plugin throws. Each has a stable `code` callers branch on, and a message for a person.
import { CodedError, type CodedErrorOptions } from "@polvo/base";

export type ClaudeErrorCode =
  /** The run's settings contradict a rule of the design: the run is not started. */
  | "refused_run"
  /** A path that is not where it must be (outside its directory, not absolute, not allowed). */
  | "bad_path"
  /** The key lent for a subscription run is billed per token (`API_KEY_NOT_SUBSCRIPTION`). */
  | "api_key_not_subscription";

export class ClaudeError extends CodedError<ClaudeErrorCode> {
  constructor(
    code: ClaudeErrorCode,
    message: string,
    options?: CodedErrorOptions<Record<string, unknown>>,
  ) {
    super(code, message, options);
    this.name = "ClaudeError";
  }
}
