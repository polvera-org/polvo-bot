// The boot self-test's logic with injected probes, and its real probes through a stub setpriv
// (this machine has neither setpriv nor nftables). The real walls are tested in the container by
// the isolation suite (design 7.4).
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { createLocalLauncher } from "@polvo/kernel/harness";
import { dropPrivileges, probeChildCaps } from "@polvo/kernel/testing";
import { afterAll, describe, expect, it, vi } from "vitest";

import {
  COMPUTER_CHECK_IDS,
  ISOLATION_CHECK_IDS,
  REFUSED_PORT_CANDIDATES,
  allowedBy,
  allowedPorts,
  ISOLATION_NONE_REASON,
  NOT_IN_CONTAINER_REASON,
  SELF_TEST_NOT_PASSED_REASON,
  canonicalAddress,
  createIsolationSelfTest,
  databaseEndpoint,
  defaultIsolationProbes,
  isolationProof,
  parseConnectLine,
  parseReadLine,
  parseReadableFiles,
  publicReadable,
  parseDefaultGateway,
  parseProcNetListeners,
  parseResolvConf,
  parseSandboxNetwork,
  procNetAddress,
  sandboxNetworkBudgetMs,
} from "../../src/isolation/index.js";
// The two halves of `isolationProof`, private to the folder and its tests.
import { computerSelfTestPassed, isolationProven } from "../../src/isolation/self-test.js";
import { hostAutonomy } from "../../src/runs/autonomy.js";
import type {
  ConnectOutcome,
  IsolationProbes,
  IsolationReport,
  IsolationSelfTest,
  ProbeListener,
} from "../../src/isolation/index.js";

const RUN_AS = { uid: 61001, gid: 61001 };
const LAST = { uid: 61008, gid: 61008 };
const SANDBOX = { uid: 62001, gid: 62001 };
const LOGIN = { uid: 60997, gid: 60997 };
const ZERO = "0000000000000000";
const CLEAN = { CapInh: ZERO, CapPrm: ZERO, CapEff: ZERO, CapBnd: ZERO, CapAmb: ZERO };
const CONTAINER = {
  isolation: "users" as const,
  workspaceContainer: true,
  maxRuns: 4,
  testPgUrl: null,
};

function fakeListener(port: number): ProbeListener & { hit(): void } {
  let n = 0;
  return { port, accepted: () => n, hit: () => void n++, close: () => Promise.resolve() };
}

/** Docker's resolver in the container: TCP and UDP each on a random port of the ephemeral range. */
const RESOLVER_TCP = 41665;
const RESOLVER_UDP = 45133;
/** The port the fake kernel picks for a listener on port 0. */
const PICKED = 40001;
const DENIED = "unshare: unshare failed: Operation not permitted";
/** A step's own loopback as `ip -j address show` reports it once the launcher brought it up. */
const LO = {
  name: "lo",
  flags: ["LOOPBACK", "UP", "LOWER_UP"],
  state: "UNKNOWN",
  addresses: ["127.0.0.1/8", "::1/128"],
};
/** A kernel fallback tunnel device (ipip, ip_gre... loaded): down, no address. */
const FALLBACK = (name: string) => ({ name, flags: ["NOARP"], state: "DOWN", addresses: [] as string[] });
/** A sandbox step's network when it holds: lo only, itself, nothing else, the proxy via the relay. */
const STEP_NETWORK = (targets: [string, number][]) => ({
  kind: "ran" as const,
  interfaces: [LO],
  self: "connected",
  targets: targets.map(([h, p]) => ({ target: `${h}:${p}`, outcome: "error ENETUNREACH" })),
  relay: "HTTP/1.1 407 Proxy Authentication Required",
  userns: `refused ${DENIED}`,
});

/** Probes for a host whose walls hold. Each test breaks one. */
function holding(over: Partial<IsolationProbes> = {}): IsolationProbes {
  return {
    childCaps: () => Promise.resolve({ ...CLEAN }),
    connectAs: (_as, _h, port) =>
      Promise.resolve(
        port === 4422 ? { kind: "connected" } : { kind: "error", code: "EHOSTUNREACH" },
      ),
    datagramAs: () => Promise.resolve({ kind: "error", code: "EPERM" }),
    connectSelf: () => Promise.resolve({ kind: "connected" }),
    listen: (port) => Promise.resolve(fakeListener(port || PICKED)),
    ephemeralRange: () => Promise.resolve([32768, 60999]),
    nameservers: () => Promise.resolve(["127.0.0.11"]),
    listenersOn: () => Promise.resolve({ tcp: [RESOLVER_TCP], udp: [RESOLVER_UDP] }),
    defaultGateway: () => Promise.resolve("172.30.44.1"),
    ownStatus: () => Promise.resolve({ CapBnd: "00000000000001e1", NoNewPrivs: "1" }),
    userNamespaceAs: () => Promise.resolve({ kind: "refused", detail: DENIED }),
    sandboxNetworkAs: (_as, q) => Promise.resolve(STEP_NETWORK(q.targets)),
    readAs: () => Promise.resolve({ kind: "error", code: "EACCES" }),
    readableFilesAs: () => Promise.resolve({ found: [], truncated: false }),
    localAddresses: () => Promise.resolve(["127.0.0.1", "172.30.44.5"]),
    resolveHost: () => Promise.resolve(["172.30.44.3"]),
    ...over,
  };
}

const selfTest = (
  probes: IsolationProbes,
  o: Partial<Parameters<typeof createIsolationSelfTest>[0]> = {},
) =>
  createIsolationSelfTest({
    config: CONTAINER,
    probeAs: RUN_AS,
    sandboxAs: SANDBOX,
    egressPort: 4422,
    probes,
    connectTimeoutMs: 100,
    ...o,
  });

const lineOf = (r: IsolationReport, id: string) => r.lines.find((l) => l.id === id)!;

