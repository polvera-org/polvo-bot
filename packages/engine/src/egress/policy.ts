// What one run may reach (architecture 7.4, wall 3):
//   network off  the harness's own `modelHosts` plus POLVO_EGRESS_ALLOW. Nothing else.
//   network on   any public host.
// Private, loopback and tailnet addresses are refused in both modes (./address.ts), and so are
// names that only exist inside a LAN or a tailnet.
import { isIP } from "node:net";

export interface EgressPolicy {
  runId: string;
  network: "off" | "on";
  /** Host patterns for network off: `api.anthropic.com`, or `*.example.com` for any subdomain. */
  allow: readonly string[];
}

export const EGRESS_ALLOW_ENV = "POLVO_EGRESS_ALLOW";

/** Hosts from POLVO_EGRESS_ALLOW (comma or space separated). Invalid entries are dropped. */
export function egressAllowFromEnv(env: Readonly<Record<string, string | undefined>>): string[] {
  return (env[EGRESS_ALLOW_ENV] ?? "")
    .split(/[\s,]+/)
    .map((h) => normalizePattern(h))
    .filter((h): h is string => h !== null);
}

/** The policy for one run. */
export function egressPolicy(o: {
  runId: string;
  network: "off" | "on";
  modelHosts: readonly string[];
  extraAllow?: readonly string[];
}): EgressPolicy {
  const allow = [...o.modelHosts, ...(o.extraAllow ?? [])]
    .map((h) => normalizePattern(h))
    .filter((h): h is string => h !== null);
  return { runId: o.runId, network: o.network, allow: [...new Set(allow)] };
}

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

function normalizePattern(raw: string): string | null {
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
