// The error base every package's own errors extend. A stable `code` to branch on, a message written
// for a person, the native `cause` for the error it wraps, and optional structured details.

export interface CodedErrorOptions<D> {
  cause?: unknown;
  details?: D;
}

/** An error with a stable `code` callers branch on, a message for a person, an optional cause and details. */
export class CodedError<
  Code extends string = string,
  Details = Record<string, unknown> | undefined,
> extends Error {
  readonly code: Code;
  readonly details: Details;
  constructor(code: Code, message: string, options: CodedErrorOptions<Details> = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    // Every subclass sets its own literal name: the API maps some errors by name.
    this.name = "CodedError";
    this.code = code;
    this.details = options.details as Details;
  }
}

/** Whether `err` is a {@link CodedError}, and when `code` is given, one with that code. */
export const isCodedError = <C extends string>(err: unknown, code?: C): err is CodedError<C> =>
  err instanceof CodedError && (code === undefined || err.code === code);