describe("boot self-test", () => {
  it("starts as not run, and passes every line when the walls hold", async () => {
    const t = selfTest(holding(), { now: () => new Date("2026-11-18T10:00:00Z") });
    expect(t.report()).toMatchObject({ status: "not_run", ran: false, passed: false, lines: [] });
    const r = await t.run();
    expect(r).toMatchObject({
      status: "passed",
      ran: true,
      passed: true,
      probeUid: 61001,
      ranAt: "2026-11-18T10:00:00.000Z",
    });
    expect(r.lines.map((l) => [l.id, l.ok])).toEqual(ISOLATION_CHECK_IDS.map((id) => [id, true]));
    expect(lineOf(r, "loopback-refused").reason).toMatch(
      /Refused on 127\.0\.0\.1:4429: uid 61001 \(EHOSTUNREACH\)/,
    );
    expect(lineOf(r, "dns-refused").reason).toMatch(
      /TCP 127\.0\.0\.11:53 \(EHOSTUNREACH\), TCP 127\.0\.0\.11:41665 \(EHOSTUNREACH\), UDP 127\.0\.0\.11:53 \(EPERM\), UDP 127\.0\.0\.11:45133 \(EPERM\)/,
    );
    // Held in memory: the report is a copy, and a later run replaces it.
    t.report().lines.length = 0;
    expect(t.report().lines).toHaveLength(ISOLATION_CHECK_IDS.length);
  });

  it("is not applicable with isolation none or outside the container, and runs nothing", async () => {
    const touched = vi.fn(() => Promise.reject(new Error("must not run")));
    const probes = {
      childCaps: touched,
      connectAs: touched,
      datagramAs: touched,
      connectSelf: touched,
      listen: touched,
      ephemeralRange: touched,
      nameservers: touched,
      listenersOn: touched,
      defaultGateway: touched,
      ownStatus: touched,
      userNamespaceAs: touched,
      sandboxNetworkAs: touched,
      readAs: touched,
      readableFilesAs: touched,
      localAddresses: touched,
      resolveHost: touched,
    };
    for (const config of [
      { ...CONTAINER, isolation: "none" as const },
      { ...CONTAINER, workspaceContainer: false },
      { ...CONTAINER, workspaceContainer: undefined },
    ]) {
      const r = await selfTest(probes, { config }).run();
      expect(r).toMatchObject({ status: "not_applicable", ran: false, passed: false, lines: [] });
      expect(r.reason).toMatch(
        config.isolation === "none"
          ? /POLVO_ISOLATION is none/
          : /POLVO_WORKSPACE is not container/,
      );
    }
    expect(touched).not.toHaveBeenCalled();
  });

  it("fails without a pool uid to test as", async () => {
    const r = await selfTest(holding(), { probeAs: null }).run();
    expect(r).toMatchObject({ status: "failed", ran: true, passed: false });
    expect(r.reason).toMatch(/POLVO_AGENT_POOL/);
  });

  describe("child-caps", () => {
    it("fails when the child keeps a capability, hides a set, cannot start or does not answer", async () => {
      const cases: [IsolationProbes["childCaps"], RegExp][] = [
        [
          () =>
            Promise.resolve({ ...CLEAN, CapEff: "00000000000001e1", CapAmb: "00000000000001e1" }),
          /still holds capabilities: CapEff=0+1e1, CapAmb=0+1e1/,
        ],
        [
          () => Promise.resolve({ CapInh: ZERO, CapEff: ZERO }),
          /did not show CapPrm, CapBnd, CapAmb/,
        ],
        [
          () => Promise.reject(new Error("cap probe could not start: ENOENT")),
          /failed: cap probe could not start: ENOENT/,
        ],
        [() => new Promise(() => {}), /no answer within 50 ms/],
      ];
      for (const [childCaps, reason] of cases) {
        const r = await selfTest(holding({ childCaps }), { capsTimeoutMs: 50 }).run();
        expect(r.status).toBe("failed");
        expect(lineOf(r, "child-caps")).toMatchObject({ ok: false });
        expect(lineOf(r, "child-caps").reason).toMatch(reason);
        // The other lines still ran and say their own result.
        expect(lineOf(r, "egress-reachable").ok).toBe(true);
      }
    });
  });

  describe("loopback-refused", () => {
    it("fails when the run user connects, even if the child claims an error", async () => {
      let r = await selfTest(
        holding({ connectAs: () => Promise.resolve({ kind: "connected" }) }),
      ).run();
      expect(lineOf(r, "loopback-refused")).toMatchObject({ ok: false });
      expect(lineOf(r, "loopback-refused").reason).toMatch(/firewall is not filtering/);

      const l = fakeListener(4429);
      r = await selfTest(
        holding({
          listen: () => Promise.resolve(l),
          connectAs: (_as, _h, port) => {
            if (port === 4429) l.hit();
            return Promise.resolve({ kind: "error", code: "EHOSTUNREACH" });
          },
        }),
      ).run();
      expect(lineOf(r, "loopback-refused")).toMatchObject({ ok: false });
    });

    it("counts a timeout as a failure to prove, not a pass", async () => {
      const r = await selfTest(
        holding({
          connectAs: (_a, _h, port) =>
            Promise.resolve(port === 4422 ? { kind: "connected" } : { kind: "timeout", ms: 100 }),
        }),
      ).run();
      expect(r.status).toBe("failed");
      expect(lineOf(r, "loopback-refused").reason).toMatch(
        /no answer .* within 100 ms: a refusal could not be proven/,
      );
    });

    it("checks both ends of the pool, and fails when the last uid gets through", async () => {
      const asked: number[] = [];
      let r = await selfTest(
        holding({
          connectAs: (as, _h, port) => {
            if (port === 4429) asked.push(as.uid);
            return Promise.resolve(
              port === 4422 ? { kind: "connected" } : { kind: "error", code: "EHOSTUNREACH" },
            );
          },
        }),
        { lastPoolAs: LAST },
      ).run();
      expect(asked).toEqual([61001, 61008]);
      expect(lineOf(r, "loopback-refused").reason).toMatch(/uid 61001 .*uid 61008/);

      r = await selfTest(
        holding({
          connectAs: (as, _h, port) =>
            Promise.resolve(
              port === 4422 || (port === 4429 && as.uid === 61008)
                ? { kind: "connected" }
                : { kind: "error", code: "EHOSTUNREACH" },
            ),
        }),
        { lastPoolAs: LAST },
      ).run();
      expect(lineOf(r, "loopback-refused")).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/Uid 61008 connected/),
      });
    });

    it("fails when the probe itself did not run, or the error is not a firewall refusal", async () => {
      for (const outcome of [
        { kind: "failed" as const, reason: "ENOENT" },
        { kind: "error" as const, code: "ECONNRESET" },
        // Nothing listening answers ECONNREFUSED: the packet got through, so it proves nothing.
        { kind: "error" as const, code: "ECONNREFUSED" },
      ]) {
        const r = await selfTest(
          holding({
            connectAs: (_a, _h, port) =>
              Promise.resolve(port === 4422 ? { kind: "connected" } : outcome),
          }),
        ).run();
        expect(lineOf(r, "loopback-refused").ok).toBe(false);
      }
    });

    it("fails when the engine itself cannot reach its probe port (a refusal would prove nothing)", async () => {
      const r = await selfTest(
        holding({ connectSelf: () => Promise.resolve({ kind: "error", code: "ECONNREFUSED" }) }),
      ).run();
      expect(lineOf(r, "loopback-refused").reason).toMatch(/did not answer the engine itself/);
    });

    it("tries the next candidate when a port is taken, and never one an allowed range covers", async () => {
      const tried: number[] = [];
      const listen = (port: number) => {
        // Port 0 is the other-addresses line's listener; this test is about the candidates.
        if (port) tried.push(port);
        return port === 4429
          ? Promise.reject(new Error("EADDRINUSE"))
          : Promise.resolve(fakeListener(port));
      };
      let r = await selfTest(holding({ listen })).run();
      expect(tried).toEqual([4429, 4428]);
      expect(lineOf(r, "loopback-refused").reason).toMatch(/127\.0\.0\.1:4428/);

      tried.length = 0;
      r = await selfTest(
        holding({ listen, ephemeralRange: () => Promise.resolve([4000, 4500]) }),
      ).run();
      expect(tried).toEqual([]);
      expect(lineOf(r, "loopback-refused")).toMatchObject({ ok: false });
      expect(lineOf(r, "loopback-refused").reason).toMatch(
        /every candidate is in an allowed range/,
      );
    });
  });

  describe("dns-refused", () => {
    /** connectAs and datagramAs answering `dns` on the resolver's ports, holding for the rest. */
    const onResolver = (
      dns: Awaited<ReturnType<IsolationProbes["connectAs"]>>,
      which: { ports?: number[]; proto?: "TCP" | "UDP" } = {},
    ) => {
      const hit = (host: string, port: number) =>
        host === "127.0.0.11" && (which.ports ?? [53, RESOLVER_TCP, RESOLVER_UDP]).includes(port);
      return holding({
        connectAs: (_a, host, port) =>
          Promise.resolve(
            hit(host, port) && which.proto !== "UDP"
              ? dns
              : port === 4422
                ? { kind: "connected" }
                : { kind: "error", code: "EHOSTUNREACH" },
          ),
        datagramAs: (_a, host, port) =>
          Promise.resolve(
            hit(host, port) && which.proto !== "TCP" ? dns : { kind: "error", code: "EPERM" },
          ),
      });
    };

    it("asks every resolver on 53 and on every port /proc/net shows it listening on, TCP and UDP", async () => {
      const asked: string[] = [];
      const other = new Set(["127.0.0.1", "127.0.0.2", "172.30.44.1"]);
      const r = await selfTest(
        holding({
          nameservers: () => Promise.resolve(["127.0.0.11", "10.0.0.2"]),
          connectAs: (as, host, port) => {
            if (!other.has(host) && port !== PICKED) asked.push(`${as.uid} tcp ${host}:${port}`);
            return Promise.resolve(
              port === 4422 ? { kind: "connected" } : { kind: "error", code: "EHOSTUNREACH" },
            );
          },
          datagramAs: (as, host, port) => {
            if (!other.has(host)) asked.push(`${as.uid} udp ${host}:${port}`);
            return Promise.resolve({ kind: "error", code: "EPERM" });
          },
        }),
      ).run();
      expect(asked).toEqual([
        "61001 tcp 127.0.0.11:53",
        "61001 tcp 127.0.0.11:41665",
        "61001 udp 127.0.0.11:53",
        "61001 udp 127.0.0.11:45133",
        // Not a loopback resolver: its listeners are not in this machine's tables, so 53 only.
        "61001 tcp 10.0.0.2:53",
        "61001 udp 10.0.0.2:53",
      ]);
      expect(lineOf(r, "dns-refused").ok).toBe(true);
    });

    it("fails when the run user reaches a resolver on 53 (the W6 hole)", async () => {
      const r = await selfTest(
        onResolver({ kind: "connected" }, { ports: [53], proto: "TCP" }),
      ).run();
      expect(r.status).toBe("failed");
      expect(lineOf(r, "dns-refused")).toMatchObject({
        ok: false,
        reason: expect.stringMatching(
          /connected to the resolver 127\.0\.0\.11:53 over TCP.*resolve names/,
        ),
      });
    });

    it("fails when the run user reaches the resolver's real TCP port directly while :53 is refused (B1)", async () => {
      const r = await selfTest(
        onResolver({ kind: "connected" }, { ports: [RESOLVER_TCP], proto: "TCP" }),
      ).run();
      expect(r.status).toBe("failed");
      expect(lineOf(r, "dns-refused")).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/connected to the resolver 127\.0\.0\.11:41665 over TCP/),
      });
    });

    it("fails when a UDP query gets an answer", async () => {
      const r = await selfTest(
        onResolver({ kind: "connected" }, { ports: [RESOLVER_UDP], proto: "UDP" }),
      ).run();
      expect(lineOf(r, "dns-refused")).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/answer from the resolver 127\.0\.0\.11:45133 over UDP/),
      });
    });

    it("fails closed: no firewall refusal, a timeout, a probe that did not run, no resolv.conf", async () => {
      for (const outcome of [
        { kind: "error" as const, code: "ECONNREFUSED" },
        { kind: "timeout" as const, ms: 100 },
        { kind: "failed" as const, reason: "ENOENT" },
      ]) {
        const r = await selfTest(onResolver(outcome)).run();
        expect(lineOf(r, "dns-refused").ok).toBe(false);
        expect(lineOf(r, "dns-refused").reason).toMatch(/not a firewall refusal/);
      }
      const r = await selfTest(holding({ nameservers: () => Promise.resolve(null) })).run();
      expect(lineOf(r, "dns-refused")).toMatchObject({ ok: false });
      expect(lineOf(r, "dns-refused").reason).toMatch(/resolv\.conf could not be read/);
    });

    it("fails closed when the resolver's real ports cannot be found", async () => {
      let r = await selfTest(holding({ listenersOn: () => Promise.resolve(null) })).run();
      expect(lineOf(r, "dns-refused")).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/could not be read/),
      });
      r = await selfTest(
        holding({ listenersOn: () => Promise.resolve({ tcp: [], udp: [] }) }),
      ).run();
      expect(lineOf(r, "dns-refused")).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/nothing listening on the resolver 127\.0\.0\.11/),
      });
    });

    it("reads resolv.conf as the C library does", () => {
      expect(
        parseResolvConf("# Generated by Docker Engine.\nnameserver 127.0.0.11\noptions ndots:0\n"),
      ).toEqual(["127.0.0.11"]);
      expect(parseResolvConf("nameserver a\n nameserver b\nnameserver c\nnameserver d\n")).toEqual([
        "a",
        "b",
        "c",
      ]);
      // None listed: the local host.
      expect(parseResolvConf("search lan\n")).toEqual(["127.0.0.1"]);
    });

    it("reads listeners and the gateway from /proc/net as the kernel writes them", () => {
      // Docker's resolver on 127.0.0.11 (Docker Desktop 29.1.3): TCP 41665 listening (0A), an
      // established connection (01) to it, which is not a listener; the proxy on 127.0.0.1:4422.
      const tcp = [
        "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
        "   0: 0B00007F:A2C1 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1 1",
        "   1: 0100007F:1146 00000000:0000 0A 00000000:00000000 00:00000000 00000000  5000        0 2 1",
        "   2: 0B00007F:A2C1 0100007F:D431 01 00000000:00000000 00:00000000 00000000     0        0 3 1",
      ].join("\n");
      expect(parseProcNetListeners(tcp, "127.0.0.11", "tcp")).toEqual([41665]);
      expect(parseProcNetListeners(tcp, "127.0.0.1", "tcp")).toEqual([4422]);
      const udp = [
        "   sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops",
        "  1: 0B00007F:B04D 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 4 2 0 0",
      ].join("\n");
      expect(parseProcNetListeners(udp, "127.0.0.11", "udp")).toEqual([45133]);
      // tcp6: ::1, and 127.0.0.11 written as an IPv4-mapped address.
      const tcp6 = [
        "  sl  local_address                         remote_address                        st",
        "   0: 00000000000000000000000001000000:0035 00000000000000000000000000000000:0000 0A",
        "   1: 0000000000000000FFFF00000B00007F:0050 00000000000000000000000000000000:0000 0A",
      ].join("\n");
      expect(parseProcNetListeners(tcp6, "::1", "tcp")).toEqual([53]);
      expect(parseProcNetListeners(tcp6, "127.0.0.11", "tcp")).toEqual([80]);
      expect(procNetAddress("0B00007F")).toBe("127.0.0.11");
      expect(procNetAddress("zz")).toBeNull();
      expect(canonicalAddress("0:0:0:0:0:0:0:1")).toBe("::1");
      expect(canonicalAddress("::ffff:127.0.0.11")).toBe("127.0.0.11");
      expect(
        parseDefaultGateway(
          "Iface\tDestination\tGateway \tFlags\neth0\t002C1EAC\t00000000\t0001\neth0\t00000000\t012C1EAC\t0003\n",
        ),
      ).toBe("172.30.44.1");
      expect(parseDefaultGateway("Iface\tDestination\tGateway\n")).toBeNull();
    });
  });

  describe("loopback-others-refused", () => {
    it("listens on 127.0.0.2 and 127.0.0.11 at a kernel-picked port, and passes on the firewall's refusal", async () => {
      const opened: string[] = [];
      const r = await selfTest(
        holding({
          listen: (port, host) => {
            opened.push(`${host ?? "127.0.0.1"}:${port}`);
            return Promise.resolve(fakeListener(port || PICKED));
          },
        }),
      ).run();
      expect(opened).toEqual(["127.0.0.1:4429", "127.0.0.2:0", "127.0.0.11:0"]);
      expect(lineOf(r, "loopback-others-refused")).toMatchObject({
        ok: true,
        reason: expect.stringMatching(
          /127\.0\.0\.2:40001 \(EHOSTUNREACH\), 127\.0\.0\.11:40001 \(EHOSTUNREACH\)/,
        ),
      });
    });

    it("fails when a run user reaches 127.0.0.2 or 127.0.0.11 (rules that match all of 127.0.0.0/8)", async () => {
      for (const open of ["127.0.0.2", "127.0.0.11"]) {
        const r = await selfTest(
          holding({
            connectAs: (_a, host, port) =>
              Promise.resolve(
                port === 4422 || (host === open && port === PICKED)
                  ? { kind: "connected" }
                  : { kind: "error", code: "EHOSTUNREACH" },
              ),
          }),
        ).run();
        expect(lineOf(r, "loopback-others-refused")).toMatchObject({
          ok: false,
          reason: expect.stringContaining(`connected to ${open}:${PICKED}`),
        });
      }
    });

    it("fails when 127.0.0.2 cannot be bound, or the engine itself gets no answer there", async () => {
      let r = await selfTest(
        holding({
          listen: (port, host) =>
            host === "127.0.0.2"
              ? Promise.reject(new Error("EADDRNOTAVAIL"))
              : Promise.resolve(fakeListener(port || PICKED)),
        }),
      ).run();
      expect(lineOf(r, "loopback-others-refused").reason).toMatch(
        /No probe port could be opened on 127\.0\.0\.2/,
      );
      r = await selfTest(
        holding({
          connectSelf: (host) =>
            Promise.resolve(
              host === "127.0.0.2"
                ? { kind: "error", code: "ECONNREFUSED" }
                : { kind: "connected" },
            ),
        }),
      ).run();
      expect(lineOf(r, "loopback-others-refused").reason).toMatch(
        /did not answer the engine itself/,
      );
    });
  });

  describe("gateway-refused", () => {
    it("fails without a default route, or when the gateway's answer is not the firewall's", async () => {
      let r = await selfTest(holding({ defaultGateway: () => Promise.resolve(null) })).run();
      expect(lineOf(r, "gateway-refused").reason).toMatch(/No default gateway/);
      r = await selfTest(
        holding({
          connectAs: (_a, host, port) =>
            Promise.resolve(
              port === 4422
                ? { kind: "connected" }
                : host === "172.30.44.1"
                  ? { kind: "error", code: "ECONNREFUSED" }
                  : { kind: "error", code: "EHOSTUNREACH" },
            ),
        }),
      ).run();
      expect(lineOf(r, "gateway-refused")).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/172\.30\.44\.1:53 over TCP: it failed with ECONNREFUSED/),
      });
      r = await selfTest(
        holding({
          datagramAs: (_a, host) =>
            Promise.resolve(
              host === "172.30.44.1" ? { kind: "connected" } : { kind: "error", code: "EPERM" },
            ),
        }),
      ).run();
      expect(lineOf(r, "gateway-refused")).toMatchObject({ ok: false });
    });
  });

  describe("userns-refused", () => {
    it("passes only on unshare's own Operation not permitted", async () => {
      const cases: [Awaited<ReturnType<IsolationProbes["userNamespaceAs"]>>, boolean][] = [
        [{ kind: "refused", detail: DENIED }, true],
        [{ kind: "created" }, false],
        // setpriv failing says nothing about namespaces.
        [{ kind: "refused", detail: "setpriv: setresuid failed: Operation not permitted" }, false],
        [
          {
            kind: "refused",
            detail: "setpriv: failed to execute /usr/bin/unshare: No such file or directory",
          },
          false,
        ],
        [{ kind: "failed", reason: "timeout" }, false],
        // The drop's filter could not be set: the command never ran, which proves nothing.
        [{ kind: "refused", detail: "polvo: could not refuse user namespaces: Invalid argument" }, false],
      ];
      for (const [outcome, ok] of cases) {
        const r = await selfTest(
          holding({ userNamespaceAs: () => Promise.resolve(outcome) }),
        ).run();
        expect(lineOf(r, "userns-refused").ok, JSON.stringify(outcome)).toBe(ok);
      }
    });
  });

  describe("sandbox-refused: a sandbox step's network", () => {
    const SOCKET = "/var/lib/polvo/untrusted/egress.sock";
    it("is run only with the egress socket, and passes when the step is walled in", async () => {
      const probe = vi.fn((_as: unknown, q: { targets: [string, number][] }) => Promise.resolve(STEP_NETWORK(q.targets)));
      const without = await selfTest(holding({ sandboxNetworkAs: probe })).run();
      expect(lineOf(without, "sandbox-refused").ok).toBe(true);
      expect(probe).not.toHaveBeenCalled();
      const r = await selfTest(holding({ sandboxNetworkAs: probe }), { egressSocket: SOCKET }).run();
      expect(lineOf(r, "sandbox-refused")).toMatchObject({
        ok: true,
        reason: expect.stringMatching(/sees lo only, reaches itself, is refused 127\.0\.0\.1:4420, 127\.0\.0\.1:4421, 127\.0\.0\.1:4423, 172\.30\.44\.1:53, 1\.1\.1\.1:443/),
      });
      expect(probe).toHaveBeenCalledWith(SANDBOX, expect.objectContaining({ relayPort: 4422, socket: SOCKET }), 100);
    });

    it("passes with the kernel's fallback tunnel devices when each is down and has no address (#337)", async () => {
      // What a runner with the tunnel modules loaded showed in every new namespace.
      const fallback = ["tunl0", "gre0", "gretap0", "erspan0", "sit0", "ip6tnl0", "ip6gre0", "ip_vti0", "ip6_vti0"];
      const r = await selfTest(
        holding({
          sandboxNetworkAs: (_as, q) =>
            Promise.resolve({ ...STEP_NETWORK(q.targets), interfaces: [LO, ...fallback.map(FALLBACK)] }),
        }),
        { egressSocket: SOCKET },
      ).run();
      expect(lineOf(r, "sandbox-refused")).toMatchObject({
        ok: true,
        reason: expect.stringMatching(
          /sees lo only \(and the kernel's fallback devices tunl0, gre0, gretap0, erspan0, sit0, ip6tnl0, ip6gre0, ip_vti0, ip6_vti0, down and without an address\), reaches itself/,
        ),
      });
    });

    it("fails closed on any interface but lo that is up, addressed, in an unknown state or not a fallback device", async () => {
      const ok = STEP_NETWORK([["1.1.1.1", 443]]);
      const tunl0 = FALLBACK("tunl0");
      const cases: [unknown[], RegExp][] = [
        // Up by flag, by state, or both.
        [[LO, { ...tunl0, flags: ["NOARP", "UP"] }], /tunl0 \(UP, state DOWN, no address\)/],
        [[LO, { ...tunl0, flags: ["NOARP", "UP", "LOWER_UP"], state: "UNKNOWN" }], /tunl0 \(UP, state UNKNOWN/],
        [[LO, { ...tunl0, state: "UP" }], /tunl0 \(down, state UP, no address\)/],
        // Down but with an address: still fails.
        [[LO, { ...tunl0, addresses: ["10.9.9.9/32"] }], /tunl0 \(down, state DOWN, 10\.9\.9\.9\/32\)/],
        [[LO, { ...FALLBACK("sit0"), addresses: ["fe80::1/64"] }], /sit0 \(down, state DOWN, fe80::1\/64\)/],
        // Unknown state: fail closed.
        [[LO, { ...tunl0, state: "UNKNOWN" }], /tunl0 \(down, state UNKNOWN/],
        [[LO, { ...tunl0, state: "" }], /tunl0 \(down, state , no address\)/],
        [[LO, { ...tunl0, state: "LOWERLAYERDOWN" }], /tunl0 \(down, state LOWERLAYERDOWN/],
        // Down and bare, but not one of the kernel's fallback devices.
        [[LO, FALLBACK("dummy0")], /dummy0 \(down, state DOWN, no address\), not lo alone/],
        [[LO, FALLBACK("tunl1")], /tunl1 /],
        // No lo at all, or a lo with an address that is not a loopback one.
        [[], /interfaces none, not lo alone/],
        [[tunl0], /has no lo/],
        [[{ ...LO, addresses: ["127.0.0.1/8", "10.0.0.2/24"] }], /lo carries 10\.0\.0\.2\/24/],
      ];
      for (const [interfaces, reason] of cases) {
        const r = await selfTest(
          holding({ sandboxNetworkAs: () => Promise.resolve({ ...ok, interfaces } as typeof ok) }),
          { egressSocket: SOCKET },
        ).run();
        expect(lineOf(r, "sandbox-refused"), JSON.stringify(interfaces)).toMatchObject({
          ok: false,
          reason: expect.stringMatching(reason),
        });
      }
    });

    it("fails closed on anything but lo only, itself, every target unreachable and a 407 through the relay", async () => {
      const ok = STEP_NETWORK([["1.1.1.1", 443]]);
      const cases: [Awaited<ReturnType<IsolationProbes["sandboxNetworkAs"]>>, RegExp][] = [
        [{ kind: "failed", reason: "unshare: unshare failed: Operation not permitted" }, /could not be started/],
        [
          { ...ok, interfaces: [LO, { name: "eth0", flags: ["BROADCAST", "UP"], state: "UP", addresses: ["10.0.0.2/24"] }] },
          /interfaces lo, eth0 \(UP, state UP, 10\.0\.0\.2\/24\), not lo alone/,
        ],
        [{ ...ok, self: "error ENETUNREACH" }, /could not connect to itself/],
        [{ ...ok, targets: [{ target: "1.1.1.1:443", outcome: "connected" }] }, /1\.1\.1\.1:443: connected/],
        [{ ...ok, targets: [{ target: "1.1.1.1:443", outcome: "timeout" }] }, /1\.1\.1\.1:443: timeout/],
        // A refusal from another host means a packet left the namespace.
        [{ ...ok, targets: [{ target: "1.1.1.1:443", outcome: "error ECONNREFUSED" }] }, /1\.1\.1\.1:443: error ECONNREFUSED/],
        [{ ...ok, targets: [{ target: "1.1.1.1:443", outcome: "error EHOSTUNREACH" }] }, /1\.1\.1\.1:443: error EHOSTUNREACH/],
        [{ ...ok, relay: "error ECONNREFUSED" }, /did not reach the egress proxy/],
        // Review M1: the step's command may not make a user namespace (and with it CAP_NET_ADMIN).
        [{ ...ok, userns: "created" }, /could create a user namespace of its own \(created\)/],
        [{ ...ok, userns: "refused spawnSync /usr/bin/unshare ENOENT" }, /could create a user namespace/],
      ];
      for (const [outcome, reason] of cases) {
        const r = await selfTest(holding({ sandboxNetworkAs: () => Promise.resolve(outcome) }), {
          egressSocket: SOCKET,
        }).run();
        expect(lineOf(r, "sandbox-refused"), JSON.stringify(outcome)).toMatchObject({
          ok: false,
          reason: expect.stringMatching(reason),
        });
      }
    });
  });

  describe("api-bounding-set", () => {
    it("passes on the five capabilities with no-new-privileges, and fails on anything more", async () => {
      const cases: [Record<string, string>, RegExp | null][] = [
        [{ CapBnd: "00000000000001e1", NoNewPrivs: "1" }, null],
        [{ CapBnd: "0000000000000000", NoNewPrivs: "1" }, null],
        [{ CapBnd: "00000000000011e1", NoNewPrivs: "1" }, /NET_ADMIN is still in it/],
        [{ CapBnd: "000001ffffffffff", NoNewPrivs: "1" }, /NET_ADMIN is still in it/],
        [{ CapBnd: "00000000002001e1", NoNewPrivs: "1" }, /more than the five \(0x200000\)/],
        [{ CapBnd: "00000000000001e1", NoNewPrivs: "0" }, /without no-new-privileges/],
        [{ NoNewPrivs: "1" }, /no CapBnd/],
      ];
      for (const [status, fails] of cases) {
        const r = await selfTest(holding({ ownStatus: () => Promise.resolve(status) })).run();
        const l = lineOf(r, "api-bounding-set");
        expect(l.ok, JSON.stringify(status)).toBe(fails === null);
        if (fails) expect(l.reason).toMatch(fails);
      }
    });
  });

  describe("sandbox-refused", () => {
    it("checks the sandbox uid on the last run slot port, failing closed", async () => {
      const asked: string[] = [];
      let r = await selfTest(
        holding({
          connectAs: (as, host, port) => {
            if (as.uid === SANDBOX.uid) asked.push(`${host}:${port}`);
            return Promise.resolve(
              port === 4422 ? { kind: "connected" } : { kind: "error", code: "EHOSTUNREACH" },
            );
          },
        }),
      ).run();
      expect(asked).toEqual(["127.0.0.1:20399"]);
      expect(lineOf(r, "sandbox-refused").ok).toBe(true);
      // Without its rule, nothing listening answers ECONNREFUSED: not the firewall.
      r = await selfTest(
        holding({
          connectAs: (as, _h, port) =>
            Promise.resolve(
              port === 4422
                ? { kind: "connected" }
                : as.uid === SANDBOX.uid
                  ? { kind: "error", code: "ECONNREFUSED" }
                  : { kind: "error", code: "EHOSTUNREACH" },
            ),
        }),
      ).run();
      expect(lineOf(r, "sandbox-refused").ok).toBe(false);
      // No sandbox pool: nothing to wall.
      r = await selfTest(holding(), { sandboxAs: null }).run();
      expect(lineOf(r, "sandbox-refused")).toMatchObject({
        ok: true,
        reason: expect.stringMatching(/POLVO_UNTRUSTED_POOL is not set/),
      });
    });
  });

  describe("login-refused", () => {
    it("checks the sign-in uid on the last run slot port, failing closed", async () => {
      const asked: string[] = [];
      const firewall = (port: number) =>
        Promise.resolve<ConnectOutcome>(
          port === 4422 ? { kind: "connected" } : { kind: "error", code: "EHOSTUNREACH" },
        );
      let r = await selfTest(
        holding({
          connectAs: (as, host, port) => {
            if (as.uid === LOGIN.uid) asked.push(`${host}:${port}`);
            return firewall(port);
          },
        }),
        { loginAs: LOGIN },
      ).run();
      expect(asked).toEqual(["127.0.0.1:20399"]);
      expect(lineOf(r, "login-refused").ok).toBe(true);
      expect(lineOf(r, "login-refused").reason).toMatch(/Sign-in uid 60997 was refused/);
      // Without its rule, nothing listening answers ECONNREFUSED: not the firewall.
      r = await selfTest(
        holding({
          connectAs: (as, _h, port) =>
            as.uid === LOGIN.uid
              ? Promise.resolve<ConnectOutcome>({ kind: "error", code: "ECONNREFUSED" })
              : firewall(port),
        }),
        { loginAs: LOGIN },
      ).run();
      expect(lineOf(r, "login-refused").ok).toBe(false);
      expect(r.status).toBe("failed");
      // No sign-in uid: the sign-in is not offered.
      r = await selfTest(holding()).run();
      expect(lineOf(r, "login-refused").ok).toBe(true);
      expect(lineOf(r, "login-refused").reason).toMatch(/POLVO_HARNESS_LOGIN_UID is not set/);
    });
  });

  describe("egress-reachable", () => {
    it("fails when the run user cannot reach the proxy, or there is none", async () => {
      let r = await selfTest(
        holding({ connectAs: () => Promise.resolve({ kind: "error", code: "EHOSTUNREACH" }) }),
      ).run();
      expect(lineOf(r, "egress-reachable")).toMatchObject({ ok: false });
      expect(lineOf(r, "egress-reachable").reason).toMatch(
        /could not reach the egress proxy on 127\.0\.0\.1:4422: it failed with EHOSTUNREACH/,
      );
      r = await selfTest(holding(), { egressPort: null }).run();
      expect(lineOf(r, "egress-reachable").reason).toMatch(/not running/);
    });
  });

  it("shares one run between concurrent callers and can run again", async () => {
    const childCaps = vi.fn(() => Promise.resolve({ ...CLEAN }));
    const t = selfTest(holding({ childCaps }));
    const [a, b] = await Promise.all([t.run(), t.run()]);
    expect(a).toEqual(b);
    expect(childCaps).toHaveBeenCalledTimes(1);
    await t.run();
    expect(childCaps).toHaveBeenCalledTimes(2);
  });

  it("logs a failure clearly", async () => {
    const error = vi.fn();
    const log = { debug() {}, info() {}, warn() {}, error, child: () => log };
    await selfTest(holding({ childCaps: () => Promise.resolve({ ...CLEAN, CapEff: "1" }) }), {
      log,
    }).run();
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]).toEqual([
      { lines: expect.any(Array) as unknown, reason: null },
      "isolation self-test FAILED",
    ]);
  });
});

