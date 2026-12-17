// Trusted hosts (#761): `host:port` entries from the instance's configuration that every run may
// reach on that port, private addresses included. Loopback and link-local never.
import { describe, expect, it } from "vitest";

import {
  canonicalIp,
  checkHost,
  coversAddress,
  egressPolicy,
  isListableAddress,
  parseTrustedHost,
  trustedEntry,
} from "../../src/index.js";

describe("parseTrustedHost", () => {
  it.each([
    ["10.0.0.5:22", { host: "10.0.0.5", port: 22 }],
    [" Build.Example.COM.:2222 ", { host: "build.example.com", port: 2222 }],
    ["nas.lan:443", { host: "nas.lan", port: 443 }],
    ["box:22", { host: "box", port: 22 }],
    ["[fd7a:115c:a1e0:0:0:0:0:1]:22", { host: "fd7a:115c:a1e0::1", port: 22 }],
    ["100.101.102.103:8080", { host: "100.101.102.103", port: 8080 }],
    // A public host on another port is fine too.
    ["93.184.216.34:22", { host: "93.184.216.34", port: 22 }],
  ])("%s", (raw, host) => {
    expect(parseTrustedHost(raw)).toEqual({ ok: true, host });
  });

  it.each([
    ["10.0.0.5", "port"],
    ["10.0.0.5:", "port"],
    ["10.0.0.5:*", "port"],
    ["10.0.0.5:0", "port"],
    ["10.0.0.5:65536", "port"],
    ["build.lan:22-25", "port"],
    ["*.example.com:22", "host"],
    ["bad host!:22", "host"],
    ["fd7a::1:22", "host"], // IPv6 needs brackets
    ["ssh://box:22", "host"],
    ["127.0.0.1:22", "never"],
    ["127.1.2.3:5432", "never"],
    ["[::1]:22", "never"],
    ["[::ffff:127.0.0.1]:22", "never"],
    ["169.254.169.254:80", "never"],
    ["[fe80::1]:22", "never"],
    ["0.0.0.0:22", "never"],
    ["224.0.0.1:22", "never"],
    ["localhost:22", "never"],
    ["db.localhost:5432", "never"],
  ])("refuses %s (%s)", (raw, why) => {
    const got = parseTrustedHost(raw);
    expect(got.ok).toBe(false);
    if (!got.ok) expect(got.why).toBe(why);
  });
});

describe("listable addresses", () => {
  it.each([
    ["10.0.0.5", true],
    ["172.16.4.4", true],
    ["192.168.1.20", true],
    ["100.101.102.103", true], // tailnet
    ["fd7a:115c:a1e0::1", true], // tailnet IPv6
    ["::ffff:192.168.1.20", true],
    ["127.0.0.1", false],
    ["::1", false],
    ["::ffff:127.0.0.1", false],
    ["169.254.169.254", false],
    ["fe80::1", false],
    ["0.0.0.0", false],
    ["::", false],
    ["224.0.0.1", false],
    ["ff02::1", false],
    ["255.255.255.255", false],
    ["192.0.2.1", false], // documentation: neither public nor a private network
    ["not-an-ip", false],
  ])("%s -> %s", (ip, ok) => {
    expect(isListableAddress(ip)).toBe(ok);
  });

  it("canonicalizes IPv6 so a listed address matches the resolver's form", () => {
    expect(canonicalIp("FD7A:115C:A1E0:0:0:0:0:1")).toBe("fd7a:115c:a1e0::1");
    expect(canonicalIp("10.0.0.5")).toBe("10.0.0.5");
    expect(canonicalIp("fe80::1%eth0")).toBeNull();
    expect(canonicalIp("nope")).toBeNull();
  });
});

describe("trusted entries in a run's policy", () => {
  const trusted = [
    { host: "10.0.0.5", port: 22 },
    { host: "build.lan", port: 22 },
    { host: "fd7a:115c:a1e0::1", port: 2222 },
  ];

  it("matches host and port exactly", () => {
    const p = egressPolicy({ runId: "r", network: "off", modelHosts: [], trusted });
    expect(trustedEntry(p, "10.0.0.5", 22)).toBe(true);
    expect(trustedEntry(p, "build.lan", 22)).toBe(true);
    expect(trustedEntry(p, "FD7A:115c:a1e0:0::1", 2222)).toBe(true);
    expect(trustedEntry(p, "10.0.0.5", 2222)).toBe(false);
    expect(trustedEntry(p, "10.0.0.6", 22)).toBe(false);
    expect(trustedEntry(p, "x.build.lan", 22)).toBe(false);
  });

  it("covers an address only when that address and port are listed, and it is listable", () => {
    const p = egressPolicy({
      runId: "r",
      network: "on",
      modelHosts: [],
      trusted: [...trusted, { host: "127.0.0.1", port: 22 }],
    });
    expect(coversAddress(p, "10.0.0.5", 22)).toBe(true);
    expect(coversAddress(p, "10.0.0.5", 23)).toBe(false);
    expect(coversAddress(p, "10.0.0.9", 22)).toBe(false);
    expect(coversAddress(p, "fd7a:115c:a1e0:0:0:0:0:1", 2222)).toBe(true);
    // Even if an entry slipped past the parser, loopback is never covered.
    expect(coversAddress(p, "127.0.0.1", 22)).toBe(false);
  });

  it("leaves the name check of unlisted hosts as it was", () => {
    const p = egressPolicy({ runId: "r", network: "off", modelHosts: ["api.test"], trusted });
    expect(p.trusted).toEqual(trusted);
    expect(checkHost(p, "build.lan")).toEqual({ ok: false, reason: "local_name" });
    expect(checkHost(p, "api.test")).toEqual({ ok: true });
    expect(egressPolicy({ runId: "r", network: "on", modelHosts: [] }).trusted).toEqual([]);
  });
});
