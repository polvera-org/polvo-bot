// The boot self-test's logic with injected probes, and its real probes through a stub setpriv
// (this machine has neither setpriv nor nftables). The real walls are tested in the container by
// the isolation suite (design 7.4).
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { dropPrivileges, probeChildCaps } from "@polvo/kernel/harness";
import { afterAll, describe, expect, it, vi } from "vitest";

import { isWorkspaceContainer } from "../../src/core/context.js";
import {
  ISOLATION_CHECK_IDS,
  REFUSED_PORT_CANDIDATES,
  allowedBy,
  allowedPorts,
  canonicalAddress,
  createIsolationSelfTest,
  isolationProven,
  parseConnectLine,
  parseDefaultGateway,
  parseProcNetListeners,
  parseResolvConf,
  procNetAddress,
} from "../../src/isolation/index.js";
import type {
  ConnectOutcome,
  IsolationProbes,
  IsolationReport,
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
      ];
      for (const [outcome, ok] of cases) {
        const r = await selfTest(
          holding({ userNamespaceAs: () => Promise.resolve(outcome) }),
        ).run();
        expect(lineOf(r, "userns-refused").ok, JSON.stringify(outcome)).toBe(ok);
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

describe("real probes through a stub setpriv", () => {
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
      probeOptions: { setprivBin: passThrough },
      // The real `probeChildCaps`, through a stub that prints a clean status (no /proc here).
      probes: {
        childCaps: (runAs) => probeChildCaps(runAs, { setprivBin: capsStub(ZERO) }),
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
    // The user namespace wall is the container's seccomp profile, not setpriv or the firewall, so
    // the stub does not remove it: refused (a pass) in the workspace container, created (a fail) elsewhere.
    if (isWorkspaceContainer(process.env)) {
      expect(lineOf(r, "userns-refused")).toMatchObject({ ok: true });
      expect(lineOf(r, "userns-refused").reason).toMatch(/unshare failed: Operation not permitted/);
    } else {
      expect(lineOf(r, "userns-refused")).toMatchObject({ ok: false });
    }
    // The bounding set is read from this process. The isolation suite runs inside the workspace
    // container holding exactly the API's capabilities, so there it is the API's (a pass); anywhere
    // else it is not.
    expect(lineOf(r, "api-bounding-set")).toMatchObject({ ok: isWorkspaceContainer(process.env) });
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
      probeOptions: { setprivBin: capsStub("00000000000001e1") },
    });
    const r = await t.run();
    expect(lineOf(r, "child-caps").reason).toMatch(/still holds capabilities: CapInh=0+1e1/);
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