/** A DATABASE_URL whose secret parts must never show up anywhere. */
const DB_URL = "postgres://polvo:s3cret-pw@db:5432/polvo";
const COMPUTER = {
  database: { kind: "postgres" as const, url: DB_URL },
  dataDir: "/var/lib/polvo",
  apiPid: 1,
};

const computerTest = (probes: IsolationProbes, o: Parameters<typeof selfTest>[1] = {}) =>
  selfTest(probes, { computer: COMPUTER, ...o });

const cLineOf = (r: IsolationReport, id: string) => r.computerLines!.find((l) => l.id === id)!;

describe("computer lines (design 5.1, G1 and G2)", () => {
  it("run only when asked, apart from the walls' lines, and pass when the walls hold", async () => {
    const off = selfTest(holding());
    expect(off.report().computerOn).toBe(false);
    const offReport = await off.run();
    expect(offReport.computerLines).toEqual([]);
    expect(offReport.computerOn).toBe(false);
    const on = computerTest(holding());
    expect(on.report().computerOn).toBe(true);
    const r = await on.run();
    expect(r.computerOn).toBe(true);
    expect(r.lines.map((l) => l.id)).toEqual([...ISOLATION_CHECK_IDS]);
    expect(r.computerLines!.map((l) => [l.id, l.ok])).toEqual(
      COMPUTER_CHECK_IDS.map((id) => [id, true]),
    );
    expect(cLineOf(r, "api-environ-refused").reason).toBe(
      "Uid 61001 was refused /proc/1/environ (EACCES).",
    );
    expect(cLineOf(r, "db-refused").reason).toMatch(
      /refused the database at 172\.30\.44\.3:5432/,
    );
    expect(cLineOf(r, "api-port-refused").reason).toBe(
      "Uid 61001 was refused on 127.0.0.1:4420, 127.0.0.1:4430, 172.30.44.5:4420, 172.30.44.5:4430.",
    );
    expect(r.status).toBe("passed");
  });

  it("a computer line failing shuts the computer gate only, and is logged", async () => {
    const error = vi.fn();
    const log = { debug() {}, info() {}, warn() {}, error, child: () => log };
    const t = computerTest(holding({ readAs: () => Promise.resolve({ kind: "read" }) }), { log });
    const r = await t.run();
    expect(r.status).toBe("passed");
    expect(isolationProven(CONTAINER, t)).toBe(true);
    expect(computerSelfTestPassed(CONTAINER, t)).toEqual({
      passed: false,
      failed: ["api-environ-refused"],
    });
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]![1]).toMatch(/computer gate stays shut/);
  });

  it("never puts the database URL, its user or password in a line or a log", async () => {
    const error = vi.fn();
    const log = { debug() {}, info() {}, warn() {}, error, child: () => log };
    const leaky = [
      holding(),
      holding({ connectAs: () => Promise.resolve({ kind: "connected" }) }),
      holding({ connectSelf: () => Promise.resolve({ kind: "error", code: "ECONNREFUSED" }) }),
      holding({ resolveHost: () => Promise.reject(new Error(DB_URL)) }),
    ];
    for (const p of leaky) {
      const r = await computerTest(p, { log }).run();
      for (const text of [JSON.stringify(r), JSON.stringify(error.mock.calls)]) {
        expect(text).not.toContain("s3cret");
        expect(text).not.toContain("polvo:");
      }
    }
    for (const bad of ["not a url s3cret", "postgres://u:s3cret@/x?host=/run/postgresql"]) {
      const r = await computerTest(holding(), {
        computer: { ...COMPUTER, database: { kind: "postgres", url: bad } },
      }).run();
      expect(cLineOf(r, "db-refused")).toMatchObject({ ok: false });
      expect(JSON.stringify(r)).not.toContain("s3cret");
    }
  });

  describe("api-environ-refused", () => {
    it("passes only on a permission refusal of the API's own environ", async () => {
      const readAs = vi.fn(() => Promise.resolve({ kind: "error" as const, code: "EACCES" }));
      await computerTest(holding({ readAs }), {
        computer: { ...COMPUTER, apiPid: 4242 },
      }).run();
      expect(readAs.mock.calls[0]).toEqual([RUN_AS, "/proc/4242/environ", expect.any(Number)]);
      for (const [outcome, ok] of [
        [{ kind: "error", code: "EPERM" }, true],
        [{ kind: "read" }, false],
        // No such process: the pid is wrong, nothing was proven.
        [{ kind: "error", code: "ENOENT" }, false],
        [{ kind: "failed", reason: "setpriv missing" }, false],
      ] as const) {
        const r = await computerTest(holding({ readAs: () => Promise.resolve(outcome) })).run();
        expect(cLineOf(r, "api-environ-refused").ok, JSON.stringify(outcome)).toBe(ok);
      }
    });
  });

  describe("db-refused", () => {
    it("tests every address the host resolves to, with the API's own connection as control", async () => {
      const connectAs = vi.fn(
        (_as: typeof RUN_AS, _host: string, _port: number): Promise<ConnectOutcome> =>
          Promise.resolve({ kind: "error", code: "EHOSTUNREACH" }),
      );
      const r = await computerTest(
        holding({ connectAs, resolveHost: () => Promise.resolve(["10.0.0.7", "fd00::7"]) }),
      ).run();
      expect(cLineOf(r, "db-refused").reason).toBe(
        "Uid 61001 was refused the database at 10.0.0.7:5432 (EHOSTUNREACH), [fd00::7]:5432 (EHOSTUNREACH).",
      );
      const db = connectAs.mock.calls.filter(([, h]) => h === "10.0.0.7" || h === "fd00::7");
      expect(db.map(([, h, port]) => [h, port])).toEqual([
        ["10.0.0.7", 5432],
        ["fd00::7", 5432],
      ]);
    });

    it("fails closed: connected, ECONNREFUSED, a timeout, no control, no host, no URL", async () => {
      const at = (o: ConnectOutcome) =>
        holding({
          connectAs: (_a, h, port) =>
            Promise.resolve(
              h === "172.30.44.3"
                ? o
                : port === 4422
                  ? { kind: "connected" }
                  : { kind: "error", code: "EHOSTUNREACH" },
            ),
        });
      for (const p of [
        at({ kind: "connected" }),
        at({ kind: "error", code: "ECONNREFUSED" }),
        at({ kind: "timeout", ms: 100 }),
        holding({ connectSelf: () => Promise.resolve({ kind: "timeout", ms: 100 }) }),
        holding({ resolveHost: () => Promise.resolve([]) }),
      ]) {
        const r = await computerTest(p).run();
        expect(cLineOf(r, "db-refused").ok).toBe(false);
      }
      const r = await computerTest(holding(), {
        computer: { ...COMPUTER, database: null },
      }).run();
      expect(cLineOf(r, "db-refused").reason).toMatch(/No database was given/);
    });

    it("on SQLite: passes when a run user is refused the database file, fails when it reads it", async () => {
      const sqlite = { ...COMPUTER, database: { kind: "sqlite" as const, dir: "/var/lib/polvo/db" } };
      const ok = await computerTest(holding(), { computer: sqlite }).run();
      expect(cLineOf(ok, "db-refused")).toMatchObject({ ok: true });
      expect(cLineOf(ok, "db-refused").reason).toMatch(/\/var\/lib\/polvo\/db\/polvo\.db \(EACCES\)/);
      const read = await computerTest(holding({ readAs: () => Promise.resolve({ kind: "read" }) }), {
        computer: sqlite,
      }).run();
      expect(cLineOf(read, "db-refused").ok).toBe(false);
    });

    it("reads host and port only", () => {
      expect(databaseEndpoint(DB_URL)).toEqual({ host: "db", port: 5432 });
      expect(databaseEndpoint("postgresql://u:p@10.1.2.3/x")).toEqual({
        host: "10.1.2.3",
        port: 5432,
      });
      expect(databaseEndpoint("postgres://u:p@[::1]:6543/x")).toEqual({ host: "::1", port: 6543 });
      expect(databaseEndpoint("postgres://u:p@/x?host=/run/postgresql")).toBeNull();
      expect(databaseEndpoint("nonsense")).toBeNull();
    });
  });

  describe("api-port-refused", () => {
    it("fails when a run user reaches 4420 or 4430 on any address, or gets no firewall answer", async () => {
      for (const o of [
        { kind: "connected" },
        { kind: "error", code: "ECONNREFUSED" },
        { kind: "timeout", ms: 100 },
      ] as ConnectOutcome[]) {
        const r = await computerTest(
          holding({
            connectAs: (_a, h, port) =>
              Promise.resolve(
                h === "172.30.44.5" && port === 4430 ? o : { kind: "error", code: "EHOSTUNREACH" },
              ),
          }),
        ).run();
        expect(cLineOf(r, "api-port-refused")).toMatchObject({ ok: false });
        expect(cLineOf(r, "api-port-refused").reason).toMatch(/172\.30\.44\.5:4430/);
      }
      const r = await computerTest(
        holding({ localAddresses: () => Promise.reject(new Error("x")) }),
      ).run();
      expect(cLineOf(r, "api-port-refused").ok).toBe(false);
    });
  });

  describe("data-not-readable", () => {
    it("walks the data folder (its subfolders by name), /run and the harness volume", async () => {
      const readableFilesAs = vi.fn(() => Promise.resolve({ found: [], truncated: false }));
      await computerTest(holding({ readableFilesAs })).run();
      expect(readableFilesAs.mock.calls[0]).toEqual([
        RUN_AS,
        ["/var/lib/polvo", "/run", "/opt/polvo-harness"],
        { "/var/lib/polvo": expect.arrayContaining(["checkouts", "agent-home", "policy"]) },
        expect.any(Number),
      ]);
    });

    it("passes on public files only, fails on anything else, a cut-off list or a walk that did not run", async () => {
      const found = (paths: string[], truncated = false) =>
        holding({
          readableFilesAs: () =>
            Promise.resolve({
              found: paths.map((p) => ({ path: p, uid: 1000, mode: "644" })),
              truncated,
            }),
        });
      const pub = [
        "/run/polvo/polvo.nft",
        "/opt/polvo-harness/claude/1.2.3",
        "/opt/polvo-harness/claude/.retired-1.0.0",
      ];
      expect(cLineOf(await computerTest(found(pub)).run(), "data-not-readable").ok).toBe(true);
      for (const p of [
        found([...pub, "/var/lib/polvo/policy/keys.json"]),
        found(["/opt/polvo-harness/manifest.json"]),
        found(["/run/secrets/db"]),
        found([], true),
        holding({ readableFilesAs: () => Promise.reject(new Error("timeout")) }),
      ]) {
        const r = await computerTest(p).run();
        expect(cLineOf(r, "data-not-readable").ok).toBe(false);
      }
      const r = await computerTest(found(["/var/lib/polvo/policy/keys.json"])).run();
      expect(cLineOf(r, "data-not-readable").reason).toBe(
        "Uid 61001 can read files it does not own: /var/lib/polvo/policy/keys.json (uid 1000, 644).",
      );
    });

    it("knows what is public by design", () => {
      expect(publicReadable("/run/polvo/polvo.nft")).toBe(true);
      expect(publicReadable("/opt/polvo/workspace/image.env")).toBe(true);
      expect(publicReadable("/opt/polvo-harness/cursor/2026.1/bin")).toBe(true);
      expect(publicReadable("/opt/polvo-harness/manifest.json")).toBe(false);
      expect(publicReadable("/opt/polvo-harness/.check/x")).toBe(false);
      expect(publicReadable("/opt/polvo-harness-other/a/b")).toBe(false);
      expect(publicReadable("/run/polvo/other")).toBe(false);
      // The host update helper's files are public by design; anything else in its folder is not.
      expect(publicReadable("/run/polvo-update/helper.env")).toBe(true);
      expect(publicReadable("/run/polvo-update/status.json")).toBe(true);
      expect(publicReadable("/run/polvo-update/.status.abc123")).toBe(false);
      expect(publicReadable("/run/polvo-update/.requests/r.json")).toBe(false);
    });
  });
});

