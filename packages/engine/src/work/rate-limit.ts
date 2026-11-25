// GitHub's rate limit, as the watchers back off from it (health design 6.3): the work watcher
// (`watcher.ts`) and the pull request watcher (`../proposals/watch.ts`). A rate-limited read stops
// the space's round (`RateLimited`), and the space is not read again before GitHub's reset.
import { CodedError } from "@polvo/base";

/** Stops a round: GitHub's rate limit. `until`: when the space may be read again. */
export class RateLimited extends CodedError<"rate_limited"> {
  readonly until: number;
  constructor(until: number) {
    super("rate_limited", "rate limited");
    this.name = "RateLimited";
    this.until = until;
  }
}

/**
 * When a rate-limited failure lets the space be read again, at the earliest `fallback`; null when
 * it is not a rate limit. Reads both shapes: a thrown GitHub plugin error (`kind: "rate_limited"`,
 * `resetAt` a date) and a failed workspaces call (`reason: "rate_limited"`, `retryAt` a time).
 */
export function rateLimitedUntil(failure: unknown, fallback: number): number | null {
  const f = failure as {
    kind?: unknown;
    resetAt?: unknown;
    reason?: unknown;
    retryAt?: unknown;
  } | null;
  if (!f || typeof f !== "object") return null;
  if (f.kind === "rate_limited")
    return f.resetAt instanceof Date ? Math.max(f.resetAt.getTime(), fallback) : fallback;
  if (f.reason === "rate_limited")
    return typeof f.retryAt === "number" ? Math.max(f.retryAt, fallback) : fallback;
  return null;
}

/** Per space: when it may be read again, and its rounds in a row that read nothing. */
export interface Backoff {
  /** When the space may be read again (0: now). */
  until(spaceId: string): number;
  /** The space may not be read now. */
  blocked(spaceId: string): boolean;
  /** Not before `until` (a rate limit). Its count of rounds that read nothing is kept. */
  hold(spaceId: string, until: number): void;
  /**
   * A round that read nothing: the space waits `base` doubled for each such round in a row, at
   * most `max`, from `at`.
   */
  failed(spaceId: string, o: { at: number; base: number; max: number }): void;
  /** A good round: no wait, the count starts again. */
  clear(spaceId: string): void;
}

export function createBackoff(o: { now: () => number }): Backoff {
  const spaces = new Map<string, { until: number; failures: number }>();
  const until = (spaceId: string) => spaces.get(spaceId)?.until ?? 0;
  return {
    until,
    blocked: (spaceId) => until(spaceId) > o.now(),
    hold(spaceId, at) {
      spaces.set(spaceId, { until: at, failures: spaces.get(spaceId)?.failures ?? 0 });
    },
    failed(spaceId, f) {
      const failures = (spaces.get(spaceId)?.failures ?? 0) + 1;
      spaces.set(spaceId, { until: f.at + Math.min(f.base * 2 ** failures, f.max), failures });
    },
    clear(spaceId) {
      spaces.delete(spaceId);
    },
  };
}
