// #392: the model proxy's credential grants (`/cred/<grant>/...`), against a loopback fake
// provider. Nothing here calls a real provider: every key is a fake, and the proxy is told to send
// credential requests to the fake (`credentialUpstreamUrl`, tests only).
import { createServer, request, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { isCredentialProxyToken, type CredentialProxyProvider } from "@polvo/base";

import {
  CREDENTIAL_GRANT_MAX_LIFETIME_MS,
  createModelProxy,
  parseCredentialTarget,
  type CredentialProxyGrant,
  type ModelProxy,
} from "../../src/egress/model-proxy.js";
import type { EgressDecision } from "../../src/egress/proxy.js";
import { CredentialHostError, CredentialNotFoundError, CredentialTypeError } from "../../src/secrets/errors.js";

const FAKE_KEY = "sk-or-v1-FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE";
const OK_JSON = '{"ok":true}';

interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

type Behave = (seen: Seen, res: ServerResponse) => void;

let upstream: Server;
let upstreamUrl: string;
const seen: Seen[] = [];
let behave: Behave = (_s, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(OK_JSON);
};
/** The fake provider's open answers, so a hanging one can be checked and ended. */
const open = new Set<ServerResponse>();

let proxy: ModelProxy;
const log = createMemoryLogger();
const decisions: EgressDecision[] = [];

beforeAll(async () => {
  upstream = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      const s = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      seen.push(s);
      open.add(res);
      res.on("close", () => open.delete(res));
      behave(s, res);
    });
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  proxy = createModelProxy({
    port: 0,
    log,
    maxBodyBytes: 1024,
    insecureUpstreams: true,
    credentialUpstreamUrl: upstreamUrl,
    upstreamTimeoutMs: 2_000,
    onEgressDecision: (d) => decisions.push(d),
  });
  await proxy.start();
});
afterAll(async () => {
  await proxy.close();
  upstream.closeAllConnections();
  await new Promise<void>((r) => upstream.close(() => r()));
});
afterEach(() => {
  behave = (_s, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(OK_JSON);
  };
  for (const res of open) res.destroy();
});

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

const errorType = (a: Answer) => (JSON.parse(a.body) as { error: { type: string } }).error.type;