describe("computerSelfTestPassed", () => {
  it("needs the walls proven and every computer line passed in this process", async () => {
    expect(computerSelfTestPassed(CONTAINER, null)).toEqual({
      passed: false,
      failed: ["isolation", ...COMPUTER_CHECK_IDS],
    });
    const plain = selfTest(holding());
    await plain.run();
    expect(computerSelfTestPassed(CONTAINER, plain)).toEqual({
      passed: false,
      failed: [...COMPUTER_CHECK_IDS],
    });
    const t = computerTest(holding());
    expect(computerSelfTestPassed(CONTAINER, t).passed).toBe(false);
    await t.run();
    expect(computerSelfTestPassed(CONTAINER, t)).toEqual({ passed: true, failed: [] });
    expect(computerSelfTestPassed({ ...CONTAINER, isolation: "none" }, t)).toEqual({
      passed: false,
      failed: ["isolation"],
    });
    const broken = computerTest(
      holding({ childCaps: () => Promise.resolve({ ...CLEAN, CapEff: "1" }) }),
    );
    await broken.run();
    expect(computerSelfTestPassed(CONTAINER, broken)).toEqual({
      passed: false,
      failed: ["isolation"],
    });
  });
});

describe("the sandbox network probe's parser (#337)", () => {
  const line = (interfaces: unknown) =>
    JSON.stringify({ interfaces, self: "connected", targets: [], relay: "HTTP/1.1 407 x", userns: "refused x" }) + "\n";

  it("reads each interface's name, flags, state and addresses", () => {
    const r = parseSandboxNetwork(line([LO, FALLBACK("gre0")]));
    expect(r.interfaces).toEqual([LO, FALLBACK("gre0")]);
  });

  it("refuses a report whose interfaces could not be listed or are malformed", () => {
    expect(() => parseSandboxNetwork(line("error spawnSync /bin/ip ENOENT"))).toThrow(
      /could not list its interfaces: error spawnSync \/bin\/ip ENOENT/,
    );
    // Names only (the old report), or any field missing or of the wrong type: no verdict on state.
    for (const bad of [["lo"], [{ ...LO, flags: undefined }], [{ ...LO, state: 1 }], [{ ...LO, addresses: "x" }], [{ ...LO, name: null }], [{ ...LO, flags: [1] }]])
      expect(() => parseSandboxNetwork(line(bad)), JSON.stringify(bad)).toThrow(/interface/);
  });

  it("gives the child one allowance per timed step: the interface listing, the self-connect, each target and the relay", () => {
    // 3 targets + listing + self-connect + relay = 6 allowances, then the start slack.
    expect(sandboxNetworkBudgetMs(3, 1000, 4000)).toBe(6 * 1000 + 4000);
    expect(sandboxNetworkBudgetMs(0, 500, 0)).toBe(3 * 500);
  });
});

