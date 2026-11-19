// The boot self-test's logic with injected probes, and its real probes through a stub setpriv
// (this machine has neither setpriv nor nftables). The real walls are tested in the container by
// the isolation suite (design 7.4).
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { dropPrivileges, probeChildCaps } from "@polvo/kernel/harness";
import { afterAll, describe, expect, it, vi } from "vitest";

import {
  REFUSED_PORT_CANDIDATES,
  allowedBy,
  allowedPorts,
  createIsolationSelfTest,
  isolationProven,
  parseConnectLine,
  parseResolvConf,
} from "../../src/isolation/index.js";
import type { IsolationProbes, IsolationReport, ProbeListener } from "../../src/isolation/index.js";

const RUN_AS = { uid: 61001, gid: 61001 };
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

/** Probes for a host whose walls hold. Each test breaks one. */
function holding(over: Partial<IsolationProbes> = {}): IsolationProbes {
  return {
    childCaps: () => Promise.resolve({ ...CLEAN }),
    connectAs: (_as, _h, port) =>
      Promise.resolve(
        port === 4422 ? { kind: "connected" } : { kind: "error", code: "EHOSTUNREACH" },
      ),
    connectSelf: () => Promise.resolve({ kind: "connected" }),
    listen: (port) => Promise.resolve(fakeListener(port)),
    ephemeralRange: () => Promise.resolve([32768, 60999]),
    nameservers: () => Promise.resolve(["127.0.0.11"]),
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
    expect(r.lines.map((l) => [l.id, l.ok])).toEqual([
      ["child-caps", true],
      ["loopback-refused", true],
      ["dns-refused", true],
      ["egress-reachable", true],
    ]);
    expect(lineOf(r, "loopback-refused").reason).toMatch(
      /refused on 127\.0\.0\.1:4429 \(EHOSTUNREACH\)/,
    );
    expect(lineOf(r, "dns-refused").reason).toMatch(/127\.0\.0\.11:53 \(EHOSTUNREACH\)/);
    // Held in memory: the report is a copy, and a later run replaces it.
    t.report().lines.length = 0;
    expect(t.report().lines).toHaveLength(4);
  });

  it("is not applicable with isolation none or outside the container, and runs nothing", async () => {
    const touched = vi.fn(() => Promise.reject(new Error("must not run")));
    const probes = {
      childCaps: touched,
      connectAs: touched,
      connectSelf: touched,
      listen: touched,
      ephemeralRange: touched,
      nameservers: touched,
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

    it("fails when the probe itself did not run, or the error is not a refusal", async () => {
      for (const outcome of [
        { kind: "failed" as const, reason: "ENOENT" },
        { kind: "error" as const, code: "ECONNRESET" },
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
        tried.push(port);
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
    /** connectAs answering `dns` for port 53 and holding for the rest. */
    const on53 = (dns: Awaited<ReturnType<IsolationProbes["connectAs"]>>) =>
      holding({
        connectAs: (_a, _h, port) =>
          Promise.resolve(
            port === 53
              ? dns
              : port === 4422
                ? { kind: "connected" }
                : { kind: "error", code: "EHOSTUNREACH" },
          ),
      });

    it("asks every resolver of resolv.conf on TCP 53, as the run user", async () => {
      const asked: string[] = [];
      const r = await selfTest(
        holding({
          nameservers: () => Promise.resolve(["127.0.0.11", "::1"]),
          connectAs: (as, host, port) => {
            if (port === 53) asked.push(`${as.uid} ${host}`);
            return Promise.resolve(
              port === 4422 ? { kind: "connected" } : { kind: "error", code: "EHOSTUNREACH" },
            );
          },
        }),
      ).run();
      expect(asked).toEqual(["61001 127.0.0.11", "61001 ::1"]);
      expect(lineOf(r, "dns-refused")).toMatchObject({
        ok: true,
        reason: expect.stringMatching(/127\.0\.0\.11:53 \(EHOSTUNREACH\), ::1:53/),
      });
    });

    it("fails when the run user reaches a resolver (the W6 hole)", async () => {
      const r = await selfTest(on53({ kind: "connected" })).run();
      expect(r.status).toBe("failed");
      expect(lineOf(r, "dns-refused")).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/connected to the resolver 127\.0\.0\.11:53.*resolve names/),
      });
    });

    it("fails closed: no firewall refusal, a timeout, a probe that did not run, no resolv.conf", async () => {
      for (const outcome of [
        { kind: "error" as const, code: "ECONNREFUSED" },
        { kind: "timeout" as const, ms: 100 },
        { kind: "failed" as const, reason: "ENOENT" },
      ]) {
        const r = await selfTest(on53(outcome)).run();
        expect(lineOf(r, "dns-refused").ok).toBe(false);
        expect(lineOf(r, "dns-refused").reason).toMatch(/not a firewall refusal/);
      }
      const r = await selfTest(holding({ nameservers: () => Promise.resolve(null) })).run();
      expect(lineOf(r, "dns-refused")).toMatchObject({ ok: false });
      expect(lineOf(r, "dns-refused").reason).toMatch(/resolv\.conf could not be read/);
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
    // 127.0.0.1:53 here: refused by nothing listening (or answered), never a firewall refusal.
    expect(lineOf(r, "dns-refused")).toMatchObject({ ok: false });
    expect(lineOf(r, "egress-reachable")).toMatchObject({ ok: true });
    expect(r.status).toBe("failed");
    expect(isolationProven(CONTAINER, t)).toBe(false);

    // Every connecting child went through `dropPrivileges`' exact argument list.
    const lines = readFileSync(calls, "utf8").trim().split("\n");
    const drop = dropPrivileges("x", [], RUN_AS).args.slice(0, -1).join(" ");
    expect(lines).toHaveLength(3);
    for (const l of lines) expect(l.startsWith(`${drop} ${process.execPath} -e `)).toBe(true);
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
