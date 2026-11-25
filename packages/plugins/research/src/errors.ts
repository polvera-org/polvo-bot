// Errors this plugin throws. Each has a stable `code` callers branch on, and a message for a person
// (or, for `bad_answer`, for the model that has to fix its reply).
import { CodedError, type CodedErrorOptions } from "@polvo/base";

export type ResearchErrorCode =
  /** An outside service answered with an error status or with something that cannot be used. */
  | "upstream"
  /** A model's reply is not the JSON asked for. */
  | "bad_answer"
  /** A source kind, URL scheme or document this plugin does not handle. */
  | "unsupported"
  /** The stored key is not an API key. */
  | "bad_key"
  /** A paid request was still running when its poll deadline passed. */
  | "timeout"
  /** Called while the plugin is switched off. */
  | "unavailable"
  /** A tool call refused before any work (S-05). */
  | "refused"
  /** A research run that does not exist in this space. */
  | "not_found"
  /** Every batch of a stage failed, so the stage fails and its retries apply. */
  | "stage_failed"
  /** An outside call failed (`ClientError`). */
  | "client"
  /** A URL that is not public http(s) (`BlockedUrlError`). */
  | "blocked_url";

export class ResearchError extends CodedError<ResearchErrorCode> {
  constructor(
    code: ResearchErrorCode,
    message: string,
    options?: CodedErrorOptions<Record<string, unknown>>,
  ) {
    super(code, message, options);
    this.name = "ResearchError";
  }
}