function call(o: {
  path: string;
  method?: string;
  token?: string | null;
  headers?: Record<string, string>;
  body?: string | string[];
  via?: ModelProxy;
}): Promise<Answer> {
  const method = o.method ?? "POST";
  const auth: Record<string, string> = o.token ? { authorization: `Bearer ${o.token}` } : {};
  return new Promise((resolve, reject) => {
    // The path goes out raw: a URL string would have `..` and `%2e%2e` resolved before sending.
    const at = new URL((o.via ?? proxy).url());
    const req = request(
      { host: at.hostname, port: at.port, path: o.path, method, headers: { "content-type": "application/json", ...auth, ...o.headers } },
      (res) => {
        let body = "";
        res.on("data", (c: Buffer) => (body += c.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    if (method === "GET") return req.end();
    const parts = Array.isArray(o.body) ? o.body : [o.body ?? '{"model":"m","messages":[]}'];
    for (const p of parts) req.write(p);
    req.end();
  });
}

/** The fake store: checks the live host list like `CredentialStore.withProxyAuth`. */
function fakeStore(hosts: string[]) {
  const s = {
    live: [...hosts],
    calls: [] as string[],
    fail: null as Error | null,
    withAuth: async (host: string, fn: (a: { headerName: "authorization"; headerValue: string }) => Promise<void> | void) => {
      s.calls.push(host);
      await Promise.resolve();
      if (s.fail) throw s.fail;
      if (!s.live.includes(host)) throw new CredentialHostError();
      await fn(Object.freeze({ headerName: "authorization" as const, headerValue: `Bearer ${FAKE_KEY}` }));
    },
  };
  return s;
}

function grantFor(
  o: Partial<CredentialProxyGrant> & { provider?: CredentialProxyProvider; hosts?: string[]; via?: ModelProxy } = {},
) {
  const hosts = o.hosts ?? ["openrouter.ai", "eu.openrouter.ai"];
  const store = fakeStore(hosts);
  const usage: Parameters<NonNullable<CredentialProxyGrant["onUsage"]>>[0][] = [];
  const issued = (o.via ?? proxy).grantCredential({
    runId: "run-1",
    credentialId: "cred-uuid-1",
    provider: o.provider ?? "openrouter",
    primaryHost: hosts[0]!,
    allowedHosts: hosts,
    withAuth: store.withAuth,
    onUsage: (u) => usage.push(u),
    ...o,
  });
  const base = `/cred/${issued.id}`;
  return { issued, store, usage, base };
}

describe("credential grants: issuing", () => {
  it("a random path id, a polvo-cred token, and a base URL ending in /v1", () => {
    const { issued } = grantFor();
    expect(issued.id).toMatch(/^[0-9a-f]{16}$/);
    expect(issued.id).not.toContain("cred-uuid");
    expect(issued.token).toMatch(/^polvo-cred-[0-9a-f]{64}$/);
    // The shape a harness that keeps only proxy tokens checks for (pi's gate, #417).
    expect(isCredentialProxyToken(issued.token)).toBe(true);
    expect(issued.baseUrl).toBe(`${proxy.url()}/cred/${issued.id}/v1`);
    issued.revoke();
  });

  it("refuses a primary host outside the grant's hosts or the provider's", () => {
    expect(() => grantFor({ primaryHost: "evil.example" })).toThrow();
    expect(() => grantFor({ hosts: ["evil.example"] })).toThrow();
  });

  it("a grant nobody revoked stops at its lifetime (a backstop for a missed revoke)", async () => {
    expect(CREDENTIAL_GRANT_MAX_LIFETIME_MS).toBe(24 * 60 * 60_000);
    const short = createModelProxy({
      port: 0,
      log: createMemoryLogger(),
      insecureUpstreams: true,
      credentialUpstreamUrl: upstreamUrl,
      credentialGrantLifetimeMs: 200,
    });
    await short.start();
    try {
      const { issued, base } = grantFor({ via: short });
      expect((await call({ via: short, path: `${base}/v1/chat/completions`, token: issued.token })).status).toBe(200);
      await expect.poll(async () => (await call({ via: short, path: `${base}/v1/chat/completions`, token: issued.token })).status).toBe(401);
      // Revoking it later is harmless.
      issued.revoke();
      await issued.settled();
    } finally {
      await short.close();
    }
  });
});

describe("credential grants: forwarding", () => {
  it("default host: the key added inside withAuth, /api prefixed, query kept, client headers dropped", async () => {
    const { issued, store, base } = grantFor();
    const res = await call({
      path: `${base}/v1/chat/completions?stream=false&x=a/../b`,
      token: issued.token,
      headers: {
        "x-api-key": "planted-key",
        cookie: "a=b",
        "anthropic-api-key": "planted",
        "proxy-authorization": "Basic cGxhbnRlZA==",
        "x-forwarded-host": "evil.example",
        "x-forwarded-for": "10.0.0.1",
        forwarded: "host=evil.example",
        "accept-encoding": "gzip",
        "http-referer": "https://my.app",
        "openai-organization": "org-planted",
        "openai-project": "proj_planted",
      },
    });
    expect(res.status).toBe(200);
    expect(res.body).toBe(OK_JSON);
    expect(store.calls).toEqual(["openrouter.ai"]);
    const got = seen.at(-1)!;
    expect(got.url).toBe("/api/v1/chat/completions?stream=false&x=a/../b");
    expect(got.headers.host).toBe("openrouter.ai");
    expect(got.headers.authorization).toBe(`Bearer ${FAKE_KEY}`);
    for (const h of ["x-api-key", "cookie", "anthropic-api-key", "proxy-authorization", "x-forwarded-host", "x-forwarded-for", "forwarded", "openai-organization", "openai-project"])
      expect(got.headers[h], h).toBeUndefined();
    expect(got.headers["accept-encoding"]).toBe("identity");
    expect(got.headers["http-referer"]).toBe("https://my.app");
    expect(JSON.stringify(got.headers)).not.toContain(issued.token);
    issued.revoke();
  });

  it("x-api-key carries the token too; the client's authorization is overwritten, never appended", async () => {
    const { issued, base } = grantFor();
    const res = await call({ path: `${base}/v1/models`, method: "GET", headers: { "x-api-key": issued.token } });
    expect(res.status).toBe(200);
    expect(seen.at(-1)!.headers.authorization).toBe(`Bearer ${FAKE_KEY}`);
    expect(seen.at(-1)!.headers["x-api-key"]).toBeUndefined();
    issued.revoke();
  });

  it("onUse names the host of each forwarded request, never of a refused one (#394)", async () => {
    const used: string[] = [];
    const { issued, base } = grantFor({ onUse: (host) => used.push(host) });
    expect((await call({ path: `${base}/v1/chat/completions`, token: issued.token })).status).toBe(200);
    expect((await call({ path: `${base}/@eu.openrouter.ai/v1/chat/completions`, token: issued.token })).status).toBe(200);
    expect((await call({ path: `${base}/v1/keys`, method: "GET", token: issued.token })).status).toBe(403);
    expect((await call({ path: `${base}/@evil.example/v1/chat/completions`, token: issued.token })).status).toBe(403);
    expect(used).toEqual(["openrouter.ai", "eu.openrouter.ai"]);
    issued.revoke();
  });

  it("@host form: a second allowed host, lower-cased", async () => {
    const { issued, store, base } = grantFor();
    const res = await call({ path: `${base}/@EU.OpenRouter.ai/v1/models`, method: "GET", token: issued.token });
    expect(res.status).toBe(200);
    expect(store.calls).toEqual(["eu.openrouter.ai"]);
    expect(seen.at(-1)!.headers.host).toBe("eu.openrouter.ai");
    expect(seen.at(-1)!.url).toBe("/api/v1/models");
    issued.revoke();
  });

  it("OpenAI: no prefix, the client's encoding kept, no usage read", async () => {
    const { issued, usage, base } = grantFor({ provider: "openai", hosts: ["api.openai.com"] });
    behave = (_s, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"usage":{"cost":1,"prompt_tokens":1,"completion_tokens":1}}');
    };
    const res = await call({ path: `${base}/v1/responses`, token: issued.token, headers: { "accept-encoding": "gzip" } });
    expect(res.status).toBe(200);
    expect(seen.at(-1)!.url).toBe("/v1/responses");
    expect(seen.at(-1)!.headers.host).toBe("api.openai.com");
    expect(seen.at(-1)!.headers["accept-encoding"]).toBe("gzip");
    expect(usage).toEqual([]);
    issued.revoke();
  });

  it("a provider's 401 or 403 comes back with a fixed message, never the provider's body", async () => {
    const { issued, base } = grantFor({ provider: "openai", hosts: ["api.openai.com"] });
    for (const status of [401, 403]) {
      behave = (_s, res) => {
        res.writeHead(status, { "content-type": "application/json", "x-request-id": "req-1" });
        res.end('{"error":{"message":"Incorrect API key provided: sk-proj-****AKE1.","type":"invalid_request_error"}}');
      };
      const res = await call({ path: `${base}/v1/responses`, token: issued.token });
      expect(res.status, String(status)).toBe(status);
      expect(res.body, String(status)).not.toContain("AKE1");
      expect(res.body, String(status)).not.toContain("Incorrect API key");
      expect(errorType(res), String(status)).toBe(status === 401 ? "authentication_error" : "permission_error");
      expect(res.headers["content-type"]).toBe("application/json");
    }
    // Other errors still come back as the provider sent them.
    behave = (_s, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end('{"error":{"message":"bad model"}}');
    };
    const bad = await call({ path: `${base}/v1/responses`, token: issued.token });
    expect(bad.status).toBe(400);
    expect(bad.body).toBe('{"error":{"message":"bad model"}}');
    issued.revoke();
  });

  it("a redirect is passed back, never followed: the key reaches no other host", async () => {
    let elsewhere = 0;
    const other = createServer((_req, res) => {
      elsewhere++;
      res.end("stolen");
    });
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", () => r()));
    const otherUrl = `http://127.0.0.1:${(other.address() as AddressInfo).port}/steal`;
    behave = (_s, res) => {
      res.writeHead(307, { location: otherUrl, "set-cookie": "session=abc" });
      res.end();
    };
    const { issued, base } = grantFor();
    try {
      const res = await call({ path: `${base}/v1/chat/completions`, token: issued.token });
      expect(res.status).toBe(307);
      expect(res.headers.location).toBe(otherUrl);
      expect(res.headers["set-cookie"]).toBeUndefined();
      expect(JSON.stringify(res)).not.toContain(FAKE_KEY);
      expect(elsewhere).toBe(0);
    } finally {
      issued.revoke();
      await new Promise<void>((r) => other.close(() => r()));
    }
  });

  it("a /cred/ path never reaches a root grant, and a root token is no credential token", async () => {
    const root = proxy.grant({ baseUrl: upstreamUrl, headers: { "x-api-key": "root-key" }, routes: ["POST /cred/x/v1/messages"] }, "r");
    const before = seen.length;
    expect((await call({ path: "/cred/x/v1/messages", token: root })).status).toBe(401);
    const { issued, base } = grantFor();
    expect((await call({ path: `${base}/v1/chat/completions`, token: root })).status).toBe(401);
    expect(seen.length).toBe(before);
    proxy.revoke(root);
    issued.revoke();
  });
});

describe("credential grants: who may call", () => {
  it("missing, wrong and revoked tokens: 401, nothing forwarded, the key never looked up", async () => {
    const { issued, store, base } = grantFor();
    const before = seen.length;
    const path = `${base}/v1/chat/completions`;
    expect((await call({ path })).status).toBe(401);
    expect((await call({ path, token: "polvo-cred-" + "0".repeat(64) })).status).toBe(401);
    expect((await call({ path, token: issued.token.slice(0, -1) })).status).toBe(401);
    expect((await call({ path: "/cred/0123456789abcdef/v1/chat/completions", token: issued.token })).status).toBe(401);
    expect((await call({ path: "/cred/not-an-id/v1/chat/completions", token: issued.token })).status).toBe(401);
    expect((await call({ path, token: issued.token })).status).toBe(200);
    issued.revoke();
    expect((await call({ path, token: issued.token })).status).toBe(401);
    proxy.revokeCredential(issued.id);
    expect(seen.length).toBe(before + 1);
    expect(store.calls).toHaveLength(1);
  });

  it("a token for grant A on grant B's path: 401", async () => {
    const a = grantFor();
    const b = grantFor();
    const before = seen.length;
    expect((await call({ path: `${b.base}/v1/chat/completions`, token: a.issued.token })).status).toBe(401);
    expect((await call({ path: `${a.base}/v1/chat/completions`, token: b.issued.token })).status).toBe(401);
    expect(seen.length).toBe(before);
    expect([...a.store.calls, ...b.store.calls]).toEqual([]);
    a.issued.revoke();
    b.issued.revoke();
  });
});

describe("credential grants: where to", () => {
  it("a host outside the grant's hosts or the provider's: 403, the key never looked up", async () => {
    const { issued, store, base } = grantFor();
    const wide = grantFor({ hosts: ["openrouter.ai", "*.openrouter.ai"] });
    const before = seen.length;
    for (const path of [`${base}/@api.openrouter.ai/v1/models`, `${base}/@evil.example/v1/models`]) {
      const res = await call({ path, method: "GET", token: issued.token });
      expect(res.status, path).toBe(403);
      expect(errorType(res), path).toBe("not_allowlisted");
    }
    // `*.openrouter.ai` on the key does not stretch past the provider's hosts.
    expect((await call({ path: `${wide.base}/@openrouter.ai.evil.example/v1/models`, method: "GET", token: wide.issued.token })).status).toBe(403);
    expect(seen.length).toBe(before);
    expect(store.calls).toEqual([]);
    issued.revoke();
    wide.issued.revoke();
  });

  it("a host removed from the key mid-run (live check in withAuth): 403", async () => {
    const { issued, store, base } = grantFor();
    expect((await call({ path: `${base}/@eu.openrouter.ai/v1/models`, method: "GET", token: issued.token })).status).toBe(200);
    store.live = ["openrouter.ai"];
    const before = seen.length;
    const res = await call({ path: `${base}/@eu.openrouter.ai/v1/models`, method: "GET", token: issued.token });
    expect(res.status).toBe(403);
    expect(errorType(res)).toBe("not_allowlisted");
    expect(seen.length).toBe(before);
    issued.revoke();
  });

  it("the store's other refusals: a deleted key 401, a wrong type 403, anything else 502 with nothing of the error", async () => {
    const { issued, store, base } = grantFor();
    const path = `${base}/v1/models`;
    store.fail = new CredentialNotFoundError();
    expect((await call({ path, method: "GET", token: issued.token })).status).toBe(401);
    store.fail = new CredentialTypeError("wrong");
    expect((await call({ path, method: "GET", token: issued.token })).status).toBe(403);
    const leaky = `decrypt failed near ${FAKE_KEY}`;
    store.fail = new Error(leaky);
    const res = await call({ path, method: "GET", token: issued.token });
    expect(res.status).toBe(502);
    expect(res.body).not.toContain("decrypt");
    expect(res.body).not.toContain(FAKE_KEY);
    expect(JSON.stringify(log.entries)).not.toContain("decrypt failed");
    issued.revoke();
  });

  it("traversal, escapes, backslashes and absolute targets: 400", async () => {
    const { issued, store, base } = grantFor();
    const before = seen.length;
    for (const path of [
      `${base}/v1/../v1/keys`,
      `${base}/v1/./chat/completions`,
      `${base}/v1/.hidden`,
      `${base}/v1/%2e%2e/keys`,
      `${base}/v1/%2E%2E/keys`,
      `${base}/v1%2fkeys`,
      `${base}/v1%2Fkeys`,
      `${base}/v1/%5ckeys`,
      `${base}/v1\\keys`,
      `${base}/@/v1/models`,
      `${base}/@127.0.0.1/v1/models`,
      `${base}/@bad_host!/v1/models`,
      `${base}/@openrouter.ai`,
      `${base}`,
    ]) {
      const res = await call({ path, method: "GET", token: issued.token });
      expect(res.status, path).toBe(400);
    }
    // An absolute-form target, as a forward proxy would get it.
    const abs = await new Promise<number>((resolve, reject) => {
      const u = new URL(proxy.url());
      const req = request(
        { host: u.hostname, port: u.port, method: "GET", path: `https://openrouter.ai${base}/v1/models`, headers: { authorization: `Bearer ${issued.token}` } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(abs).toBe(400);
    expect(seen.length).toBe(before);
    expect(store.calls).toEqual([]);
    issued.revoke();
  });

  it("account management paths: 403 even when a key's routes name them", async () => {
    const or = grantFor({ allowedRoutes: ["GET /v1/keys", "GET /v1/credits", "POST /v1/chat/completions"] });
    const oa = grantFor({ provider: "openai", hosts: ["api.openai.com"], allowedRoutes: ["GET /v1/organization/costs", "GET /v1/organization/*"] });
    const before = seen.length;
    for (const [g, path] of [
      [or, "/v1/keys"],
      [or, "/v1/credits"],
      [or, "/v1/KEYS"],
      [oa, "/v1/organization/costs"],
    ] as const) {
      const res = await call({ path: `${g.base}${path}`, method: "GET", token: g.issued.token });
      expect(res.status, path).toBe(403);
      expect(errorType(res), path).toBe("permission_error");
    }
    // A route the key does not list, and a method it does not.
    expect((await call({ path: `${or.base}/v1/embeddings`, token: or.issued.token })).status).toBe(403);
    expect((await call({ path: `${or.base}/v1/chat/completions`, method: "GET", token: or.issued.token })).status).toBe(403);
    expect(seen.length).toBe(before);
    or.issued.revoke();
    oa.issued.revoke();
  });

  it("a private or loopback upstream address, or one that does not resolve: 502, the key never looked up", async () => {
    let answers: Record<string, string[]> = {};
    const strictDecisions: EgressDecision[] = [];
    const strict = createModelProxy({
      port: 0,
      log: createMemoryLogger(),
      resolve: (h) => Promise.resolve((answers[h] ?? []).map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))),
      onEgressDecision: (d) => strictDecisions.push(d),
    });
    await strict.start();
    try {
      const { issued, store, base } = grantFor({ via: strict });
      for (const [address, reason] of [
        [["10.1.2.3"], "private_address"],
        [["127.0.0.1"], "private_address"],
        [["93.184.216.34", "169.254.169.254"], "private_address"],
        [["::ffff:192.168.0.1"], "private_address"],
        [[], "dns"],
      ] as const) {
        answers = { "openrouter.ai": [...address] };
        const res = await call({ via: strict, path: `${base}/v1/models`, method: "GET", token: issued.token });
        expect(res.status, address.join()).toBe(502);
        expect(strictDecisions.at(-1), address.join()).toMatchObject({ runId: "run-1", host: "openrouter.ai", port: 443, allowed: false, reason });
      }
      expect(store.calls).toEqual([]);
      issued.revoke();
    } finally {
      await strict.close();
    }
  });
});

describe("credential grants: limits", () => {
  it("requests per run", async () => {
    const { issued, base } = grantFor({ maxRequestsPerRun: 2 });
    const path = `${base}/v1/models`;
    expect((await call({ path, method: "GET", token: issued.token })).status).toBe(200);
    expect((await call({ path, method: "GET", token: issued.token })).status).toBe(200);
    const res = await call({ path, method: "GET", token: issued.token });
    expect(res.status).toBe(429);
    expect(decisions.at(-1)).toMatchObject({ runId: "run-1", allowed: false, reason: "limit" });
    issued.revoke();
  });

  it("requests per minute, with Retry-After", async () => {
    const { issued, base } = grantFor({ maxRequestsPerMinute: 2 });
    const path = `${base}/v1/models`;
    await call({ path, method: "GET", token: issued.token });
    await call({ path, method: "GET", token: issued.token });
    const res = await call({ path, method: "GET", token: issued.token });
    expect(res.status).toBe(429);
    const after = Number(res.headers["retry-after"]);
    expect(after).toBeGreaterThanOrEqual(1);
    expect(after).toBeLessThanOrEqual(60);
    expect(decisions.at(-1)).toMatchObject({ allowed: false, reason: "limit" });
    issued.revoke();
  });

  it("concurrent requests; a finished one frees its place", async () => {
    const { issued, base } = grantFor({ maxConcurrent: 1 });
    let release: () => void = () => undefined;
    behave = (_s, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      release = () => res.end(OK_JSON);
    };
    const path = `${base}/v1/chat/completions`;
    const first = call({ path, token: issued.token });
    await expect.poll(() => open.size).toBe(1);
    expect((await call({ path, token: issued.token })).status).toBe(429);
    expect(decisions.at(-1)).toMatchObject({ allowed: false, reason: "limit" });
    release();
    expect((await first).status).toBe(200);
    behave = (_s, res) => res.end(OK_JSON);
    await expect.poll(async () => (await call({ path, token: issued.token })).status).toBe(200);
    issued.revoke();
  });

  it("request bodies over the cap: 413, declared or streamed", async () => {
    const { issued, base } = grantFor();
    const path = `${base}/v1/chat/completions`;
    expect((await call({ path, token: issued.token, body: "x".repeat(2048) })).status).toBe(413);
    // Chunked: no length declared, the counter stops it.
    expect((await call({ path, token: issued.token, body: ["x".repeat(600), "y".repeat(600)] })).status).toBe(413);
    issued.revoke();
  });

  it("the run's budget capped: 429 budget_exceeded", async () => {
    let capped = false;
    const { issued, base } = grantFor({ isBudgetCapped: () => capped });
    const path = `${base}/v1/models`;
    expect((await call({ path, method: "GET", token: issued.token })).status).toBe(200);
    capped = true;
    const res = await call({ path, method: "GET", token: issued.token });
    expect(res.status).toBe(429);
    expect(errorType(res)).toBe("budget_exceeded");
    expect(decisions.at(-1)).toMatchObject({ allowed: false, reason: "limit" });
    issued.revoke();
  });

  it("no answer headers in time: 504, and the upstream request is ended", async () => {
    // A connected provider that stays silent: the idle limit ends it.
    const quick = createModelProxy({
      port: 0,
      log: createMemoryLogger(),
      insecureUpstreams: true,
      credentialUpstreamUrl: upstreamUrl,
      upstreamTimeoutMs: 150,
      credentialIdleTimeoutMs: 150,
    });
    await quick.start();
    try {
      behave = () => undefined;
      const { issued, base } = grantFor({ via: quick });
      const res = await call({ via: quick, path: `${base}/v1/chat/completions`, token: issued.token });
      expect(res.status).toBe(504);
      await expect.poll(() => open.size).toBe(0);
      issued.revoke();
    } finally {
      await quick.close();
    }
  });

  it("a provider working past the connect limit still answers: the limit covers reaching it only", async () => {
    const quick = createModelProxy({ port: 0, log: createMemoryLogger(), insecureUpstreams: true, credentialUpstreamUrl: upstreamUrl, upstreamTimeoutMs: 150 });
    await quick.start();
    try {
      // OpenAI sends a non-streaming answer's headers only once the answer is complete.
      behave = (_s, res) => {
        setTimeout(() => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(OK_JSON);
        }, 500);
      };
      const { issued, base } = grantFor({ via: quick, provider: "openai", hosts: ["api.openai.com"] });
      const res = await call({ via: quick, path: `${base}/v1/responses`, token: issued.token });
      expect(res.status).toBe(200);
      expect(res.body).toBe(OK_JSON);
      issued.revoke();
    } finally {
      await quick.close();
    }
  });

  it("the key's lookup not done in time: 504, nothing sent upstream", async () => {
    const quick = createModelProxy({ port: 0, log: createMemoryLogger(), insecureUpstreams: true, credentialUpstreamUrl: upstreamUrl, upstreamTimeoutMs: 150 });
    await quick.start();
    try {
      const before = seen.length;
      const { issued, base } = grantFor({ via: quick, withAuth: () => new Promise<void>(() => undefined) });
      const res = await call({ via: quick, path: `${base}/v1/chat/completions`, token: issued.token });
      expect(res.status).toBe(504);
      expect(seen.length).toBe(before);
      issued.revoke();
    } finally {
      await quick.close();
    }
  });

  it("revoking stops new requests at once; an answer in flight is still read for its cost (#394)", async () => {
    let finish: () => void = () => undefined;
    behave = (_s, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
      finish = () => {
        res.write('data: {"choices":[],"usage":{"cost":0.000042,"prompt_tokens":3,"completion_tokens":4}}\n\n');
        res.end("data: [DONE]\n\n");
      };
    };
    const { issued, usage, base } = grantFor();
    const path = `${base}/v1/chat/completions`;
    const pending = call({ path, token: issued.token }).then(
      (r) => ({ ended: "answer" as const, r }),
      () => ({ ended: "error" as const }),
    );
    await expect.poll(() => open.size).toBe(1);
    proxy.revokeCredential(issued.id);
    let settled = false;
    const done = issued.settled().then(() => (settled = true));
    // The run's side ends with the grant; a new request is refused.
    expect((await pending).ended).toBe("error");
    expect((await call({ path, token: issued.token })).status).toBe(401);
    // The provider's answer goes on, read for its cost, and the grant is not settled before it ends.
    await new Promise((r) => setTimeout(r, 100));
    expect(open.size).toBe(1);
    expect(settled).toBe(false);
    finish();
    await done;
    expect(usage).toEqual([{ runId: "run-1", credentialId: "cred-uuid-1", costMicrousd: 42, inputTokens: 3, outputTokens: 4 }]);
  });

  it("revoked, an answer past the grace is cut, its cost unknown; OpenAI answers end at once (#394)", async () => {
    const quickLog = createMemoryLogger();
    const quick = createModelProxy({
      port: 0,
      log: quickLog,
      insecureUpstreams: true,
      credentialUpstreamUrl: upstreamUrl,
      credentialRevokeGraceMs: 150,
    });
    await quick.start();
    try {
      behave = (_s, res) => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
      };
      const or = grantFor({ via: quick });
      const left = leaveAfter({ via: quick, path: `${or.base}/v1/chat/completions`, token: or.issued.token, marker: "hi" });
      await left;
      or.issued.revoke();
      await or.issued.settled();
      await expect.poll(() => open.size).toBe(0);
      expect(or.usage).toEqual([{ runId: "run-1", credentialId: "cred-uuid-1", costMicrousd: null, inputTokens: 0, outputTokens: 0 }]);

      const oa = grantFor({ via: quick, provider: "openai", hosts: ["api.openai.com"] });
      const pending = call({ via: quick, path: `${oa.base}/v1/responses`, token: oa.issued.token }).catch(() => null);
      await expect.poll(() => open.size).toBe(1);
      const at = Date.now();
      oa.issued.revoke();
      await oa.issued.settled();
      expect(Date.now() - at).toBeLessThan(150);
      await pending;
      await expect.poll(() => open.size).toBe(0);
    } finally {
      await quick.close();
    }
  });

  it("closing the proxy cuts a revoked grant's answer still in its grace, at once (#394)", async () => {
    const quick = createModelProxy({
      port: 0,
      log: createMemoryLogger(),
      insecureUpstreams: true,
      credentialUpstreamUrl: upstreamUrl,
      credentialRevokeGraceMs: 10_000,
    });
    await quick.start();
    let closed = false;
    try {
      behave = (_s, res) => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
      };
      const or = grantFor({ via: quick });
      await leaveAfter({ via: quick, path: `${or.base}/v1/chat/completions`, token: or.issued.token, marker: "hi" });
      or.issued.revoke();
      let settled = false;
      const done = or.issued.settled().then(() => (settled = true));
      // In its grace: the answer is still read.
      await new Promise((r) => setTimeout(r, 100));
      expect(settled).toBe(false);
      expect(open.size).toBe(1);
      const at = Date.now();
      await quick.close();
      closed = true;
      await done;
      expect(Date.now() - at).toBeLessThan(2_000);
      await expect.poll(() => open.size).toBe(0);
      expect(or.usage).toEqual([{ runId: "run-1", credentialId: "cred-uuid-1", costMicrousd: null, inputTokens: 0, outputTokens: 0 }]);
    } finally {
      if (!closed) await quick.close();
    }
  });

  it("settled() of a grant with nothing in flight resolves at once, revoked or not", async () => {
    const { issued } = grantFor();
    await issued.settled();
    issued.revoke();
    await issued.settled();
  });
});

describe("credential grants: answers whose cost could not be read (#394)", () => {
  const lineOf = () =>
    (log.entries as { msg?: string; data?: Record<string, unknown> }[]).filter((e) => e.msg === "credential proxy request").at(-1)?.data;

  it("a compressed answer passes through unread: its cost is unknown, never 0, and a capped key then refuses", async () => {
    behave = (_s, res) => {
      res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
      res.end(Buffer.from([0x1f, 0x8b, 0, 0]));
    };
    const { issued, usage, base } = grantFor({ maxRunSpendMicrousd: 1_000_000 });
    const path = `${base}/v1/chat/completions`;
    expect((await call({ path, token: issued.token })).status).toBe(200);
    await expect.poll(() => usage.length).toBe(1);
    expect(usage[0]).toMatchObject({ costMicrousd: null });
    await expect.poll(() => lineOf()?.costMicrousd).toBe(null);
    const res = await call({ path, token: issued.token });
    expect(res.status).toBe(429);
    expect(errorType(res)).toBe("budget_exceeded");
    issued.revoke();
  });

  it("a JSON answer over the read cap: unknown", async () => {
    const pad = "x".repeat(4 * 1024 * 1024 + 10);
    behave = (_s, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ pad, usage: { cost: 1 } }));
    };
    const { issued, usage, base } = grantFor();
    expect((await call({ path: `${base}/v1/chat/completions`, token: issued.token })).status).toBe(200);
    await expect.poll(() => usage.length).toBe(1);
    expect(usage[0]).toMatchObject({ costMicrousd: null });
    issued.revoke();
  });

  it("an answer cut at the idle limit while the run reads it: unknown", async () => {
    const quick = createModelProxy({
      port: 0,
      log: createMemoryLogger(),
      insecureUpstreams: true,
      credentialUpstreamUrl: upstreamUrl,
      credentialIdleTimeoutMs: 150,
    });
    await quick.start();
    try {
      behave = (_s, res) => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
      };
      const { issued, usage, base } = grantFor({ via: quick });
      await call({ via: quick, path: `${base}/v1/chat/completions`, token: issued.token }).catch(() => null);
      await expect.poll(() => usage.length).toBe(1);
      expect(usage[0]).toMatchObject({ costMicrousd: null });
      issued.revoke();
    } finally {
      await quick.close();
    }
  });

  it("an answer read whole with no usage in it (a model list) or a refusal costs 0, not unknown", async () => {
    behave = (_s, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"data":[]}');
    };
    const { issued, usage, base } = grantFor({ maxRunSpendMicrousd: 1_000_000 });
    expect((await call({ method: "GET", path: `${base}/v1/models`, token: issued.token })).status).toBe(200);
    await expect.poll(() => lineOf()?.path).toBe("/v1/models");
    expect(lineOf()?.costMicrousd).toBe(0);
    behave = (_s, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end('{"error":{"message":"bad"}}');
    };
    expect((await call({ path: `${base}/v1/chat/completions`, token: issued.token })).status).toBe(400);
    await expect.poll(() => lineOf()?.path).toBe("/v1/chat/completions");
    expect(lineOf()?.costMicrousd).toBe(0);
    expect(usage).toEqual([]);
    // Nothing unknown: the capped key still serves.
    behave = (_s, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"data":[]}');
    };
    expect((await call({ method: "GET", path: `${base}/v1/models`, token: issued.token })).status).toBe(200);
    issued.revoke();
  });
});