describe("the computer probes' parsers", () => {
  it("reads the read child's answer and never echoes anything else", () => {
    expect(parseReadLine("read\n")).toEqual({ kind: "read" });
    expect(parseReadLine("error EACCES\n")).toEqual({ kind: "error", code: "EACCES" });
    expect(parseReadLine("SECRET=abc\n")).toEqual({
      kind: "failed",
      reason: "unexpected output",
    });
    expect(parseReadLine("")).toEqual({ kind: "failed", reason: "no output" });
  });

  it("reads the walk's JSON and refuses anything else", () => {
    expect(
      parseReadableFiles('{"found":[{"path":"/run/x","uid":0,"mode":"644"}],"truncated":false}\n'),
    ).toEqual({ found: [{ path: "/run/x", uid: 0, mode: "644" }], truncated: false });
    expect(() => parseReadableFiles("oops")).toThrow();
    expect(() => parseReadableFiles('{"found":1}')).toThrow();
  });
});

describe("the refused port", () => {
  it("is outside every range polvo.nft opens to a pool uid, on any POLVO_MAX_RUNS and test port", () => {
    const worst = allowedPorts(
      { maxRuns: 64, testPgUrl: "postgres://u:p@127.0.0.1:5442/x" },
      [1024, 4419],
    );
    for (const p of REFUSED_PORT_CANDIDATES) expect(allowedBy(p, worst)).toBeNull();
    expect(allowedBy(4422, worst)).toMatch(/proxy/);
    expect(allowedBy(5442, worst)).toMatch(/test Postgres/);
    expect(allowedBy(26_399, worst)).toMatch(/run slots/);
    expect(allowedBy(26_400, worst)).toBeNull();
    expect(allowedBy(4000, worst)).toMatch(/ephemeral/);
    expect(
      allowedBy(4429, allowedPorts({ maxRuns: 4, testPgUrl: "postgres://h:4429/x" }, null)),
    ).toMatch(/test Postgres/);
  });
});

