// S-01 (design §6.3): the model proxy, against a fake upstream. Fake credentials only: an OAuth
// token shaped like `claude setup-token`'s and an API key shaped like Anthropic's. With
// POLVO_TEST_CLAUDE_TOKEN set, one real call checks the OAuth path end to end.
import type { LookupAddress, LookupOptions } from "node:dns";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMemoryLogger } from "@polvo/kernel/testing";

import { createModelProxy, pinnedLookup, type ModelProxy } from "../../src/egress/model-proxy.js";

const FAKE_OAUTH = "sk-ant-oat01-FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE";
const FAKE_KEY = "sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE";
const ROUTES = ["POST /v1/messages", "POST /v1/messages/count_tokens"];

let upstream: Server;
let upstreamUrl: string;
const seen: { url: string; headers: IncomingHttpHeaders; body: string }[] = [];
let proxy: ModelProxy;
const log = createMemoryLogger();

beforeAll(async () => {
  upstream = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      seen.push({ url: req.url ?? "", headers: req.headers, body });
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("event: message_start\ndata: {}\n\n");
      setTimeout(() => res.end("event: message_stop\ndata: {}\n\n"), 20);
    });
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  // The fake upstream is plain http on loopback: only this test proxy may forward there.
  proxy = createModelProxy({ port: 0, log, maxBodyBytes: 1024, insecureUpstreams: true });
  await proxy.start();
});
afterAll(async () => {
  await proxy.close();
  await new Promise<void>((r) => upstream.close(() => r()));
});

