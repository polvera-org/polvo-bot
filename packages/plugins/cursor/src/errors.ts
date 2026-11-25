// Errors this plugin throws. Each has a stable `code` callers branch on, and a message for a person.
import { CodedError, type CodedErrorOptions } from "@polvo/base";

export type CursorErrorCode =
  /** The run must not start: a planted file, repository permission files, an unverified resume. */
  | "refused_run"
  /** A path that leaves the directory it must stay in. */
  | "bad_path"
  /** A tool or MCP server name that could reach a permission rule. */
  | "bad_name"
  /** A file could not be checked, so the run fails closed (`PathUncheckedError`). */
  | "path_unchecked"
  /** The kept chat folder could not be prepared (`ChatStoreError`). */
  | "chat_store";

/** A resume asked of a CLI version whose resume was not verified. */
export const RESUME_UNVERIFIED = "cursor: resuming a chat is not verified for this CLI yet";

export class CursorError extends CodedError<CursorErrorCode> {
  constructor(
    code: CursorErrorCode,
    message: string,
    options?: CodedErrorOptions<Record<string, unknown>>,
  ) {
    super(code, message, options);
    this.name = "CursorError";
  }
}
