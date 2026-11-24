// The egress proxy against a local TCP echo server. Everything binds port 0 on loopback. Because
// the fixture is on loopback, tests that must reach it swap `addressAllowed`; every refusal test
// runs with the real public-only check.
import { randomBytes } from "node:crypto";
import { lstatSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { connect, createServer } from "node:net";
import type { AddressInfo, Server, Socket } from "node:net";

import { afterEach, beforeAll, afterAll, describe, expect, it } from "vitest";

import { createEgressProxy, egressPolicy } from "../../src/index.js";
import type { EgressDecision, EgressProxy, Resolver } from "../../src/index.js";

let echo: Server;
let echoPort: number;

beforeAll(async () => {
  echo = createServer((s) => s.pipe(s));
  await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
  echoPort = (echo.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => echo.close(() => r()));
});

const token = () => randomBytes(32).toString("hex");
const basic = (t: string) => `Basic ${Buffer.from(`polvo:${t}`).toString("base64")}`;

/** Sends one CONNECT and resolves with the status line and the open socket. */
async function connectThrough(
  proxy: { port: number } | { path: string },
  target: string,
  auth?: string,
): Promise<{ status: number; head: string; socket: Socket }> {
  const socket = "path" in proxy ? connect(proxy.path) : connect(proxy.port, "127.0.0.1");
  await new Promise<void>((r, j) => {
    socket.once("connect", r);
    socket.once("error", j);
  });
  socket.write(
    `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ""}\r\n`,
  );
  const head = await new Promise<string>((resolve) => {
    let buf = "";
    const onData = (d: Buffer) => {
      buf += d.toString("utf8");
      const end = buf.indexOf("\r\n\r\n");
      if (end !== -1) {
        socket.off("data", onData);
        resolve(buf);
      }
    };
    socket.on("data", onData);
    socket.once("close", () => resolve(buf));
  });
  const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(head)?.[1] ?? 0);
  return { status, head, socket };
}

async function roundTrip(socket: Socket, text: string): Promise<string> {
  socket.write(text);
  return new Promise((resolve) => {
    let got = "";
    const onData = (d: Buffer) => {
      got += d.toString("utf8");
      if (got.length >= text.length) {
        socket.off("data", onData);
        resolve(got);
      }
    };
    socket.on("data", onData);
  });
}

const closed = (s: Socket) =>
  new Promise<void>((r) => (s.destroyed ? r() : s.once("close", () => r())));

