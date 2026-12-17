// What one run may reach (architecture 7.4, wall 3):
//   network off  the harness's own `modelHosts` plus POLVO_EGRESS_ALLOW. Nothing else.
//   network on   any public host.
// Private, loopback and tailnet addresses are refused in both modes (./address.ts), and so are
// names that only exist inside a LAN or a tailnet.
//
// Trusted hosts (#761, `POLVO_EGRESS_TRUSTED_HOSTS`) are the one exception, per exact host and
// port: such a target may use its port, skips the name checks in both modes, and may reach a
// private-network address when that address is itself listed on that port. Loopback and
// link-local never.
import { isIP } from "node:net";

import { canonicalIp, isListableAddress, isPublicAddress } from "./address.js";

/** One trusted-host entry: a normalized host name or a canonical IP, and its one port. */
export interface TrustedHost {
  host: string;
  port: number;
}

export interface EgressPolicy {
  runId: string;
  network: "off" | "on";
  /** Host patterns for network off: `api.anthropic.com`, or `*.example.com` for any subdomain. */
  allow: readonly string[];
  /**
   * Exact `host:port` targets this run may reach past the port and private-address rules. Absent
   * or empty: none (the harness sign-in's policy, sandbox steps).
   */
  trusted?: readonly TrustedHost[];
}

/** The policy for one run. */
export function egressPolicy(o: {
  runId: string;
  network: "off" | "on";
  modelHosts: readonly string[];
  extraAllow?: readonly string[];
  /** `POLVO_EGRESS_TRUSTED_HOSTS`, parsed by `parseTrustedHost`. */
  trusted?: readonly TrustedHost[];
}): EgressPolicy {
  const allow = [...o.modelHosts, ...(o.extraAllow ?? [])]
    .map((h) => normalizeHostPattern(h))
    .filter((h): h is string => h !== null);
  const trusted = (o.trusted ?? []).map((e) => ({ host: canonicalHost(e.host), port: e.port }));
  return { runId: o.runId, network: o.network, allow: [...new Set(allow)], trusted };
}

/** An IP in its one spelling (`canonicalIp`), a name as it is. */
const canonicalHost = (host: string): string => (isIP(host) ? (canonicalIp(host) ?? host) : host);

const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;

/** Lower-case, no trailing dot, no brackets. Null when it is not a host name or an IP. */
export function normalizeHost(raw: string): string | null {
  let h = raw.trim().toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (h.endsWith(".")) h = h.slice(0, -1);
  if (!h || h.length > 253) return null;
  if (isIP(h)) return h;
  return h.split(".").every((l) => LABEL.test(l)) ? h : null;
}

/**
 * A host pattern as an allowlist holds it: a host name (normalized like `normalizeHost`), or
 * `*.domain` for any subdomain. Null when it is neither. The API's `POLVO_EGRESS_ALLOW` uses it.
 */
export function normalizeHostPattern(raw: string): string | null {
  const t = raw.trim();
  if (!t) return null;
  if (t.startsWith("*.")) {
    const rest = normalizeHost(t.slice(2));
    return rest && !isIP(rest) ? `*.${rest}` : null;
  }
  return normalizeHost(t);
}

/** Names that never leave the LAN or the tailnet, refused even with network on. */
const LOCAL_SUFFIXES = [
  "localhost",
  "local",
  "internal",
  "lan",
  "home.arpa",
  "ts.net",
  "intranet",
  "corp",
];

export function isLocalName(host: string): boolean {
  if (isIP(host)) return false;
  if (!host.includes(".")) return true; // a single label resolves through a search domain
  return LOCAL_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

export function hostAllowed(host: string, patterns: readonly string[]): boolean {
  return patterns.some((p) =>
    p.startsWith("*.") ? host.endsWith(p.slice(1)) && host.length > p.length - 1 : host === p,
  );
}

export type PolicyVerdict = { ok: true } | { ok: false; reason: "local_name" | "not_allowlisted" };

/** The name check, before any DNS. Address checks come after resolution. */
export function checkHost(policy: EgressPolicy, host: string): PolicyVerdict {
  if (isLocalName(host)) return { ok: false, reason: "local_name" };
  if (policy.network === "on") return { ok: true };
  return hostAllowed(host, policy.allow) ? { ok: true } : { ok: false, reason: "not_allowlisted" };
}

export type TrustedHostParse =
  { ok: true; host: TrustedHost } | { ok: false; why: "host" | "port" | "never" };

/**
 * One `POLVO_EGRESS_TRUSTED_HOSTS` entry: `host:port` or `[IPv6]:port`, one port from 1 to 65535
 * (no wildcard, no range), a host name or an IP literal (no `*.domain`). A name whose last label
 * is a number (`2130706433`, `0x7f.1`, `0`, `1.2.3.256`) is refused as `host`: URL parsers and
 * resolvers read it as an IPv4 address, so it could never connect as a name. `never`: a loopback,
 * link-local or other address no run may reach (only public and private-network ones), or a
 * `localhost` name.
 */
/** A decimal, octal or `0x` hex number: the last label of a name an IPv4 parser takes for an address. */
const NUMERIC_LABEL = /^(?:\d+|0x[0-9a-f]*)$/i;

export function parseTrustedHost(raw: string): TrustedHostParse {
  const t = raw.trim();
  const m = /^(\[[^\]]*\]|[^:]*):([^:]*)$/.exec(t);
  if (!m) return { ok: false, why: t.includes(":") ? "host" : "port" };
  const hostPart = m[1]!;
  const bracketed = hostPart.startsWith("[");
  const host = normalizeHost(hostPart);
  if (!host || (bracketed && isIP(host) !== 6)) return { ok: false, why: "host" };
  const port = /^\d{1,5}$/.test(m[2]!) ? Number(m[2]) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, why: "port" };
  if (isIP(host)) {
    const ip = canonicalIp(host);
    if (ip === null || !(isPublicAddress(ip) || isListableAddress(ip)))
      return { ok: false, why: "never" };
    return { ok: true, host: { host: ip, port } };
  }
  if (NUMERIC_LABEL.test(host.slice(host.lastIndexOf(".") + 1))) return { ok: false, why: "host" };
  if (host === "localhost" || host.endsWith(".localhost")) return { ok: false, why: "never" };
  return { ok: true, host: { host, port } };
}

/** The CONNECT target is a trusted-host entry, host and port exactly. */
export function trustedEntry(policy: EgressPolicy, host: string, port: number): boolean {
  const h = canonicalHost(host);
  return (policy.trusted ?? []).some((e) => e.host === h && e.port === port);
}

/**
 * A resolved private address the trusted path may connect to: only when the CONNECT target is
 * itself that IP literal, listed on this port, and a private-network address (`isListableAddress`).
 * A listed name reaches its public answers only, whatever else the list holds. Never loopback or
 * link-local, whatever the list holds.
 */
export function coversAddress(
  policy: EgressPolicy,
  target: string,
  ip: string,
  port: number,
): boolean {
  const c = canonicalIp(ip);
  return (
    c !== null &&
    isIP(target) !== 0 &&
    canonicalIp(target) === c &&
    isListableAddress(c) &&
    (policy.trusted ?? []).some((e) => e.host === c && e.port === port)
  );
}
