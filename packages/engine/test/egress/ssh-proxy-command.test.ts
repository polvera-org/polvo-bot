// The ssh ProxyCommand a run is told about (#761, runs/instructions.ts) against the real egress
// proxy. ssh runs a ProxyCommand as `$SHELL -c "exec <command>"` after putting the host and port
// in for %h and %p; this test does the same with /bin/sh, so it needs bash and base64, not ssh.
// `dial` sends the tunnel for the listed tailnet address to a loopback echo server.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { connect, createServer } from "node:net";
import type { AddressInfo, Server } from "node:net";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createEgressProxy, egressPolicy } from "../../src/index.js";
import type { EgressProxy } from "../../src/index.js";
import { SSH_PROXY_COMMAND } from "../../src/runs/instructions.js";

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

/** Runs the ProxyCommand for host:port as ssh would, writes `input`, and collects what comes back. */
function proxyCommand(
  proxyUrl: string,
  host: string,
  port: number,
  input: string,
): Promise<{ code: number | null; signal: NodeJS.Signals | null; out: string; err: string }> {
  const command = SSH_PROXY_COMMAND.replaceAll("%h", host).replaceAll("%p", String(port));
  return new Promise((resolve) => {
    const c = spawn("/bin/sh", ["-c", `exec ${command}`], {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HTTPS_PROXY: proxyUrl },
    });
    let out = "";
    let err = "";
    c.stdout.on("data", (d: Buffer) => {
      out += d.toString("utf8");
      // The echo answered everything: close stdin, as ssh does when its session ends.
      if (out.length >= input.length) c.stdin.end();
    });
    c.stderr.on("data", (d: Buffer) => (err += d.toString("utf8")));
    c.on("close", (code, signal) => resolve({ code, signal, out, err }));
    c.stdin.write(input);
  });
}

describe("the ssh ProxyCommand of a run's notes", () => {
  let proxy: EgressProxy;
  let dialled: string[];
  afterEach(async () => {
    await proxy?.close();
  });

  const start = async () => {
    dialled = [];
    proxy = createEgressProxy({
      resolve: () => Promise.resolve([]),
      dial: (address, port) => {
        dialled.push(`${address}:${port}`);
        return connect(echoPort, "127.0.0.1");
      },
    });
    await proxy.listen();
    const token = randomBytes(32).toString("hex");
    proxy.grant(
      token,
      egressPolicy({
        runId: "r",
        network: "off",
        modelHosts: [],
        trusted: [
          { host: "100.101.102.103", port: 22 },
          { host: "fd7a:115c:a1e0::1", port: 2222 },
        ],
      }),
    );
    return proxy.proxyUrl(token);
  };

  it("tunnels to a listed tailnet address, both ways, and ends when stdin closes", async () => {
    const url = await start();
    const banner = "SSH-2.0-OpenSSH_9.2\r\n" + "x".repeat(4096);
    const got = await proxyCommand(url, "100.101.102.103", 22, banner);
    expect(got.err).toBe("");
    expect(got.out).toBe(banner);
    // stdin closed: the writer half stops the reader, so the tunnel ends with the session.
    expect(got.signal).toBe("SIGTERM");
    expect(dialled).toEqual(["100.101.102.103:22"]);
  });

  it("brackets an IPv6 host for the CONNECT line", async () => {
    const url = await start();
    const got = await proxyCommand(url, "fd7a:115c:a1e0::1", 2222, "ping");
    expect(got.out).toBe("ping");
    expect(dialled).toEqual(["fd7a:115c:a1e0::1:2222"]);
  });

  it("fails with the proxy's answer on stderr when the target is not listed", async () => {
    const url = await start();
    const got = await proxyCommand(url, "100.101.102.104", 22, "ping");
    expect(got.code).toBe(1);
    expect(got.out).toBe("");
    expect(got.err).toMatch(/^egress proxy: HTTP\/1\.1 403 Forbidden/);
    expect(dialled).toEqual([]);
  });
});
