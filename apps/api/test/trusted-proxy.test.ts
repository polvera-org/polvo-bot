// POLVO_TRUSTED_PROXY (workspace container W2, spike S5): which peers may set the client address,
// and that every per-address limit keys on the address derived from it.
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ConfigError, loadConfig } from "../src/config.js";
import { TOO_MANY_TRIES, accountLocked } from "../src/http/rate-limit.js";
import { DEFAULT_TRUSTED_PROXY, parseTrustedProxy, trustedProxyCheck, trustsLoopback } from "../src/http/trusted-proxy.js";
import { ORIGIN, SKIP_MESSAGE, cookieOf, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const BASE_ENV = {
  DATABASE_URL: "postgres://x@127.0.0.1/x",
  POLVO_DATA_DIR: "/tmp/x",
  POLVO_PUBLIC_URL: "http://127.0.0.1:4420",
  BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123",
  POLVO_ISOLATION: "users",
  POLVO_AGENT_POOL: "61000-61009",
};

const problemsOf = (env: Record<string, string>): string => {
  try {
    loadConfig({ ...BASE_ENV, ...env });
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return (err as ConfigError).problems.join("\n");
  }
  return "";
};

describe("parseTrustedProxy", () => {
  it("accepts addresses and CIDRs, IPv4 and IPv6", () => {
    expect(parseTrustedProxy(" 172.30.44.1, 10.0.0.0/24 ,::1, fd00:1::/64, 127.0.0.0/8 ")).toEqual({
      entries: ["172.30.44.1/32", "10.0.0.0/24", "::1/128", "fd00:1::/64", "127.0.0.0/8"],
      problems: [],
    });
  });

  it("refuses what is not an address or CIDR", () => {
    for (const bad of ["loopback", "172.30.44", "172.30.44.1/33", "::1/129", "10.0.0.0/", "10.0.0.0/8/8", "host.lan", "1.2.3.4:80"]) {
      const { entries, problems } = parseTrustedProxy(bad);
      expect(entries, bad).toEqual([]);
      expect(problems.join(), bad).toMatch(/not an IP address or CIDR/);
    }
    expect(parseTrustedProxy(" , ").problems.join()).toMatch(/holds no address/);
  });

  it("refuses prefixes wider than /24 (IPv4, loopback aside) and /64 (IPv6)", () => {
    for (const wide of ["0.0.0.0/0", "10.0.0.0/8", "172.16.0.0/12", "172.30.0.0/16", "172.30.44.0/23", "::/0", "fd00::/48", "::ffff:0:0/96", "::ffff:10.0.0.0/112", "::/64", "127.0.0.0/7"]) {
      const { entries, problems } = parseTrustedProxy(wide);
      expect(entries, wide).toEqual([]);
      expect(problems.join(), wide).toMatch(/wider than/);
    }
    expect(parseTrustedProxy("127.0.0.0/8, ::ffff:172.30.44.0/120").problems).toEqual([]);
  });

  it("refuses Docker Desktop's NAT address and any range holding it", () => {
    for (const nat of ["192.168.65.1", "192.168.65.0/24", "192.168.65.1/32", "::ffff:192.168.65.1", "::ffff:192.168.65.0/120"]) {
      const { entries, problems } = parseTrustedProxy(nat);
      expect(entries, nat).toEqual([]);
      expect(problems.join(), nat).toMatch(/192\.168\.65\.1/);
    }
    expect(parseTrustedProxy("192.168.65.2").problems).toEqual([]);
  });

  it("tells loopback entries apart", () => {
    expect(trustsLoopback(DEFAULT_TRUSTED_PROXY)).toBe(true);
    expect(trustsLoopback(["127.0.0.2/32"])).toBe(true);
    expect(trustsLoopback(["::1/128"])).toBe(true);
    expect(trustsLoopback(["::ffff:127.0.0.1/128"])).toBe(true);
    expect(trustsLoopback(["172.30.44.1/32", "fd00::/64"])).toBe(false);
  });
});

describe("POLVO_TRUSTED_PROXY in loadConfig", () => {
  it("defaults to 127.0.0.1, as before", () => {
    expect(loadConfig(BASE_ENV).trustedProxy).toEqual(["127.0.0.1/32"]);
    expect(loadConfig({ ...BASE_ENV, POLVO_TRUSTED_PROXY: " " }).trustedProxy).toEqual(["127.0.0.1/32"]);
  });

  it("replaces the default with the list", () => {
    expect(loadConfig({ ...BASE_ENV, POLVO_TRUSTED_PROXY: "172.30.44.1" }).trustedProxy).toEqual(["172.30.44.1/32"]);
  });

  it("fails boot on a bad entry, with every problem listed", () => {
    const p = problemsOf({ POLVO_TRUSTED_PROXY: "nope, 10.0.0.0/8, 192.168.65.1" });
    expect(p).toMatch(/"nope"/);
    expect(p).toMatch(/"10\.0\.0\.0\/8"/);
    expect(p).toMatch(/"192\.168\.65\.1"/);
  });

  it("refuses loopback inside the workspace container (the pool-range check)", () => {
    expect(problemsOf({ POLVO_WORKSPACE: "container" })).toMatch(/POLVO_TRUSTED_PROXY is unset.*loopback/);
    expect(problemsOf({ POLVO_WORKSPACE: "container", POLVO_TRUSTED_PROXY: "172.30.44.1, 127.0.0.1" })).toMatch(
      /POLVO_TRUSTED_PROXY includes loopback/,
    );
    expect(loadConfig({ ...BASE_ENV, POLVO_WORKSPACE: "container", POLVO_TRUSTED_PROXY: "172.30.44.1" }).trustedProxy).toEqual([
      "172.30.44.1/32",
    ]);
    // Isolation none never runs in the container, acknowledged or not (config.ts, isolationFrom).
    expect(
      problemsOf({ POLVO_ISOLATION: "none", POLVO_UNSAFE_NO_ISOLATION: "1", POLVO_WORKSPACE: "container" }),
    ).toMatch(/POLVO_ISOLATION=none is refused inside the workspace container/);
  });
});

describe("the client address Fastify derives", () => {
  const appWith = async (entries: readonly string[]) => {
    const app = Fastify({ trustProxy: trustedProxyCheck(entries) });
    app.get("/ip", (req) => ({ ip: req.ip }));
    await app.ready();
    const ip = async (remoteAddress: string, xff?: string) =>
      (
        await app.inject({ method: "GET", url: "/ip", remoteAddress, headers: xff ? { "x-forwarded-for": xff } : {} })
      ).json<{ ip: string }>().ip;
    return { app, ip };
  };

  it("by default trusts the loopback hop only, as before", async () => {
    const { app, ip } = await appWith(DEFAULT_TRUSTED_PROXY);
    expect(await ip("127.0.0.1", "1.1.1.1, 100.64.0.7")).toBe("100.64.0.7");
    expect(await ip("::ffff:127.0.0.1", "100.64.0.7")).toBe("100.64.0.7");
    expect(await ip("172.30.44.1", "100.64.0.7")).toBe("172.30.44.1");
    expect(await ip("127.0.0.2", "100.64.0.7")).toBe("127.0.0.2");
    await app.close();
  });

  it("with a gateway listed: its XFF counts, loopback's and anyone else's does not", async () => {
    const { app, ip } = await appWith(parseTrustedProxy("172.30.44.1").entries);
    expect(await ip("172.30.44.1", "203.0.113.9")).toBe("203.0.113.9");
    expect(await ip("::ffff:172.30.44.1", "203.0.113.9")).toBe("203.0.113.9");
    expect(await ip("172.30.44.1")).toBe("172.30.44.1");
    // An agent run on the container's loopback, and any other peer: the header is ignored.
    expect(await ip("127.0.0.1", "203.0.113.9")).toBe("127.0.0.1");
    expect(await ip("172.30.44.4", "203.0.113.9")).toBe("172.30.44.4");
    await app.close();
  });

  it("walks hops from the right and stops at the first one not trusted", async () => {
    const { app, ip } = await appWith(parseTrustedProxy("172.30.44.1, 10.9.0.5").entries);
    // Client, then an inner proxy we trust: the client the inner proxy saw.
    expect(await ip("172.30.44.1", "6.6.6.6, 198.51.100.2, 10.9.0.5")).toBe("198.51.100.2");
    // A forged leftmost entry never wins over the address the trusted hop appended.
    expect(await ip("172.30.44.1", "10.9.0.5, 198.51.100.2")).toBe("198.51.100.2");
    await app.close();
  });
});

// One world at a time: worlds share the landlord pool, and starting one closes the last one's.
const gateway = "172.30.44.1";
const worldEnv = { ...BASE_ENV, POLVO_AUTH_RATE_LIMIT: "2", POLVO_SETUP_TOKEN: "setup-token-for-tests" };

const inject = (w: World, method: "POST" | "DELETE", url: string, o: { from: string; xff?: string; body: unknown; cookie?: string }) =>
  w.app.inject({
    method,
    url,
    remoteAddress: o.from,
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      ...(o.xff ? { "x-forwarded-for": o.xff } : {}),
      ...(o.cookie ? { cookie: o.cookie } : {}),
    },
    payload: JSON.stringify(o.body),
  });
