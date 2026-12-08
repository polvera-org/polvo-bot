// GitHub reads the plugin degrades instead of failing on (health design §3.4): CI, comments, review
// threads, job logs. Each one that fails logs one warn with the same message whatever its kind, so a
// single log search finds them all; `source` says which read it was. A refusal (403: the token has
// no access) is GitHub's answer until the token changes, and the CI watch asks again every 30 s to
// 5 min while a head's CI runs: it is warned once per space, repository and source every
// `REFUSAL_LOG_MS`, and logged at debug in between.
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
  | "reviews"
  | "agent rules"
  | "issues"
  | "pull request";

/** Which read failed, and of what. */
export interface ReadAt {
  source: ReadSource;
  /** `owner/name`. */
  repo: string;
  pr?: number;
  sha?: string;
  /** An issue a pull request links (`context.ts`). */
  issue?: number;
  /** A branch a file was read on. */
  ref?: string;
  /** A CI job, for its log. */
  jobId?: number;
}

/** How long a refusal of the same read in the same repository stays at debug after its warn. */
export const REFUSAL_LOG_MS = 24 * 60 * 60_000;

/** When each refusal was last warned, by space, repository and source. Per process. */
const warned = new Map<string, number>();

/** Is this refusal warned now (the first in `REFUSAL_LOG_MS` for its space, repository and source)? */
function warnRefusal(s: Scope, at: ReadAt): boolean {
  const key = `${s.space.id}\u0000${at.repo}\u0000${at.source}`;
  const now = s.deps.now().getTime();
  const last = warned.get(key);
  if (last !== undefined && now - last < REFUSAL_LOG_MS) return false;
  warned.set(key, now);
  return true;
}

/**
 * Logs a read that failed and is treated as unreadable: the error, where, and GitHub's status. A
 * refusal already warned for its space, repository and source within `REFUSAL_LOG_MS` is logged at
 * debug.
 */
export function readFailed(s: Scope, err: unknown, at: ReadAt): void {
  const status = isGithubError(err) && err.status !== null ? { status: err.status } : {};
  const refused = isGithubError(err) && err.kind === "forbidden";
  const level = refused && !warnRefusal(s, at) ? "debug" : "warn";
  s.ctx.log[level]({ err, ...at, ...status }, "github read failed: treated as unreadable");
}

/** A `.catch` handler for a read that may fail: logs it (`readFailed`), then answers `fallback`. */
export const unreadableAs =
  <T>(s: Scope, at: ReadAt, fallback: T) =>
  (err: unknown): T => {
    readFailed(s, err, at);
    return fallback;
  };