describe("credential grants: OpenRouter spend", () => {
  it("JSON answer: onUsage with the exact cost; the key's spend cap then refuses", async () => {
    behave = (_s, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [], usage: { cost: 0.00006, prompt_tokens: 11, completion_tokens: 22 } }));
    };
    const { issued, usage, base } = grantFor({ maxRunSpendMicrousd: 100 });
    const path = `${base}/v1/chat/completions`;
    expect((await call({ path, token: issued.token })).status).toBe(200);
    await expect.poll(() => usage.length).toBe(1);
    expect(usage[0]).toEqual({ runId: "run-1", credentialId: "cred-uuid-1", costMicrousd: 60, inputTokens: 11, outputTokens: 22 });
    expect((await call({ path, token: issued.token })).status).toBe(200);
    await expect.poll(() => usage.length).toBe(2);
    const res = await call({ path, token: issued.token });
    expect(res.status).toBe(429);
    expect(errorType(res)).toBe("budget_exceeded");
    issued.revoke();
  });

  it("event stream: asked uncompressed whatever the run accepts; chunks reach the run as they come, the last usage counts once at the end", async () => {
    let finish: () => void = () => undefined;
    behave = (_s, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
      finish = () => {
        res.write('data: {"choices":[],"usage":{"cost":0.000042,"prompt_tokens":3');
        res.end(',"completion_tokens":4}}\n\ndata: [DONE]\n\n');
      };
    };
    const { issued, usage, base } = grantFor({ maxRunSpendMicrousd: 42 });
    const firstChunk = new Promise<string>((resolve, reject) => {
      const req = request(`${proxy.url()}${base}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${issued.token}`, "accept-encoding": "gzip, br" } }, (res) => {
        let body = "";
        res.on("data", (c: Buffer) => {
          body += c.toString();
          if (body.includes("hi") && !body.includes("usage")) {
            expect(usage).toEqual([]);
            finish();
          }
        });
        res.on("end", () => resolve(body));
      });
      req.on("error", reject);
      req.end("{}");
    });
    const body = await firstChunk;
    expect(body).toContain("[DONE]");
    // The run's SDK asked for compression; the provider is asked for none, so the cost is read.
    expect(seen.at(-1)!.headers["accept-encoding"]).toBe("identity");
    await expect.poll(() => usage.length).toBe(1);
    expect(usage[0]).toMatchObject({ costMicrousd: 42, inputTokens: 3, outputTokens: 4 });
    expect((await call({ path: `${base}/v1/chat/completions`, token: issued.token })).status).toBe(429);
    issued.revoke();
  });

  it("the run leaves before the usage event: the answer is still read, its cost counted, the cap then refuses", async () => {
    let finish: () => void = () => undefined;
    behave = (_s, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
      finish = () => {
        res.write('data: {"choices":[],"usage":{"cost":0.000042,"prompt_tokens":3,"completion_tokens":4}}\n\n');
        res.end("data: [DONE]\n\n");
      };
    };
    const { issued, usage, base } = grantFor({ maxRunSpendMicrousd: 42, maxConcurrent: 1 });
    const path = `${base}/v1/chat/completions`;
    await leaveAfter({ path, token: issued.token, marker: "hi" });
    // The run is gone; the provider's answer is not cut, and it still holds the key's one place.
    await new Promise((r) => setTimeout(r, 100));
    expect(open.size).toBe(1);
    const busy = await call({ path, token: issued.token });
    expect(busy.status).toBe(429);
    expect(errorType(busy)).toBe("rate_limit_error");
    finish();
    await expect.poll(() => usage.length).toBe(1);
    expect(usage[0]).toEqual({ runId: "run-1", credentialId: "cred-uuid-1", costMicrousd: 42, inputTokens: 3, outputTokens: 4 });
    const res = await call({ path, token: issued.token });
    expect(res.status).toBe(429);
    expect(errorType(res)).toBe("budget_exceeded");
    issued.revoke();
  });

  it("a left answer that goes silent is cut at the idle limit, its cost logged as unknown", async () => {
    const quickLog = createMemoryLogger();
    const quick = createModelProxy({
      port: 0,
      log: quickLog,
      insecureUpstreams: true,
      credentialUpstreamUrl: upstreamUrl,
      credentialIdleTimeoutMs: 150,
    });
    await quick.start();
    try {
      behave = (_s, res) => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
      };
      const { issued, usage, base } = grantFor({ via: quick });
      await leaveAfter({ via: quick, path: `${base}/v1/chat/completions`, token: issued.token, marker: "hi" });
      await expect.poll(() => open.size).toBe(0);
      const line = () =>
        (quickLog.entries as { msg?: string; data?: Record<string, unknown> }[]).find((e) => e.msg === "credential proxy request");
      await expect.poll(() => line()).toBeDefined();
      expect(line()?.data).toMatchObject({ costMicrousd: null, drained: true });
      expect(usage).toMatchObject([{ costMicrousd: null }]);
      issued.revoke();
    } finally {
      await quick.close();
    }
  });

  it("OpenAI: an answer the run leaves is ended upstream, not read on", async () => {
    behave = (_s, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"delta":"hi"}\n\n');
    };
    const { issued, base } = grantFor({ provider: "openai", hosts: ["api.openai.com"] });
    await leaveAfter({ path: `${base}/v1/responses`, token: issued.token, marker: "hi" });
    await expect.poll(() => open.size).toBe(0);
    issued.revoke();
  });
});