/** The sentence of an error answer. */
const messageOf = (res: { json: <T>() => T }): string => res.json<{ error: { message: string } }>().error.message;
const signIn = (w: World, from: string, xff?: string) =>
  inject(w, "POST", "/api/auth/sign-in", {
    from,
    ...(xff ? { xff } : {}),
    body: { email: "nobody@test.invalid", password: "wrong password here" },
  });

describe.skipIf(!reachable)("the limiters key on the address derived from POLVO_TRUSTED_PROXY", () => {
  let proxied: World;
  /** The owner's space, made by the account deletion test; the password test deletes with it. */
  let ownerSpaceId = "";
  beforeAll(async () => {
    proxied = await startWorld({ env: { ...worldEnv, POLVO_TRUSTED_PROXY: gateway } });
  });
  afterAll(async () => {
    await proxied?.close();
  });

  it("sign-in: two forwarded clients get two buckets behind the trusted gateway", async () => {
    for (let i = 0; i < 2; i++) expect((await signIn(proxied, gateway, "203.0.113.1")).statusCode).toBe(401);
    expect((await signIn(proxied, gateway, "203.0.113.1")).statusCode).toBe(429);
    expect((await signIn(proxied, gateway, "203.0.113.2")).statusCode).toBe(401);
  });

  it("sign-in: XFF from an untrusted peer (loopback included) is ignored", async () => {
    for (let i = 0; i < 2; i++) expect((await signIn(proxied, "127.0.0.1", `198.51.100.${i}`)).statusCode).toBe(401);
    expect((await signIn(proxied, "127.0.0.1", "198.51.100.9")).statusCode).toBe(429);
  });

  it("account deletion: per forwarded client behind the trusted gateway", async () => {
    const setup = await inject(proxied, "POST", "/api/setup", {
      from: gateway,
      xff: "192.0.2.50",
      body: {
        name: "Owner",
        email: "owner@test.invalid",
        password: "correct horse battery",
        spaceName: "Home",
        setupToken: "setup-token-for-tests",
      },
    });
    expect(setup.statusCode, setup.body).toBe(201);
    const cookie = cookieOf(setup);
    const { spaceId } = setup.json<{ spaceId: string }>();
    ownerSpaceId = spaceId;
    // A wrong phrase is refused before the password is checked: only the address limit counts.
    const del = (xff: string) =>
      inject(proxied, "DELETE", "/api/account", { from: gateway, xff, cookie, body: { confirm: "nope", password: "x", spaceId } });
    for (let i = 0; i < 2; i++) expect((await del("192.0.2.60")).statusCode).toBe(400);
    const limited = await del("192.0.2.60");
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toEqual({ error: { code: "rate_limited", message: TOO_MANY_TRIES } });
    expect((await del("192.0.2.61")).statusCode).toBe(400);
  });

  it("password change: per forwarded client, and wrong passwords per user whatever the address", async () => {
    const signedIn = await inject(proxied, "POST", "/api/auth/sign-in", {
      from: gateway,
      xff: "192.0.2.70",
      body: { email: "owner@test.invalid", password: "correct horse battery" },
    });
    expect(signedIn.statusCode, signedIn.body).toBe(200);
    const cookie = cookieOf(signedIn);
    const change = (xff: string, currentPassword = "not the password") =>
      inject(proxied, "POST", "/api/account/password", {
        from: gateway,
        xff,
        cookie,
        body: { currentPassword, newPassword: "a new password" },
      });
    for (let i = 0; i < 2; i++) expect((await change("192.0.2.71")).statusCode).toBe(403);
    const limited = await change("192.0.2.71");
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toEqual({ error: { code: "rate_limited", message: TOO_MANY_TRIES } });
    // A guesser rotating addresses meets the user's own limit (20 wrong passwords).
    let res = await change("198.51.100.0");
    for (let i = 1; i < 30 && res.statusCode !== 429; i++) res = await change(`198.51.100.${i}`);
    expect(res.statusCode).toBe(429);
    const retryAfterS = Number(res.headers["retry-after"]);
    expect(retryAfterS).toBeGreaterThan(60);
    // The user's lock, not the address: says so, and when it lifts (the lock is 15 minutes).
    expect(res.json()).toEqual({ error: { code: "rate_limited", message: accountLocked(retryAfterS) } });
    expect(accountLocked(retryAfterS)).toMatch(/^Too many wrong passwords for this account\. Try again in 1[45] minutes\.$/);
    // Locked for the window: the right password from a fresh address is turned away too.
    const right = await change("198.51.100.200", "correct horse battery");
    expect(right.statusCode).toBe(429);
    expect(messageOf(right)).toMatch(/^Too many wrong passwords for this account\./);
    // The first address is still over its own limit too: the longer lock is the one named.
    const both = await change("192.0.2.71");
    expect(both.statusCode).toBe(429);
    expect(Number(both.headers["retry-after"])).toBeGreaterThan(60);
    expect(messageOf(both)).toMatch(/^Too many wrong passwords for this account\./);
    // The deletes share the lock: a fresh address meets it there too, before any password check.
    const del = await inject(proxied, "DELETE", "/api/account", {
      from: gateway,
      xff: "198.51.100.202",
      cookie,
      body: { confirm: "nope", password: "x", spaceId: ownerSpaceId },
    });
    expect(del.statusCode).toBe(429);
    expect(messageOf(del)).toMatch(/^Too many wrong passwords for this account\./);
  });
});

describe.skipIf(!reachable)("the limiters with POLVO_TRUSTED_PROXY unset", () => {
  let plain: World;
  beforeAll(async () => {
    plain = await startWorld({ env: worldEnv });
  });
  afterAll(async () => {
    await plain?.close();
  });

  it("key on the loopback proxy's XFF, as before, and ignore the gateway's", async () => {
    for (const client of ["203.0.113.1", "203.0.113.2", "203.0.113.3"])
      expect((await signIn(plain, "127.0.0.1", client)).statusCode).toBe(401);
    for (let i = 0; i < 2; i++) expect((await signIn(plain, gateway, `198.51.100.${i}`)).statusCode).toBe(401);
    expect((await signIn(plain, gateway, "198.51.100.9")).statusCode).toBe(429);
  });
});
