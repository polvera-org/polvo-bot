// Errors this package throws. Each has a stable `code` callers branch on, and a message for a person.
import { CodedError, type CodedErrorOptions } from "@polvo/base";

export type AcpErrorCode =
  /** The run contradicts a rule (protocol, sign-in, a control file that would not go): not started. */
  | "refused_run"
  /** The agent did not take the permission mode or model polvo set: the prompt was not sent. */
  | "hardening_failed"
  /** A path that is not where it must be (a pinned artifact missing, a home outside the run). */
  | "bad_path";

export class AcpError extends CodedError<AcpErrorCode> {
  constructor(
    code: AcpErrorCode,
    message: string,
    options?: CodedErrorOptions<Record<string, unknown>>,
  ) {
    super(code, message, options);
    this.name = "AcpError";
  }
}
