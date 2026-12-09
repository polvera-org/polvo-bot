// What the session actions and the proposals share without importing each other (the proposals
// service is made by the session actions): the typed form of a workspace refusal, a failure as one
// short line, and what an approved push or pull request did.
import { errorMessage } from "@polvo/base";
import { isWorkspaceError, remoteFailureCause } from "@polvo/workspaces";

import { EngineError } from "../core/errors.js";
import type { SecretRedactor } from "../redact/index.js";

/** What an approved push or pull request did (orchestration design 12.3, `onPublished`). */
export interface PublishedInfo {
  sessionId: string;
  threadId: string | null;
  kind: "pr" | "push";
  ok: boolean;
  prUrl: string | null;
  error: string | null;
}

/**
 * Why a folder could not be prepared, in a few words naming the cause (#227), or null when nothing
 * says. `fetchError`: the redacted failure of the fetch just before, null when it fetched. A base
 * branch the mirror lacks after a good fetch is one the remote does not have; after a failed one,
 * the fetch is the cause and the copy may only be stale.
 */
export function prepareCause(
  err: unknown,
  baseBranch: string,
  fetchError: string | null,
): string | null {
  if (isWorkspaceError(err, "base")) {
    if (fetchError === null) return `its base branch "${baseBranch}" does not exist on the remote`;
    const fetchCause = remoteFailureCause(fetchError) ?? "polvo could not fetch from the remote";
    return `${fetchCause}, and its base branch "${baseBranch}" is not in polvo's copy`;
  }
  return remoteFailureCause(errorMessage(err));
}

/** A failure's redacted text as one short line the owner can read. */
export function shortReason(detail: string): string {
  const line = detail.replace(/\s+/g, " ").trim() || "unknown error";
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/**
 * A failure's reason as the owner reads it: the error's message, redacted, without its class name
 * ("EngineError: "); logs keep the whole error. A thrown non-error is described as it is.
 */
export function plainReason(
  err: unknown,
  redactor: Pick<SecretRedactor, "redact" | "redactError">,
): string {
  return err instanceof Error ? redactor.redact(err.message) : redactor.redactError(err);
}

/**
 * Turns a `@polvo/workspaces` refusal into the engine's typed error, with the refusal as its
 * cause (logs keep it; a response body never does). Other errors pass through.
 */
export function asEngineError(err: unknown, redactor: SecretRedactor): unknown {
  if (!isWorkspaceError(err)) return err;
  const cause = { cause: err };
  if (err.code === "busy")
    return new EngineError(
      "busy",
      "A run is active in this chat. Stop it or wait for it to finish.",
      undefined,
      cause,
    );
  if (err.code === "notfound")
    return new EngineError("no_checkout", redactor.redact(err.message), undefined, cause);
  return new EngineError("refused", redactor.redact(err.message), { code: err.code }, cause);
}
