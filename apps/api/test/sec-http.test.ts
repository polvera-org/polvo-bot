// Security fixes on the HTTP edge: S-04 (Host header, DNS rebinding) and S-07 (the sign-in
// limit is keyed on an address the client cannot write, plus a per-account failure limit).
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CLIENT_IP_HEADER, authHeaders, toHeaders } from "../src/auth.js";
import { loadConfig } from "../src/config.js";
import { ACCOUNT_FAILURE_LIMIT, TOO_MANY_TRIES, accountLocked, createFailureLimiter } from "../src/http/rate-limit.js";
import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const BASE_ENV = {
  DATABASE_URL: "postgres://x@127.0.0.1/x",
  POLVO_DATA_DIR: "/tmp/x",
  BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123",
  POLVO_ISOLATION: "none",
  POLVO_UNSAFE_NO_ISOLATION: "1",
};

describe("S-04 allowed hosts", () => {
  it("are the public host plus POLVO_ALLOWED_HOSTS", () => {
    const c = loadConfig({
      ...BASE_ENV,
      POLVO_PUBLIC_URL: "https://polvo.tail1234.ts.net",
      // Pages were removed (#620): an install's old POLVO_PAGES_URL names no host of this server.
      POLVO_PAGES_URL: "https://pages.example.org:8443",
      POLVO_ALLOWED_HOSTS: "Homelab.lan, 10.0.0.5",
    });
    expect(c.allowedHosts).toEqual(["polvo.tail1234.ts.net", "homelab.lan", "10.0.0.5"]);
  });

  it("refuses an entry with a scheme or a port", () => {
    expect(() =>
      loadConfig({ ...BASE_ENV, POLVO_PUBLIC_URL: "http://127.0.0.1:4420", POLVO_ALLOWED_HOSTS: "http://x.lan:80" }),
    ).toThrow(/POLVO_ALLOWED_HOSTS/);
  });
});

describe("S-07 the client address", () => {
  it("drops a client-written address header and sets Fastify's own", () => {
    const h = toHeaders({ [CLIENT_IP_HEADER]: "6.6.6.6", host: "x" });
    expect(h.get(CLIENT_IP_HEADER)).toBeNull();
    const a = authHeaders({ headers: { [CLIENT_IP_HEADER]: "6.6.6.6" }, ip: "10.1.2.3" });
    expect(a.get(CLIENT_IP_HEADER)).toBe("10.1.2.3");
  });

  it("trusts X-Forwarded-For from the loopback hop only, from the right", async () => {
    const app = Fastify({ trustProxy: "127.0.0.1" });
    app.get("/ip", (req) => ({ ip: req.ip }));
    const ip = async (remoteAddress: string, xff: string) =>
      (await app.inject({ method: "GET", url: "/ip", remoteAddress, headers: { "x-forwarded-for": xff } })).json<{
        ip: string;
      }>().ip;
    // Behind the local proxy: the address it appended, whatever the client put in front.
    expect(await ip("127.0.0.1", "1.1.1.1, 100.64.0.7")).toBe("100.64.0.7");
    expect(await ip("127.0.0.1", "2.2.2.2, 100.64.0.7")).toBe("100.64.0.7");
    // Straight from the network: the header is ignored.
    expect(await ip("100.64.0.9", "1.1.1.1")).toBe("100.64.0.9");
    await app.close();
  });

  it("counts failures per account, forgets them on success", () => {
    const l = createFailureLimiter({ limit: 3, windowMs: 60_000 });
    for (let i = 0; i < 3; i++) {
      expect(l.check("a", 0).ok).toBe(true);
      l.fail("a", 0);
    }
    expect(l.check("a", 1_000)).toEqual({ ok: false, retryAfterS: 59 });
    expect(l.check("b", 1_000).ok).toBe(true);
    expect(l.check("a", 61_000).ok).toBe(true);
    l.fail("b", 0);
    l.reset("b");
    expect(l.check("b", 0).ok).toBe(true);
  });

  it("says the account is locked, and when to try again, in whole minutes rounded up", () => {
    expect(accountLocked(900)).toBe("Too many wrong passwords for this account. Try again in 15 minutes.");
    expect(accountLocked(61)).toBe("Too many wrong passwords for this account. Try again in 2 minutes.");
    expect(accountLocked(60)).toBe("Too many wrong passwords for this account. Try again in a minute.");
    expect(accountLocked(1)).toBe("Too many wrong passwords for this account. Try again in a minute.");
    expect(TOO_MANY_TRIES).toBe("Too many tries from this address. Wait a minute and try again.");
  });
});