function call(o: {
  via?: ModelProxy;
  path?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      `${(o.via ?? proxy).url()}${o.path ?? "/v1/messages?beta=true"}`,
      { method: o.method ?? "POST", headers: { "content-type": "application/json", ...o.headers } },
      (res) => {
        let body = "";
        res.on("data", (c: Buffer) => (body += c.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    if ((o.method ?? "POST") === "GET") req.end();
    else req.end(o.body ?? '{"model":"m","messages":[]}');
  });
}

const oauth = () => ({
  baseUrl: upstreamUrl,
  headers: { authorization: `Bearer ${FAKE_OAUTH}`, "anthropic-beta": "oauth-2025-04-20" },
  routes: ROUTES,
});
const apiKey = () => ({ baseUrl: upstreamUrl, headers: { "x-api-key": FAKE_KEY }, routes: ROUTES });

describe("model proxy", () => {
  it("refuses an unknown token with 401, and never reaches upstream", async () => {
    const before = seen.length;
    expect((await call({ headers: { authorization: "Bearer nope" } })).status).toBe(401);
    expect((await call({ headers: { "x-api-key": FAKE_KEY } })).status).toBe(401);
    expect((await call({})).status).toBe(401);
    expect(seen.length).toBe(before);
  });

  it("refuses a route outside the grant with 403", async () => {
    const token = proxy.grant(apiKey(), "r1");
    expect((await call({ path: "/v1/models", method: "GET", headers: { "x-api-key": token } })).status).toBe(403);
    expect((await call({ path: "/v1/files", headers: { "x-api-key": token } })).status).toBe(403);
    proxy.revoke(token);
  });

  it("OAuth: swaps the run token for the bearer, merges the beta header, streams back", async () => {
    const token = proxy.grant(oauth(), "r2");
    const res = await call({
      headers: {
        authorization: `Bearer ${token}`,
        "anthropic-beta": "claude-code-20250219",
        "x-api-key": "planted",
        cookie: "a=b",
      },
    });
    expect(res.status).toBe(200);
    expect(res.body).toContain("message_start");
    expect(res.body).toContain("message_stop");
    const got = seen.at(-1)!;
    expect(got.url).toBe("/v1/messages?beta=true");
    expect(got.headers.authorization).toBe(`Bearer ${FAKE_OAUTH}`);
    expect(got.headers["x-api-key"]).toBeUndefined();
    expect(got.headers.cookie).toBeUndefined();
    expect(String(got.headers["anthropic-beta"]).split(",")).toEqual([
      "claude-code-20250219",
      "oauth-2025-04-20",
    ]);
    expect(JSON.stringify(got.headers)).not.toContain(token);
    proxy.revoke(token);
  });

  it("API key: x-api-key upstream, no bearer, count_tokens allowed", async () => {
    const token = proxy.grant(apiKey(), "r3");
    const res = await call({ path: "/v1/messages/count_tokens", headers: { "x-api-key": token } });
    expect(res.status).toBe(200);
    const got = seen.at(-1)!;
    expect(got.headers["x-api-key"]).toBe(FAKE_KEY);
    expect(got.headers.authorization).toBeUndefined();
    proxy.revoke(token);
  });

  it("OpenAI-compatible under a base path (OpenRouter's /api): the bearer swapped, the path joined, nothing else routed", async () => {
    const FAKE_BEARER = "sk-or-v1-FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE";
    const token = proxy.grant(
      { baseUrl: `${upstreamUrl}/api`, headers: { authorization: `Bearer ${FAKE_BEARER}` }, routes: ["POST /v1/chat/completions"] },
      "r-openai",
    );
    const before = seen.length;
    const res = await call({ path: "/v1/chat/completions", headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    const got = seen.at(-1)!;
    expect(got.url).toBe("/api/v1/chat/completions");
    expect(got.headers.authorization).toBe(`Bearer ${FAKE_BEARER}`);
    expect(JSON.stringify(got.headers)).not.toContain(token);
    for (const path of ["/v1/responses", "/v1/models", "/api/v1/chat/completions", "/v1/chat/completions/../embeddings"])
      expect((await call({ path, headers: { authorization: `Bearer ${token}` } })).status).toBe(403);
    expect(seen.length).toBe(before + 1);
    proxy.revoke(token);
  });

  it("caps the request body", async () => {
    const token = proxy.grant(apiKey(), "r4");
    const res = await call({ headers: { "x-api-key": token }, body: "x".repeat(4096) });
    expect(res.status).toBe(413);
    proxy.revoke(token);
  });

  it("a revoked grant stops working at once, and nothing secret is logged", async () => {
    const token = proxy.grant(oauth(), "r5");
    expect((await call({ headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    proxy.revoke(token);
    expect((await call({ headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
    const logged = JSON.stringify(log.entries ?? log);
    expect(logged).not.toContain(FAKE_OAUTH);
    expect(logged).not.toContain(FAKE_KEY);
  });
});

describe("model proxy, upstreams (https and public addresses only)", () => {
  const strictLog = createMemoryLogger();
  const lookups: string[] = [];
  let answers: Record<string, string[]> = {};
  let strict: ModelProxy;
  beforeAll(async () => {
    strict = createModelProxy({
      port: 0,
      log: strictLog,
      resolve: (host) => {
        lookups.push(host);
        return Promise.resolve((answers[host] ?? []).map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
      },
    });
    await strict.start();
  });
  afterAll(() => strict.close());

  const refusedFor = async (baseUrl: string) => {
    const token = strict.grant({ baseUrl, headers: { "x-api-key": FAKE_KEY }, routes: ROUTES }, "r-up");
    const before = seen.length;
    const res = await call({ via: strict, headers: { "x-api-key": token } });
    strict.revoke(token);
    expect(seen.length).toBe(before);
    return res;
  };

  it("refuses a plain-http upstream, and never reaches it", async () => {
    const res = await refusedFor(upstreamUrl);
    expect(res.status).toBe(502);
    expect(res.body).toContain("not allowed");
    expect(JSON.stringify(strictLog.entries)).toContain("model proxy refused an upstream");
  });

  it("refuses an upstream at a private, loopback or link-local address, by literal or by name", async () => {
    answers = {
      "internal.example": ["10.1.2.3"],
      "mixed.example": ["93.184.216.34", "192.168.1.1"],
      "mapped.example": ["::ffff:127.0.0.1"],
    };
    for (const base of [
      "https://127.0.0.1",
      "https://169.254.169.254",
      "https://[::1]",
      "https://internal.example",
      "https://mixed.example",
      "https://mapped.example",
    ])
    {
      const res = await refusedFor(base);
      expect(res.status, base).toBe(502);
      expect(res.body, base).toContain("not allowed");
    }
  });

  it("a name that does not resolve is refused", async () => {
    answers = {};
    const res = await refusedFor("https://nowhere.example");
    expect(res.status).toBe(502);
    expect(res.body).toContain("could not be resolved");
  });

  it("a public upstream is resolved once and connected to by that address", async () => {
    // A TCP listener stands in for the provider: the TLS handshake fails (502), but the
    // connection shows where the proxy went. The address check is the only thing relaxed.
    let connections = 0;
    const tcp = createTcpServer((sock) => {
      connections++;
      sock.destroy();
    });
    await new Promise<void>((r) => tcp.listen(0, "127.0.0.1", () => r()));
    const port = (tcp.address() as AddressInfo).port;
    const pinned = createModelProxy({
      port: 0,
      log: createMemoryLogger(),
      resolve: (host) => {
        lookups.push(host);
        return Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
      },
      addressAllowed: (ip) => ip === "127.0.0.1",
    });
    await pinned.start();
    try {
      lookups.length = 0;
      const token = pinned.grant({ baseUrl: `https://api.provider.example:${port}`, headers: {}, routes: ROUTES }, "r-pin");
      const res = await call({ via: pinned, headers: { "x-api-key": token } });
      expect(res.status).toBe(502);
      expect(lookups).toEqual(["api.provider.example"]);
      expect(connections).toBe(1);
    } finally {
      await pinned.close();
      await new Promise<void>((r) => tcp.close(() => r()));
    }
  });

  it("several checked addresses: all of them are pinned, and the client falls back past one that refuses", async () => {
    // 127.0.0.2 has no listener (refused), 127.0.0.1 does: the client reaches the second, as it
    // would a provider's next A or AAAA record. Both were checked; nothing else is resolved.
    let connections = 0;
    const tcp = createTcpServer((sock) => {
      connections++;
      sock.destroy();
    });
    await new Promise<void>((r) => tcp.listen(0, "127.0.0.1", () => r()));
    const port = (tcp.address() as AddressInfo).port;
    const pinned = createModelProxy({
      port: 0,
      log: createMemoryLogger(),
      resolve: (host) => {
        lookups.push(host);
        return Promise.resolve([
          { address: "127.0.0.2", family: 4 },
          { address: "127.0.0.1", family: 4 },
        ]);
      },
      addressAllowed: (ip) => ip === "127.0.0.1" || ip === "127.0.0.2",
    });
    await pinned.start();
    try {
      lookups.length = 0;
      const token = pinned.grant({ baseUrl: `https://api.provider.example:${port}`, headers: {}, routes: ROUTES }, "r-pin-all");
      const res = await call({ via: pinned, headers: { "x-api-key": token } });
      expect(res.status).toBe(502);
      expect(lookups).toEqual(["api.provider.example"]);
      expect(connections).toBe(1);
    } finally {
      await pinned.close();
      await new Promise<void>((r) => tcp.close(() => r()));
    }
  });
});

describe("pinnedLookup", () => {
  const pinned = [
    { address: "2001:db8::1", family: 6 },
    { address: "93.184.216.34", family: 4 },
    { address: "93.184.216.35", family: 4 },
  ];
  const ask = (opts: LookupOptions) =>
    new Promise<{ address: string | LookupAddress[]; family?: number }>((done, fail) =>
      pinnedLookup(pinned)("api.provider.example", opts, (err, address, family) =>
        err ? fail(err) : done({ address, family }),
      ),
    );

  it("answers `all` with every checked address, in order", async () => {
    expect((await ask({ all: true })).address).toEqual(pinned);
  });

  it("answers a single address of the requested family, else the first", async () => {
    expect(await ask({})).toEqual({ address: "2001:db8::1", family: 6 });
    expect(await ask({ family: 4 })).toEqual({ address: "93.184.216.34", family: 4 });
    expect(await ask({ family: "IPv4" })).toEqual({ address: "93.184.216.34", family: 4 });
    expect(await ask({ family: 6 })).toEqual({ address: "2001:db8::1", family: 6 });
    const v4only = await new Promise<{ address: string | LookupAddress[]; family?: number }>((done) =>
      pinnedLookup([{ address: "93.184.216.34", family: 4 }])("h", { family: 6 }, (_e, address, family) =>
        done({ address, family }),
      ),
    );
    expect(v4only).toEqual({ address: "93.184.216.34", family: 4 });
  });
});

const real = process.env.POLVO_TEST_CLAUDE_TOKEN;
describe.skipIf(!real)("model proxy, real Anthropic API (POLVO_TEST_CLAUDE_TOKEN)", () => {
  it("a count_tokens call goes through with the stored credential", async () => {
    const value = real!;
    const headers: Record<string, string> = value.startsWith("sk-ant-api")
      ? { "x-api-key": value }
      : { authorization: `Bearer ${value}`, "anthropic-beta": "oauth-2025-04-20" };
    const token = proxy.grant({ baseUrl: "https://api.anthropic.com", headers, routes: ROUTES }, "real");
    const res = await call({
      path: "/v1/messages/count_tokens",
      headers: { authorization: `Bearer ${token}`, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(res.status).toBe(200);
    proxy.revoke(token);
  });
});
