import { describe, expect, it } from "vitest";

import {
  checkHost,
  egressPolicy,
  embeddedV4,
  isLocalName,
  isPublicAddress,
  normalizeHost,
  normalizeHostPattern,
} from "../../src/index.js";

describe("isPublicAddress", () => {
  it.each([
    ["93.184.216.34", true],
    ["1.1.1.1", true],
    ["2606:4700:4700::1111", true],
    ["127.0.0.1", false],
    ["127.255.255.254", false],
    ["10.1.2.3", false],
    ["172.16.0.1", false],
    ["172.31.255.255", false],
    ["172.32.0.1", true],
    ["192.168.1.1", false],
    ["169.254.169.254", false], // cloud metadata
    ["100.64.0.1", false], // CGNAT
    ["100.101.102.103", false], // tailnet
    ["100.100.100.100", false], // Tailscale MagicDNS
    ["100.128.0.1", true],
    ["0.0.0.0", false],
    ["224.0.0.1", false],
    ["255.255.255.255", false],
    ["198.18.0.1", false],
    ["::", false],
    ["::1", false],
    ["fe80::1", false],
    ["fd7a:115c:a1e0::1", false], // tailnet IPv6
    ["fc00::1", false],
    ["ff02::1", false],
    ["2001:db8::1", false],
    ["::ffff:127.0.0.1", false], // mapped loopback
    ["::ffff:7f00:1", false],
    ["::ffff:93.184.216.34", true],
    ["64:ff9b::a00:1", false], // NAT64 of 10.0.0.1
    ["2002:c0a8:0101::1", false], // 6to4 of 192.168.1.1
    ["3fff::1", false], // documentation
    ["2a00:1450:4001::1", true],
    ["not-an-ip", false],
    ["", false],
  ])("%s -> %s", (ip, ok) => {
    expect(isPublicAddress(ip)).toBe(ok);
  });

  it("finds embedded IPv4 addresses", () => {
    expect(embeddedV4("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(embeddedV4("64:ff9b::808:808")).toBe("8.8.8.8");
    expect(embeddedV4("2606:4700::1")).toBeNull();
  });
});

describe("egress policy", () => {
  it("normalizes hosts", () => {
    expect(normalizeHost("API.Anthropic.com.")).toBe("api.anthropic.com");
    expect(normalizeHost("[::1]")).toBe("::1");
    expect(normalizeHost("bad host")).toBeNull();
    expect(normalizeHost("a..b")).toBeNull();
  });

  it("normalizes host patterns: a host, or *.domain, else null", () => {
    expect(normalizeHostPattern(" Registry.NPMjs.org. ")).toBe("registry.npmjs.org");
    expect(normalizeHostPattern("*.PyPI.org")).toBe("*.pypi.org");
    expect(normalizeHostPattern("bad_host!")).toBeNull();
    expect(normalizeHostPattern("*.10.0.0.1")).toBeNull();
    expect(normalizeHostPattern("")).toBeNull();
  });

  it("builds the allowlist from model hosts and POLVO_EGRESS_ALLOW", () => {
    // The API parses POLVO_EGRESS_ALLOW (apps/api/src/config/network.ts) into normalized entries.
    const allow = ["registry.npmjs.org", "*.pypi.org"];
    const p = egressPolicy({
      runId: "r",
      network: "off",
      modelHosts: ["api.anthropic.com", "claude.ai"],
      extraAllow: allow,
    });
    expect(p.allow).toEqual(["api.anthropic.com", "claude.ai", "registry.npmjs.org", "*.pypi.org"]);
  });

  it("network off: only the allowlist", () => {
    const p = egressPolicy({
      runId: "r",
      network: "off",
      modelHosts: ["api.anthropic.com"],
      extraAllow: ["*.pypi.org"],
    });
    expect(checkHost(p, "api.anthropic.com")).toEqual({ ok: true });
    expect(checkHost(p, "files.pypi.org")).toEqual({ ok: true });
    expect(checkHost(p, "pypi.org")).toEqual({ ok: false, reason: "not_allowlisted" });
    expect(checkHost(p, "evil-anthropic.com")).toEqual({ ok: false, reason: "not_allowlisted" });
    expect(checkHost(p, "api.anthropic.com.evil.com")).toEqual({
      ok: false,
      reason: "not_allowlisted",
    });
  });

  it("network on: any public name, never a LAN or tailnet name", () => {
    const p = egressPolicy({ runId: "r", network: "on", modelHosts: [] });
    expect(checkHost(p, "example.com")).toEqual({ ok: true });
    for (const h of [
      "localhost",
      "db.localhost",
      "nas.local",
      "box.tail1234.ts.net",
      "printer",
      "x.home.arpa",
      "svc.internal",
    ]) {
      expect(checkHost(p, h), h).toEqual({ ok: false, reason: "local_name" });
    }
    expect(isLocalName("8.8.8.8")).toBe(false);
  });
});
