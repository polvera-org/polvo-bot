# @polvo/base

The error base and the small helpers every package shares. It imports nothing, ours or anyone's, so
any package can depend on it: `kernel` imports `base` only, and `shared` and `router` import `zod`
and `base`.

| Import | What is in it | Runs in |
| --- | --- | --- |
| `@polvo/base` | `CodedError`, `isCodedError`, `errorMessage`, `sleep`, `clip`, `isRecord`, `slugify` | node and the browser (no `node:` imports) |
| `@polvo/base/node` | `exists`, `isErrno`, `sha256Hex` | node only |

## API

```ts
class CodedError<Code extends string = string, Details = Record<string, unknown> | undefined> extends Error {
  constructor(code: Code, message: string, options?: { cause?: unknown; details?: Details });
  readonly code: Code;        // stable: callers branch on it
  readonly details: Details;  // structured facts; the API sends them in `error.details`
  // `cause` is the native Error cause: set only when given
}
isCodedError<C extends string>(err: unknown, code?: C): err is CodedError<C>

errorMessage(err: unknown): string   // Error → message, string → itself, else JSON (String() when none)
sleep(ms: number, signal?: AbortSignal): Promise<void>   // resolves early on abort, never rejects
clip(text: string, max: number): string                 // one "…", total length ≤ max
isRecord(v: unknown): v is Record<string, unknown>      // non-null object, not an array
slugify(text: string, max = 40, fallback = "task"): string

// @polvo/base/node
exists(p: string, o?: { follow?: boolean }): Promise<boolean>   // lstat (stat with follow); any error → false
isErrno(err: unknown, ...codes: string[]): err is NodeJS.ErrnoException
sha256Hex(data: string | Uint8Array): string                    // one-shot hash, lower-case hex
```

## Errors

A package's own error class extends `CodedError` with its code union, and sets its own `name` (the
API maps a few errors by name). When code catches an error and throws its own, it passes the
original as `cause`:

```ts
throw new WorkspaceError("git", "The checkout could not be read.", { cause: err });
```

The cause never reaches a response body (the API sends code, message and details). It does reach
the logs, through the engine's redactor, which keeps an error's name, message, code, stack, details
and cause, all redacted.

## Lint

`polvo/no-helper-copies` (in `eslint-rules/`) reports a local copy of these helpers outside this
package and names the import to use instead.
