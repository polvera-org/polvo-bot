// Sign-in and setup are limited per client address; the harness re-probe of setup is throttled.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRateLimiter } from "../src/http/rate-limit.js";
import { SETUP_RECHECK_MIN_MS } from "../src/modules/instance/instance.routes.js";
import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe("createRateLimiter", () => {
  it("allows `limit` tries a window per key, then says when to come back", () => {
    const l = createRateLimiter({ limit: 3, windowMs: 60_000 });
    for (let i = 0; i < 3; i++) expect(l.hit("a", 1_000).ok).toBe(true);
    expect(l.hit("a", 11_000)).toEqual({ ok: false, retryAfterS: 50 });
    expect(l.hit("b", 11_000).ok).toBe(true);
    expect(l.hit("a", 61_000).ok).toBe(true);
  });

  it("keeps a bounded number of keys", () => {
    const l = createRateLimiter({ limit: 1, windowMs: 60_000, maxKeys: 3 });
    for (let i = 0; i < 10; i++) expect(l.hit(`k${i}`, 0).ok).toBe(true);
  });

  it("a limit of 0 is off", () => {
    const l = createRateLimiter({ limit: 0, windowMs: 60_000 });
    for (let i = 0; i < 50; i++) expect(l.hit("a").ok).toBe(true);
  });
});

describe.skipIf(!reachable)("sign-in and setup limits", () => {
  let w: World;
  beforeAll(async () => {
    w = await startWorld();
  });
  afterAll(async () => {
    await w?.close();
  });

  it("re-probes harnesses at most once every few seconds", async () => {
    const seen: boolean[] = [];
    const original = w.deps.harnessProbe.bind(w.deps);
    w.deps.harnessProbe = (o) => {
      seen.push(o.recheck);
      return original(o);
    };
    try {
      for (let i = 0; i < 4; i++) expect((await w.call("GET", "/api/setup?recheck=1")).statusCode).toBe(200);
      expect(seen).toEqual([true, false, false, false]);
      expect(SETUP_RECHECK_MIN_MS).toBeGreaterThanOrEqual(2_000);
    } finally {
      w.deps.harnessProbe = original;
    }
  });

  it("setup: 10 tries a minute, then 429 with Retry-After", async () => {
    // A missing setup code would be "forbidden"; a bad first agent is a cheap refusal to repeat.
    const body = { name: "N", email: "n@test.invalid", password: "correct horse battery", spaceName: "S", firstAgent: "nope" };
    for (let i = 0; i < 10; i++) expect((await w.call("POST", "/api/setup", { body })).statusCode).toBe(400);
    const res = await w.call("POST", "/api/setup", { body });
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    expect(res.json()).toMatchObject({ error: { code: "rate_limited" } });
  });

  it("sign-in: 10 tries a minute across both sign-in doors, then 429 with Retry-After", async () => {
    const body = { email: "nobody@test.invalid", password: "wrong password here" };
    for (let i = 0; i < 5; i++) expect((await w.call("POST", "/api/auth/sign-in", { body })).statusCode).toBe(401);
    for (let i = 0; i < 5; i++)
      expect((await w.call("POST", "/api/auth/sign-in/email", { body })).statusCode).not.toBe(429);
    for (const url of ["/api/auth/sign-in", "/api/auth/sign-in/email"]) {
      const res = await w.call("POST", url, { body });
      expect(res.statusCode, url).toBe(429);
      expect(Number(res.headers["retry-after"]), url).toBeGreaterThan(0);
      expect(res.body).toContain("Too many tries");
    }
  });
});
