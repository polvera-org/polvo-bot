// GitHub's rate limit as both watchers back off from it (health design 6.3): the two failure
// shapes read alike, and a space waits for the reset, or doubles its wait after rounds that read
// nothing.
import { describe, expect, it } from "vitest";

import { RateLimited, createBackoff, rateLimitedUntil } from "../../src/work/rate-limit.js";

describe("rateLimitedUntil", () => {
  it("reads the GitHub plugin's thrown error: its reset, never before the fallback", () => {
    expect(rateLimitedUntil({ kind: "rate_limited", resetAt: new Date(5_000) }, 1_000)).toBe(5_000);
    expect(rateLimitedUntil({ kind: "rate_limited", resetAt: new Date(500) }, 1_000)).toBe(1_000);
    expect(rateLimitedUntil({ kind: "rate_limited" }, 1_000)).toBe(1_000);
  });

  it("reads a failed workspaces call: its retry time, never before the fallback", () => {
    expect(rateLimitedUntil({ ok: false, reason: "rate_limited", retryAt: 9_000 }, 1_000)).toBe(
      9_000,
    );
    expect(rateLimitedUntil({ ok: false, reason: "rate_limited", retryAt: null }, 1_000)).toBe(
      1_000,
    );
  });

  it("is null for anything else", () => {
    expect(rateLimitedUntil({ kind: "auth" }, 1_000)).toBeNull();
    expect(rateLimitedUntil({ ok: false, reason: "not_found", retryAt: null }, 1_000)).toBeNull();
    expect(rateLimitedUntil(new Error("boom"), 1_000)).toBeNull();
    expect(rateLimitedUntil(null, 1_000)).toBeNull();
    expect(rateLimitedUntil("rate_limited", 1_000)).toBeNull();
  });
});

describe("RateLimited", () => {
  it("carries when the space may be read again, with a stable code", () => {
    const err = new RateLimited(42);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("RateLimited");
    expect(err.code).toBe("rate_limited");
    expect(err.until).toBe(42);
  });
});

describe("createBackoff", () => {
  it("holds a space until a time, and lets it go after", () => {
    let now = 0;
    const b = createBackoff({ now: () => now });
    expect(b.blocked("s")).toBe(false);
    expect(b.until("s")).toBe(0);
    b.hold("s", 100);
    expect(b.until("s")).toBe(100);
    expect(b.blocked("s")).toBe(true);
    expect(b.blocked("other")).toBe(false);
    now = 100;
    expect(b.blocked("s")).toBe(false);
  });

  it("doubles the wait for each round in a row that read nothing, up to the most", () => {
    const b = createBackoff({ now: () => 0 });
    b.failed("s", { at: 1_000, base: 10, max: 50 });
    expect(b.until("s")).toBe(1_020);
    b.failed("s", { at: 1_000, base: 10, max: 50 });
    expect(b.until("s")).toBe(1_040);
    b.failed("s", { at: 1_000, base: 10, max: 50 });
    expect(b.until("s")).toBe(1_050);
  });

  it("keeps the count of empty rounds through a rate limit, and a good round clears both", () => {
    const b = createBackoff({ now: () => 0 });
    b.failed("s", { at: 0, base: 10, max: 1_000 });
    b.hold("s", 500);
    expect(b.until("s")).toBe(500);
    b.failed("s", { at: 0, base: 10, max: 1_000 });
    expect(b.until("s")).toBe(40);
    b.clear("s");
    expect(b.until("s")).toBe(0);
    b.failed("s", { at: 0, base: 10, max: 1_000 });
    expect(b.until("s")).toBe(20);
  });
});
