import { CodedError } from "@polvo/base";
import type { CodedErrorOptions } from "@polvo/base";

export type WorkspaceErrorCode =
  /** A path or ref escapes where it must stay, or is a symlink where a real directory is required. */
  | "confinement"
  /** A sensitive file was asked for by name. */
  | "sensitive"
  /** A file, attachment or diff is over its size cap, or a message has too many attachments. */
  | "toolarge"
  /** A directory, repository, ref or file does not exist. */
  | "notfound"
  /** Nothing to push. */
  | "empty"
  /** A git command failed. */
  | "git"
  /** The base branch cannot be resolved. */
  | "base"
  /** A run holds the checkout. Session actions refuse instead of waiting (CHAT-28). */
  | "busy"
  /** A push guard refused: not an agent/* branch, the base branch, or a force push. */
  | "refused"
  /** The branch changes CI configuration, which is never pushed. */
  | "ci"
  /** Bad input: unsupported URL, credentials in a URL, invalid slug, missing known_hosts. */
  | "config"
  /** The branch, checkout or mirror already exists. */
  | "conflict"
  /** A pinned ref no longer points at the expected commit. */
  | "stale"
  /**
   * The remote branch has commits this branch does not (a push refused as not a fast-forward):
   * pushing the same commit again can never succeed.
   */
  | "diverged"
  /** Not a supported image. */
  | "unsupported";

export class WorkspaceError extends CodedError<WorkspaceErrorCode> {
  constructor(code: WorkspaceErrorCode, message: string, options?: CodedErrorOptions<Record<string, unknown>>) {
    super(code, message, options);
    this.name = "WorkspaceError";
  }
}

export const isWorkspaceError = (e: unknown, code?: WorkspaceErrorCode): e is WorkspaceError =>
  e instanceof WorkspaceError && (code === undefined || e.code === code);

/**
 * Why a repository with no commits (no refs at all, like one just created on GitHub) cannot be
 * mirrored: there is no base to start a checkout from. Code `base`.
 */
export const EMPTY_REPOSITORY = "the repository has no commits yet";