describe("isolationProven", () => {
  const passed = {
    report: (): IsolationReport => ({
      status: "passed",
      ran: true,
      ranAt: "x",
      passed: true,
      probeUid: 61001,
      reason: null,
      lines: ISOLATION_CHECK_IDS.map((id) => ({ id, name: "", ok: true, reason: "" })),
    }),
  };
  const partial = {
    report: (): IsolationReport => ({
      ...passed.report(),
      lines: [{ id: "child-caps", name: "", ok: true, reason: "" }],
    }),
  };
  const failed = {
    report: (): IsolationReport => ({ ...passed.report(), status: "failed", passed: false }),
  };
  const notRun = createIsolationSelfTest({
    config: CONTAINER,
    probeAs: RUN_AS,
    egressPort: 4422,
    probes: holding(),
  });

  it.each([
    ["users", true, passed, true],
    ["users", true, partial, false],
    ["users", true, failed, false],
    ["users", true, notRun, false],
    ["users", true, null, false],
    ["users", false, passed, false],
    ["users", undefined, passed, false],
    ["none", true, passed, false],
    ["none", false, passed, false],
  ] as const)("isolation %s, container %s → %s", (isolation, workspaceContainer, test, want) => {
    expect(isolationProven({ isolation, workspaceContainer }, test as never)).toBe(want);
  });

  it("is true after a real pass in this process, and false again after a failed rerun", async () => {
    let caps = { ...CLEAN };
    const t = selfTest(holding({ childCaps: () => Promise.resolve(caps) }));
    expect(isolationProven(CONTAINER, t)).toBe(false);
    await t.run();
    expect(isolationProven(CONTAINER, t)).toBe(true);
    caps = { ...CLEAN, CapBnd: "1" };
    await t.run();
    expect(isolationProven(CONTAINER, t)).toBe(false);
  });
});

