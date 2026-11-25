// GitHub reads the plugin degrades instead of failing on (health design §3.4): CI, comments, review
// threads, job logs. Each one that fails logs one warn with the same message whatever its kind, so a
// single log search finds them all; `source` says which read it was.
import { isGithubError } from "./api.js";
import type { Scope } from "./scope.js";

export type ReadSource =
  | "workflow runs"
  | "failed jobs"
  | "check runs"
  | "statuses"
  | "job log"
  | "comments"
  | "review threads"
  | "reviews";

/** Which read failed, and of what. */
export interface ReadAt {
  source: ReadSource;
  /** `owner/name`. */
  repo: string;
  pr?: number;
  sha?: string;
  /** A CI job, for its log. */
  jobId?: number;
}

/** Logs a read that failed and is treated as unreadable: the error, where, and GitHub's status. */
export function readFailed(s: Scope, err: unknown, at: ReadAt): void {
  const status = isGithubError(err) && err.status !== null ? { status: err.status } : {};
  s.ctx.log.warn({ err, ...at, ...status }, "github read failed: treated as unreadable");
}

/** A `.catch` handler for a read that may fail: logs it (`readFailed`), then answers `fallback`. */
export const unreadableAs =
  <T>(s: Scope, at: ReadAt, fallback: T) =>
  (err: unknown): T => {
    readFailed(s, err, at);
    return fallback;
  };
