// A small in-memory limiter for the doors anyone can knock on (sign-in, setup): a fixed window
// per key. One process, so memory is enough; a restart forgets, which only helps the honest.

export type RateHit = { ok: true } | { ok: false; retryAfterS: number };

export interface RateLimiter {
  /** Counts one try for `key`. Not ok once `limit` tries fell in the current window. */
  hit(key: string, now?: number): RateHit;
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