describe.skipIf(!reachable)("S-04 and S-07 through the app", () => {
  let w: World;
  beforeAll(async () => {
    // The per-address limit out of the way: only the per-account one is under test.
    w = await startWorld({ env: { POLVO_AUTH_RATE_LIMIT: "1000" } });
    await w.setup();
  });
  afterAll(async () => {
    await w?.close();
  });

  it("refuses a request whose Host is not ours, on every path", async () => {
    for (const url of ["/health", "/api/setup", "/api/me", "/"]) {
      const res = await w.call("GET", url, { headers: { host: "rebind.attacker.example" } });
      expect(res.statusCode, url).toBe(403);
      expect(res.json()).toMatchObject({ error: { code: "forbidden" } });
    }
    const post = await w.call("POST", "/api/setup", { headers: { host: "rebind.attacker.example:4420" }, body: {} });
    expect(post.statusCode).toBe(403);
  });

  it("answers loopback names on any port (the Vite proxy) and the public host", async () => {
    for (const host of ["127.0.0.1:4420", "localhost:4410", "[::1]:4420", "localhost", "127.0.0.1"])
      expect((await w.call("GET", "/health", { headers: { host } })).statusCode, host).toBe(200);
  });

  it("locks one account after repeated wrong passwords, from any address", async () => {
    const body = { email: "owner@test.invalid", password: "wrong password here" };
    for (let i = 0; i < ACCOUNT_FAILURE_LIMIT; i++) {
      const url = i % 2 ? "/api/auth/sign-in" : "/api/auth/sign-in/email";
      const res = await w.call("POST", url, { body, headers: { "x-forwarded-for": `9.9.9.${i}` } });
      expect(res.statusCode, `try ${i}`).not.toBe(429);
    }
    const right = { email: "OWNER@test.invalid", password: "correct horse battery" };
    for (const url of ["/api/auth/sign-in", "/api/auth/sign-in/email"]) {
      const res = await w.call("POST", url, { body: right });
      expect(res.statusCode, url).toBe(429);
      expect(res.body).toContain("Too many wrong passwords");
      expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    }
    // Another account is not affected.
    const other = await w.call("POST", "/api/auth/sign-in", { body: { email: "x@test.invalid", password: "nope nope" } });
    expect(other.statusCode).toBe(401);
  });

  it("locks an email no account has exactly as it locks a real one: the answer tells nothing", async () => {
    // The real account, locked by the test above; an unknown email, locked here the same way.
    const nobody = { email: "nobody@test.invalid", password: "wrong password here" };
    for (let i = 0; i < ACCOUNT_FAILURE_LIMIT; i++) {
      const res = await w.call("POST", "/api/auth/sign-in", { body: nobody, headers: { "x-forwarded-for": `9.9.8.${i}` } });
      expect(res.statusCode, `try ${i}`).toBe(401);
      expect(res.json()).toEqual({ error: { code: "unauthenticated", message: "That email and password don't match." } });
    }
    for (const email of ["owner@test.invalid", "nobody@test.invalid"]) {
      const res = await w.call("POST", "/api/auth/sign-in", { body: { email, password: "any password" } });
      expect(res.statusCode, email).toBe(429);
      const retryAfterS = Number(res.headers["retry-after"]);
      expect(retryAfterS).toBeGreaterThan(60);
      expect(res.json(), email).toEqual({ error: { code: "rate_limited", message: accountLocked(retryAfterS) } });
    }
  });
});