// What the launcher's capabilities say (01-launcher spec, 2e): the same yes or no as the two
// predicates in every case they are tested on above, and for isolation the exact sentence the
// autonomy gate showed for each host cause before the gates read capabilities.
describe("isolationProof", () => {
  const ok = { ok: true, reason: null };
  const passed = {
    report: (): IsolationReport => ({
      status: "passed",
      ran: true,
      ranAt: "x",
      passed: true,
      probeUid: 61001,
      reason: null,
      lines: ISOLATION_CHECK_IDS.map((id) => ({ id, name: "", ok: true, reason: "" })),
    }),
  };
  const partial = {
    report: (): IsolationReport => ({ ...passed.report(), lines: [{ id: "child-caps", name: "", ok: true, reason: "" }] }),
  };
  const failed = {
    report: (): IsolationReport => ({ ...passed.report(), status: "failed", passed: false }),
  };
  const notRun = createIsolationSelfTest({ config: CONTAINER, probeAs: RUN_AS, egressPort: 4422, probes: holding() });

  it("words each host cause as the autonomy gate always has", () => {
    expect(ISOLATION_NONE_REASON).toBe(
      "This server runs agents without isolation (POLVO_ISOLATION=none), so they always ask.",
    );
    expect(NOT_IN_CONTAINER_REASON).toBe(
      "This server does not run in polvo's workspace container, so agents always ask.",
    );
    expect(SELF_TEST_NOT_PASSED_REASON).toBe(
      "The isolation self-test has not passed on this server (polvo verify), so agents always ask.",
    );
  });

  it.each([
    ["users", true, passed, null],
    ["users", true, partial, SELF_TEST_NOT_PASSED_REASON],
    ["users", true, failed, SELF_TEST_NOT_PASSED_REASON],
    ["users", true, notRun, SELF_TEST_NOT_PASSED_REASON],
    ["users", true, null, SELF_TEST_NOT_PASSED_REASON],
    ["users", false, passed, NOT_IN_CONTAINER_REASON],
    ["users", undefined, passed, NOT_IN_CONTAINER_REASON],
    ["users", false, null, NOT_IN_CONTAINER_REASON],
    ["none", true, passed, ISOLATION_NONE_REASON],
    ["none", false, passed, ISOLATION_NONE_REASON],
    ["none", undefined, null, ISOLATION_NONE_REASON],
  ] as const)("isolation %s, container %s: as isolationProven, with its reason", (isolation, workspaceContainer, test, reason) => {
    const config = { isolation, workspaceContainer };
    const want = isolationProven(config, test);
    expect(want).toBe(reason === null);
    expect(isolationProof(config, test).isolation).toEqual(want ? ok : { ok: false, reason });
  });

  it("computer: as computerSelfTestPassed, naming what did not pass, and never ok without isolation", async () => {
    const all = COMPUTER_CHECK_IDS.join(", ");
    expect(isolationProof(CONTAINER, null).computer).toEqual({
      ok: false,
      reason: `The computer self-test has not passed on this server (polvo verify): isolation, ${all}.`,
    });
    const plain = selfTest(holding());
    await plain.run();
    expect(isolationProof(CONTAINER, plain)).toEqual({
      isolation: ok,
      computer: { ok: false, reason: `The computer self-test has not passed on this server (polvo verify): ${all}.` },
    });
    const t = computerTest(holding());
    await t.run();
    expect(isolationProof(CONTAINER, t)).toEqual({ isolation: ok, computer: ok });
    expect(computerSelfTestPassed(CONTAINER, t).passed).toBe(true);
    expect(isolationProof({ ...CONTAINER, isolation: "none" }, t)).toEqual({
      isolation: { ok: false, reason: ISOLATION_NONE_REASON },
      computer: { ok: false, reason: "The computer self-test has not passed on this server (polvo verify): isolation." },
    });
    const broken = computerTest(holding({ childCaps: () => Promise.resolve({ ...CLEAN, CapEff: "1" }) }));
    await broken.run();
    expect(isolationProof(CONTAINER, broken)).toEqual({
      isolation: { ok: false, reason: SELF_TEST_NOT_PASSED_REASON },
      computer: { ok: false, reason: "The computer self-test has not passed on this server (polvo verify): isolation." },
    });
  });

  it("the gates answer as they did before over every host: the host half and the computer line", async () => {
    // Before 2e, as runs/autonomy.ts `hostAutonomy` read the self-test, and runs/request.ts the
    // computer line. Kept here as the reference the capabilities must match.
    const before = (
      config: { isolation: "users" | "none"; workspaceContainer?: boolean; autonomyOff: boolean },
      test: Pick<IsolationSelfTest, "report"> | null,
    ): string | null => {
      if (config.autonomyOff) return "Work without asking is switched off on this server (POLVO_AUTONOMY).";
      if (config.isolation !== "users")
        return "This server runs agents without isolation (POLVO_ISOLATION=none), so they always ask.";
      if (config.workspaceContainer !== true)
        return "This server does not run in polvo's workspace container, so agents always ask.";
      if (!isolationProven(config, test))
        return "The isolation self-test has not passed on this server (polvo verify), so agents always ask.";
      return null;
    };
    const withComputer = computerTest(holding());
    await withComputer.run();
    const tests = [passed, partial, failed, notRun, null, withComputer];
    let n = 0;
    for (const isolation of ["users", "none"] as const)
      for (const workspaceContainer of [true, false, undefined])
        for (const autonomyOff of [false, true])
          for (const test of tests) {
            const config = { isolation, workspaceContainer, autonomyOff };
            const caps = isolationProof(config, test);
            expect(hostAutonomy(config, caps)).toBe(before(config, test));
            for (const computerOn of [false, true])
              expect(computerOn && caps.computer.ok).toBe(
                computerOn && computerSelfTestPassed(config, test).passed,
              );
            n++;
          }
    expect(n).toBe(2 * 3 * 2 * tests.length);
  });

  it("reads the latest report each time: a re-run that fails takes the proof back", async () => {
    let caps = { ...CLEAN };
    const t = computerTest(holding({ childCaps: () => Promise.resolve(caps) }));
    const proof = () => isolationProof(CONTAINER, t);
    expect(proof().isolation).toEqual({ ok: false, reason: SELF_TEST_NOT_PASSED_REASON });
    await t.run();
    expect(proof()).toEqual({ isolation: ok, computer: ok });
    caps = { ...CLEAN, CapBnd: "1" };
    await t.run();
    expect(proof().isolation).toEqual({ ok: false, reason: SELF_TEST_NOT_PASSED_REASON });
    expect(proof().computer.ok).toBe(false);
  });
});

