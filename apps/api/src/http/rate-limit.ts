// A small in-memory limiter for the doors anyone can knock on (sign-in, setup): a fixed window
// per key. One process, so memory is enough; a restart forgets, which only helps the honest.

export type RateHit = { ok: true } | { ok: false; retryAfterS: number };

export interface RateLimiter {
  /** Counts one try for `key`. Not ok once `limit` tries fell in the current window. */
  hit(key: string, now?: number): RateHit;
}

/** Failed password checks one account takes in {@link ACCOUNT_FAILURE_WINDOW_MS}, from any address. */
export const ACCOUNT_FAILURE_LIMIT = 20;
export const ACCOUNT_FAILURE_WINDOW_MS = 15 * 60_000;

/** A per-address limit (sign-in, setup, the account routes): a minute's window. */
export const TOO_MANY_TRIES = "Too many tries from this address. Wait a minute and try again.";

/**
 * The per-account lock's answer, with when it lifts (whole minutes, rounded up). Sign-in counts
 * failures per typed email whether or not an account has it, so an unknown email locks the same
 * way and this sentence tells nobody whether the account exists.
 */
export function accountLocked(retryAfterS: number): string {
  const minutes = Math.ceil(retryAfterS / 60);
  return `Too many wrong passwords for this account. Try again in ${minutes <= 1 ? "a minute" : `${minutes} minutes`}.`;
}

export interface FailureLimiter {
  /** Not ok while `key` has `limit` failures in the current window. Counts nothing. */
  check(key: string, now?: number): RateHit;
  /** Counts one failure for `key`. */
  fail(key: string, now?: number): void;
  /** Forgets `key` (a success). */
  reset(key: string): void;
}

/**
 * Failures per key, whatever the address (S-07): a guesser rotating addresses still meets the
 * account's own limit. Only failures count, so the owner typing the right password is never
 * slowed by someone else's tries, except while the account is locked for the window.
 */
export function createFailureLimiter(o: { limit: number; windowMs: number; maxKeys?: number }): FailureLimiter {
  const windows = new Map<string, { start: number; count: number }>();
  const maxKeys = o.maxKeys ?? 10_000;
  return {
    check(key, now = Date.now()) {
      if (o.limit <= 0) return { ok: true };
      const w = windows.get(key);
      if (!w || now - w.start >= o.windowMs || w.count < o.limit) return { ok: true };
      return { ok: false, retryAfterS: Math.max(1, Math.ceil((w.start + o.windowMs - now) / 1000)) };
    },
    fail(key, now = Date.now()) {
      if (o.limit <= 0) return;
      let w = windows.get(key);
      if (!w || now - w.start >= o.windowMs) {
        if (!w && windows.size >= maxKeys) {
          for (const [k, old] of windows) if (now - old.start >= o.windowMs) windows.delete(k);
          for (const k of windows.keys()) {
            if (windows.size < maxKeys) break;
            windows.delete(k);
          }
        }
        w = { start: now, count: 0 };
        windows.set(key, w);
      }
      w.count += 1;
    },
    reset(key) {
      windows.delete(key);
    },
  };
}

export function createRateLimiter(o: { limit: number; windowMs: number; maxKeys?: number }): RateLimiter {
  const windows = new Map<string, { start: number; count: number }>();
  const maxKeys = o.maxKeys ?? 10_000;

  const prune = (now: number): void => {
    for (const [key, w] of windows) if (now - w.start >= o.windowMs) windows.delete(key);
    // Still full (a flood of fresh addresses): drop the oldest windows.
    for (const key of windows.keys()) {
      if (windows.size < maxKeys) break;
      windows.delete(key);
    }
  };

  return {
    hit(key, now = Date.now()) {
      if (o.limit <= 0) return { ok: true };
      let w = windows.get(key);
      if (!w || now - w.start >= o.windowMs) {
        if (!w && windows.size >= maxKeys) prune(now);
        w = { start: now, count: 0 };
        windows.set(key, w);
      }
      w.count += 1;
      if (w.count <= o.limit) return { ok: true };
      return { ok: false, retryAfterS: Math.max(1, Math.ceil((w.start + o.windowMs - now) / 1000)) };
    },
  };
}
