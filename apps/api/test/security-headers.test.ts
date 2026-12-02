// The app's security headers: no framing (clickjacking), nosniff, a same-origin referrer, and HSTS
// only for the host of an https public URL. Set by the app, so any proxy in front is covered.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import Fastify, { type FastifyInstance } from "fastify";
import type { LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { APP_SECURITY_HEADERS, HSTS_VALUE, hstsHostOf, securityHeaders } from "../src/http/security-headers.js";
import { registerStatic } from "../src/static.js";
import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const EXPECTED = {
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
};

const expectHeaders = (res: LightMyRequestResponse, what: string) => {
  for (const [name, value] of Object.entries(EXPECTED)) expect(res.headers[name], `${what}: ${name}`).toBe(value);
};

describe("the header values", () => {
  it("are the four the app promises", () => {
    expect(APP_SECURITY_HEADERS).toEqual(EXPECTED);
    expect(HSTS_VALUE).toBe("max-age=31536000");
  });
});

describe("hstsHostOf", () => {
  it("is the public host of an https public URL", () => {
    expect(hstsHostOf("https://Polvo.Example.com", null)).toBe("polvo.example.com");
    expect(hstsHostOf("https://box.tail1234.ts.net", "https://box.tail1234.ts.net:8443")).toBe("box.tail1234.ts.net");
    expect(hstsHostOf("https://polvo.example.com", "http://pages.example.org")).toBe("polvo.example.com");
  });

  it("is none for plain http, loopback names and an unparsable URL", () => {
    expect(hstsHostOf("http://127.0.0.1:4420", null)).toBeNull();
    expect(hstsHostOf("http://polvo.example.com", null)).toBeNull();
    expect(hstsHostOf("https://localhost:4420", null)).toBeNull();
    expect(hstsHostOf("https://127.0.0.1", null)).toBeNull();
    expect(hstsHostOf("https://[::1]:4420", null)).toBeNull();
    expect(hstsHostOf("not a url", null)).toBeNull();
  });

  it("is none when the pages listener is plain http on the same name (HSTS covers every port)", () => {
    expect(hstsHostOf("https://box.lan", "http://box.lan:4430")).toBeNull();
  });
});

describe("on every kind of response", () => {
  let dir: string;
  let app: FastifyInstance;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "polvo-sechdr-"));
    writeFileSync(path.join(dir, "index.html"), "<!doctype html>");
    writeFileSync(path.join(dir, "sw.js"), "// worker");
    mkdirSync(path.join(dir, "assets"));
    writeFileSync(path.join(dir, "assets", "index-abc.js"), "// bundle");
    app = Fastify();
    app.addHook("onRequest", securityHeaders({ publicUrl: "https://polvo.example.com", pagesUrl: null }));
    // An event stream writes its own head on the raw response, as `streamRun` does.
    app.get("/api/stream", (_req, reply) => {
      reply.hijack();
      reply.raw.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      reply.raw.end(": stream open\n\n");
    });
    await registerStatic(app, dir);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("covers the web app's page, its history fallback, assets, the worker and a JSON 404", async () => {
    for (const url of ["/index.html", "/chat/abc", "/assets/index-abc.js", "/sw.js", "/api/nope"]) {
      const res = await app.inject({ method: "GET", url, headers: { host: "polvo.example.com" } });
      expectHeaders(res, url);
      expect(res.headers["strict-transport-security"], url).toBe(HSTS_VALUE);
    }
    expect((await app.inject({ method: "GET", url: "/chat/abc" })).headers["cache-control"]).toBe("no-cache");
  });

  it("covers a stream that writes its own head", async () => {
    const res = await app.inject({ method: "GET", url: "/api/stream", headers: { host: "polvo.example.com" } });
    expect(res.headers["content-type"]).toBe("text/event-stream; charset=utf-8");
    expectHeaders(res, "stream");
    expect(res.headers["strict-transport-security"]).toBe(HSTS_VALUE);
  });

  it("sends HSTS only on the public host", async () => {
    for (const host of ["127.0.0.1:4420", "localhost:4410", "homelab.lan", "polvo.example.com.evil"]) {
      const res = await app.inject({ method: "GET", url: "/chat/abc", headers: { host } });
      expectHeaders(res, host);
      expect(res.headers["strict-transport-security"], host).toBeUndefined();
    }
    const port = await app.inject({ method: "GET", url: "/chat/abc", headers: { host: "polvo.example.com:443" } });
    expect(port.headers["strict-transport-security"]).toBe(HSTS_VALUE);
  });
});

describe.skipIf(!reachable)("through the app", () => {
  let w: World;
  beforeAll(async () => {
    w = await startWorld({
      env: { POLVO_PUBLIC_URL: "https://polvo.example.com", POLVO_PAGES_URL: "https://pages.polvo.example.com" },
    });
  });
  afterAll(async () => {
    await w?.close();
  });

  it("sets them on answers, refusals and 404s, before the guard", async () => {
    const cases: [string, string, number][] = [
      ["/health", "polvo.example.com", 200],
      ["/api/me", "polvo.example.com", 401],
      ["/api/no-such-route", "polvo.example.com", 401],
      ["/health", "rebind.attacker.example", 403],
      ["/no-such-file.js", "polvo.example.com", 404],
    ];
    for (const [url, host, status] of cases) {
      const res = await w.call("GET", url, { headers: { host } });
      expect(res.statusCode, `${host}${url}`).toBe(status);
      expectHeaders(res, `${host}${url}`);
      expect(res.headers["strict-transport-security"], `${host}${url}`).toBe(
        host === "polvo.example.com" ? HSTS_VALUE : undefined,
      );
    }
  });

  it("sends no HSTS to a loopback name, which may be plain http", async () => {
    const res = await w.call("GET", "/health", { headers: { host: "127.0.0.1:4420" } });
    expect(res.statusCode).toBe(200);
    expectHeaders(res, "loopback");
    expect(res.headers["strict-transport-security"]).toBeUndefined();
  });
});