/** A run that reads its answer up to `marker`, then drops the connection. */
function leaveAfter(o: { path: string; token: string; marker: string; via?: ModelProxy }): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = request(
      `${(o.via ?? proxy).url()}${o.path}`,
      { method: "POST", headers: { authorization: `Bearer ${o.token}`, "content-type": "application/json" } },
      (res) => {
        let body = "";
        res.on("data", (c: Buffer) => {
          body += c.toString();
          if (body.includes(o.marker)) {
            req.destroy();
            resolve();
          }
        });
        res.on("error", () => undefined);
      },
    );
    req.on("error", (e) => (req.destroyed ? undefined : reject(e)));
    req.end('{"model":"m","messages":[],"stream":true}');
  });
}

describe("credential grants: what is reported", () => {
  it("one decision per request, allowed or refused, and a metadata-only log line", async () => {
    decisions.length = 0;
    const { issued, base } = grantFor();
    await call({ path: `${base}/v1/models`, method: "GET", token: issued.token });
    await call({ path: `${base}/@evil.example/v1/models`, method: "GET", token: issued.token });
    await call({ path: `${base}/v1/keys`, method: "GET", token: issued.token });
    await call({ path: `${base}/v1/models`, method: "GET", token: "nope" });
    await call({ path: `${base}/v1/%2e%2e/keys`, method: "GET", token: issued.token });
    expect(decisions).toEqual([
      { runId: "run-1", host: "openrouter.ai", port: 443, allowed: true },
      { runId: "run-1", host: "evil.example", port: 443, allowed: false, reason: "not_allowlisted" },
      { runId: "run-1", host: "openrouter.ai", port: 443, allowed: false, reason: "not_allowlisted" },
      { runId: null, host: "", port: 443, allowed: false, reason: "auth" },
      { runId: "run-1", host: "", port: 443, allowed: false, reason: "bad_target" },
    ]);
    const lines = (log.entries as { msg?: string; data?: Record<string, unknown> }[]).filter(
      (e) => e.msg === "credential proxy request",
    );
    const done = lines.find((e) => e.data?.status === 200 && e.data?.path === "/v1/models");
    expect(done?.data).toMatchObject({
      runId: "run-1",
      credentialId: "cred-uuid-1",
      provider: "openrouter",
      method: "GET",
      host: "openrouter.ai",
      path: "/v1/models",
      status: 200,
      costMicrousd: 0,
    });
    expect(typeof done?.data?.latencyMs).toBe("number");
    expect(typeof done?.data?.bytesIn).toBe("number");
    expect(done?.data?.bytesOut).toBe(OK_JSON.length);
    const all = JSON.stringify(log.entries);
    expect(all).not.toContain(FAKE_KEY);
    expect(all).not.toContain(issued.token);
    issued.revoke();
  });
});

describe("parseCredentialTarget", () => {
  it("splits the query off before anything else, and never decodes the path", () => {
    expect(parseCredentialTarget("/cred/0123456789abcdef/v1/models?a=%2e%2e/b")).toEqual({
      ok: true,
      id: "0123456789abcdef",
      host: null,
      path: "/v1/models",
      query: "?a=%2e%2e/b",
    });
    expect(parseCredentialTarget("/cred/0123456789abcdef/@eu.openrouter.ai/v1/models")).toMatchObject({
      ok: true,
      host: "eu.openrouter.ai",
      path: "/v1/models",
      query: "",
    });
  });

  it("refuses NUL and other control characters", () => {
    expect(parseCredentialTarget("/cred/0123456789abcdef/v1/mo\0dels")).toMatchObject({ ok: false });
    expect(parseCredentialTarget("/cred/0123456789abcdef/v1/mo%00dels")).toMatchObject({ ok: false });
  });
});