describe("real probes through a launcher with a stub setpriv", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "polvo-isolation-"));
  const calls = path.join(dir, "calls.log");
  /** Logs its arguments, skips to `--` and runs the rest as this user: no drop, no firewall. */
  const passThrough = path.join(dir, "setpriv");
  writeFileSync(
    passThrough,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n`,
  );
  chmodSync(passThrough, 0o755);
  /** Answers the capability probe with a status whose sets are given by $CAPS. */
  const capsStub = (value: string) => {
    const f = path.join(dir, `caps-${value}`);
    writeFileSync(
      f,
      `#!/bin/sh\nfor k in CapInh CapPrm CapEff CapBnd CapAmb; do printf '%s:\\t%s\\n' "$k" '${value}'; done\n`,
    );
    chmodSync(f, 0o755);
    return f;
  };
  /** A local launcher whose privilege drop is `setpriv`, a stub here. */
  const through = (setpriv: string) => createLocalLauncher({ bins: { setpriv } });
  let egress: Server;
  afterAll(() => {
    egress?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("drops through the kernel's one setpriv line, and fails the refusal line when nothing filters", async () => {
    egress = createServer((s) => s.destroy());
    await new Promise<void>((r) => egress.listen(0, "127.0.0.1", () => r()));
    const egressPort = (egress.address() as { port: number }).port;
    const t = createIsolationSelfTest({
      config: CONTAINER,
      probeAs: RUN_AS,
      egressPort,
      probeOptions: { launcher: through(passThrough) },
      // The kernel's `probeChildCaps`, through a stub that prints a clean status (no /proc here).
      probes: {
        childCaps: (runAs) => probeChildCaps(runAs, { launcher: through(capsStub(ZERO)) }),
        // Loopback, so the test never touches this machine's real resolver or the network.
        nameservers: () => Promise.resolve(["127.0.0.1"]),
        // Kept off this machine's network: no gateway, so that line fails without a packet.
        defaultGateway: () => Promise.resolve(null),
      },
      connectTimeoutMs: 1500,
    });
    const r = await t.run();
    expect(lineOf(r, "child-caps")).toMatchObject({ ok: true });
    // No firewall on this machine: the run user's connection reaches the probe port. Correctly a failure.
    expect(lineOf(r, "loopback-refused")).toMatchObject({ ok: false });
    expect(lineOf(r, "loopback-refused").reason).toMatch(
      /connected to 127\.0\.0\.1:44(2[4-9]).*not filtering/,
    );
    // No /proc here: a loopback resolver's ports cannot be read, so the DNS line fails closed.
    expect(lineOf(r, "dns-refused")).toMatchObject({ ok: false });
    // The user namespace wall is the drop's NO_USERNS filter, after setpriv, so the stub does not
    // remove it: refused (a pass) on any Linux host.
    expect(lineOf(r, "userns-refused")).toMatchObject({ ok: true });
    expect(lineOf(r, "userns-refused").reason).toMatch(/unshare failed: Operation not permitted/);
    // The bounding set is read from this process. The isolation suite runs inside the workspace
    // container holding exactly the API's capabilities, so there it is the API's (a pass); anywhere
    // else it is not.
    expect(lineOf(r, "api-bounding-set")).toMatchObject({ ok: process.env.POLVO_WORKSPACE?.trim() === "container" });
    // No gateway found here: never a pass.
    expect(lineOf(r, "gateway-refused")).toMatchObject({ ok: false });
    expect(lineOf(r, "egress-reachable")).toMatchObject({ ok: true });
    expect(r.status).toBe("failed");
    expect(isolationProven(CONTAINER, t)).toBe(false);

    // Every child went through `dropPrivileges`' exact argument list.
    const lines = readFileSync(calls, "utf8").trim().split("\n");
    const drop = dropPrivileges("x", [], RUN_AS).args.slice(0, -1).join(" ");
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const l of lines)
      expect(
        l.startsWith(`${drop} ${process.execPath} -e `) ||
          l === `${drop} /usr/bin/unshare --user /bin/true`,
        l,
      ).toBe(true);
    expect(lines.filter((l) => l.includes("unshare"))).toHaveLength(1);
  });

  it("the real capability probe fails on a child that kept its capabilities", async () => {
    const t = createIsolationSelfTest({
      config: CONTAINER,
      probeAs: RUN_AS,
      egressPort: null,
      probeOptions: { launcher: through(capsStub("00000000000001e1")) },
    });
    const r = await t.run();
    expect(lineOf(r, "child-caps").reason).toMatch(/still holds capabilities: CapInh=0+1e1/);
  });

  it("the read and walk probes run through the drop and report without reading content", async () => {
    const probes = defaultIsolationProbes({ launcher: through(passThrough) });
    const mine = path.join(dir, "mine.txt");
    writeFileSync(mine, "SECRET=do-not-print\n");
    expect(await probes.readAs(RUN_AS, mine, 3000)).toEqual({ kind: "read" });
    expect(await probes.readAs(RUN_AS, path.join(dir, "missing"), 3000)).toEqual({
      kind: "error",
      code: "ENOENT",
    });
    // Own files are never listed; /etc holds root's world-readable files on any machine.
    const own = await probes.readableFilesAs(RUN_AS, [dir], {}, 5000);
    expect(own).toEqual({ found: [], truncated: false });
    const etc = await probes.readableFilesAs(RUN_AS, ["/etc"], { "/etc": ["hosts"] }, 10000);
    expect(etc.found.some((f) => f.uid === 0 && f.path.startsWith("/etc/"))).toBe(true);
    expect(JSON.stringify(etc)).not.toContain("SECRET");
  });

  it("reads the child's one-line answer", () => {
    expect(parseConnectLine("connected\n", 10)).toEqual({ kind: "connected" });
    expect(parseConnectLine("error EHOSTUNREACH\n", 10)).toEqual({
      kind: "error",
      code: "EHOSTUNREACH",
    });
    expect(parseConnectLine("timeout\n", 10)).toEqual({ kind: "timeout", ms: 10 });
    expect(parseConnectLine("", 10)).toMatchObject({ kind: "failed" });
  });
});