describe("egress proxy", () => {
  let proxy: EgressProxy;
  let decisions: EgressDecision[];
  let lookups: string[];

  const start = async (
    o: { resolve?: Resolver; loopbackFixture?: boolean; maxTunnelsPerRun?: number } = {},
  ) => {
    decisions = [];
    lookups = [];
    proxy = createEgressProxy({
      ports: [echoPort, 443],
      resolve: async (host) => {
        lookups.push(host);
        return (o.resolve ?? (() => Promise.resolve([{ address: "127.0.0.1", family: 4 }])))(host);
      },
      ...(o.loopbackFixture ? { addressAllowed: (ip: string) => ip === "127.0.0.1" } : {}),
      ...(o.maxTunnelsPerRun ? { maxTunnelsPerRun: o.maxTunnelsPerRun } : {}),
      onDecision: (d) => decisions.push(d),
    });
    return proxy.listen();
  };

  afterEach(async () => {
    await proxy?.close();
  });

  it("refuses without a token, with an unknown token, and after revoke (407)", async () => {
    const addr = await start({ loopbackFixture: true });
    const t = token();
    proxy.grant(t, egressPolicy({ runId: "run-1", network: "off", modelHosts: ["model.test"] }));
    expect((await connectThrough(addr, `model.test:${echoPort}`)).status).toBe(407);
    expect((await connectThrough(addr, `model.test:${echoPort}`, basic(token()))).status).toBe(407);
    const ok = await connectThrough(addr, `model.test:${echoPort}`, basic(t));
    expect(ok.status).toBe(200);
    ok.socket.destroy();
    proxy.revoke(t);
    const after = await connectThrough(addr, `model.test:${echoPort}`, basic(t));
    expect(after.status).toBe(407);
    expect(after.head).toContain("Proxy-Authenticate");
    expect(JSON.stringify(decisions)).not.toContain(t);
  });

  it("tunnels to the allowlisted host and resolves it exactly once", async () => {
    let calls = 0;
    // A rebinding resolver: the first answer is the fixture, any later one would be elsewhere.
    const addr = await start({
      loopbackFixture: true,
      resolve: () =>
        Promise.resolve(
          calls++ === 0
            ? [{ address: "127.0.0.1", family: 4 }]
            : [{ address: "10.0.0.9", family: 4 }],
        ),
    });
    const t = token();
    proxy.grant(t, egressPolicy({ runId: "run-2", network: "off", modelHosts: ["model.test"] }));
    const { status, socket } = await connectThrough(addr, `model.test:${echoPort}`, basic(t));
    expect(status).toBe(200);
    expect(await roundTrip(socket, "hello through the tunnel")).toBe("hello through the tunnel");
    expect(lookups).toEqual(["model.test"]);
    expect(decisions.at(-1)).toMatchObject({
      runId: "run-2",
      host: "model.test",
      allowed: true,
      address: "127.0.0.1",
    });
    expect(proxy.tunnels()).toBe(1);
    socket.destroy();
  });

  it("serves the same rules on its unix socket, for sandbox steps (netns.ts)", async () => {
    await start({ loopbackFixture: true });
    const dir = mkdtempSync(path.join(tmpdir(), "polvo-egress-"));
    try {
      const file = path.join(dir, "egress.sock");
      // A stale socket from a previous start is replaced; a file that is not a socket is refused.
      writeFileSync(path.join(dir, "plain"), "x");
      await expect(proxy.listenUnix(path.join(dir, "plain"))).rejects.toThrow(/not a socket/);
      expect(proxy.socketPath()).toBeNull();
      await proxy.listenUnix(file);
      expect(proxy.socketPath()).toBe(file);
      expect(lstatSync(file).mode & 0o777).toBe(0o666);
      const t = token();
      proxy.grant(t, egressPolicy({ runId: "run-u", network: "off", modelHosts: ["model.test"] }));
      expect((await connectThrough({ path: file }, `model.test:${echoPort}`)).status).toBe(407);
      expect((await connectThrough({ path: file }, "model.test:22", basic(t))).status).toBe(403);
      const { status, socket } = await connectThrough({ path: file }, `model.test:${echoPort}`, basic(t));
      expect(status).toBe(200);
      expect(await roundTrip(socket, "over the socket")).toBe("over the socket");
      socket.destroy();
      await proxy.close();
      expect(proxy.socketPath()).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts a Bearer token too, and the proxy URL carries the token for HTTPS_PROXY", async () => {
    const addr = await start({ loopbackFixture: true });
    const t = token();
    proxy.grant(t, egressPolicy({ runId: "r", network: "off", modelHosts: ["model.test"] }));
    const { status, socket } = await connectThrough(addr, `model.test:${echoPort}`, `Bearer ${t}`);
    expect(status).toBe(200);
    socket.destroy();
    expect(proxy.proxyUrl(t)).toBe(`http://polvo:${t}@127.0.0.1:${addr.port}`);
  });

  it("network off refuses hosts outside the allowlist before any DNS", async () => {
    const addr = await start({ loopbackFixture: true });
    const t = token();
    proxy.grant(t, egressPolicy({ runId: "r", network: "off", modelHosts: ["model.test"] }));
    const res = await connectThrough(addr, `elsewhere.test:${echoPort}`, basic(t));
    expect(res.status).toBe(403);
    expect(res.head).toContain("X-Polvo-Egress: not_allowlisted");
    expect(lookups).toEqual([]);
  });

  it("refuses private, loopback, link-local and tailnet answers, even with network on", async () => {
    const answers: Record<string, string[]> = {
      "lan.test": ["192.168.1.20"],
      "tailnet.test": ["100.101.102.103"],
      "loop.test": ["127.0.0.1"],
      "meta.test": ["169.254.169.254"],
      "v6.test": ["::1"],
      "mapped.test": ["::ffff:10.0.0.1"],
      // A mixed answer is refused as a whole: the proxy will not pick the public one.
      "mixed.test": ["93.184.216.34", "10.0.0.1"],
    };
    const addr = await start({
      resolve: (h) =>
        Promise.resolve(
          (answers[h] ?? []).map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
        ),
    });
    const t = token();
    proxy.grant(t, egressPolicy({ runId: "r", network: "on", modelHosts: [] }));
    for (const host of Object.keys(answers)) {
      const res = await connectThrough(addr, `${host}:443`, basic(t));
      expect(res.status, host).toBe(403);
      expect(res.head, host).toContain("X-Polvo-Egress: private_address");
    }
    for (const literal of ["127.0.0.1:443", "[::1]:443", "10.0.0.1:443", "100.100.100.100:443"]) {
      const res = await connectThrough(addr, literal, basic(t));
      expect(res.status, literal).toBe(403);
    }
    const local = await connectThrough(addr, "localhost:443", basic(t));
    expect(local.head).toContain("X-Polvo-Egress: local_name");
  });

  it("refuses other ports, malformed targets and DNS failures", async () => {
    const addr = await start({ resolve: () => Promise.reject(new Error("ENOTFOUND")) });
    const t = token();
    proxy.grant(t, egressPolicy({ runId: "r", network: "on", modelHosts: [] }));
    expect((await connectThrough(addr, "example.test:22", basic(t))).head).toContain(
      "X-Polvo-Egress: port",
    );
    expect((await connectThrough(addr, "no-port", basic(t))).status).toBe(400);
    expect((await connectThrough(addr, "missing.test:443", basic(t))).head).toContain(
      "X-Polvo-Egress: dns",
    );
  });

  it("refuses plain HTTP requests (405)", async () => {
    const addr = await start();
    const socket = connect(addr.port, "127.0.0.1");
    socket.write("GET http://example.test/ HTTP/1.1\r\nHost: example.test\r\n\r\n");
    const head = await new Promise<string>((r) =>
      socket.once("data", (d) => r(d.toString("utf8"))),
    );
    expect(head).toMatch(/^HTTP\/1\.1 405/);
    expect(head).toContain("Allow: CONNECT");
    socket.destroy();
  });

  it("revoking a token closes the run's open tunnels", async () => {
    const addr = await start({ loopbackFixture: true });
    const t = token();
    const grant = proxy.grant(
      t,
      egressPolicy({ runId: "r", network: "off", modelHosts: ["model.test"] }),
    );
    const { socket } = await connectThrough(addr, `model.test:${echoPort}`, basic(t));
    expect(await roundTrip(socket, "ping")).toBe("ping");
    void grant.dispose();
    await closed(socket);
    expect(proxy.tunnels()).toBe(0);
  });

  it("limits open tunnels per run", async () => {
    const addr = await start({ loopbackFixture: true, maxTunnelsPerRun: 1 });
    const t = token();
    proxy.grant(t, egressPolicy({ runId: "r", network: "off", modelHosts: ["model.test"] }));
    const first = await connectThrough(addr, `model.test:${echoPort}`, basic(t));
    expect(first.status).toBe(200);
    const second = await connectThrough(addr, `model.test:${echoPort}`, basic(t));
    expect(second.status).toBe(429);
    first.socket.destroy();
  });

  it("refuses a short token at grant time", async () => {
    await start();
    expect(() =>
      proxy.grant("short", egressPolicy({ runId: "r", network: "on", modelHosts: [] })),
    ).toThrow();
  });
});
