// S-01 (design §6.3): the model proxy, against a fake upstream. Fake credentials only: an OAuth
// token shaped like `claude setup-token`'s and an API key shaped like Anthropic's. With
// POLVO_TEST_CLAUDE_TOKEN set, one real call checks the OAuth path end to end.
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMemoryLogger } from "@polvo/kernel/testing";

import { createModelProxy, type ModelProxy } from "../../src/egress/model-proxy.js";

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
  proxy = createModelProxy({ port: 0, log, maxBodyBytes: 1024 });
  await proxy.start();
});
afterAll(async () => {
  await proxy.close();
  await new Promise<void>((r) => upstream.close(() => r()));
});

function call(o: {
  path?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      `${proxy.url()}${o.path ?? "/v1/messages?beta=true"}`,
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
