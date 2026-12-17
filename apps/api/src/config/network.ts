// The network side of the configuration: the trusted proxy, the allowed `Host` names, the hosts a
// run may reach with network off, the trusted hosts every run may reach, the side ports and the
// GitHub bases of dev and test setups.
import { normalizeHostPattern, parseTrustedHost } from "@polvo/engine";
import type { TrustedHost, TrustedHostParse } from "@polvo/engine";
import { isLoopbackHttpUrl } from "@polvo/workspaces";

import { DEFAULT_TRUSTED_PROXY, parseTrustedProxy, trustsLoopback } from "../http/trusted-proxy.js";
import type { Isolation } from "./isolation.js";
import type { Reader } from "./read.js";

/**
 * `POLVO_TRUSTED_PROXY`, default 127.0.0.1, plus the pool-range check (spike S5): in the
 * workspace container loopback is the API's own processes and the agents' runs, never the proxy,
 * so trusting it would let a run that reaches the API pick its own client address and dodge the
 * per-address limits. Read only with `users` isolation; without it no proxy is trusted.
 */
export function trustedProxyFrom(r: Reader, isolation: Isolation, container: boolean, problems: string[]): string[] {
  let entries = [...DEFAULT_TRUSTED_PROXY];
  const raw = r.str("POLVO_TRUSTED_PROXY");
  if (raw) {
    const parsed = parseTrustedProxy(raw);
    problems.push(...parsed.problems);
    entries = parsed.entries;
  }
  if (isolation === "users" && container && trustsLoopback(entries))
    problems.push(
      `POLVO_TRUSTED_PROXY ${raw ? "includes" : "is unset, so it defaults to"} loopback, which inside the workspace container is the agents' runs, not a proxy. Set it to the bridge gateway the proxy connects from.`,
    );
  return entries;
}

/**
 * Host names a request's `Host` header may carry (S-04): the host of the public URL
 * (already checked by the caller; an unparsable one is skipped here), plus `POLVO_ALLOWED_HOSTS`.
 */
export function allowedHostsFrom(r: Reader, urls: (string | null)[], problems: string[]): string[] {
  const hosts = new Set<string>();
  for (const u of urls) {
    if (!u) continue;
    try {
      hosts.add(new URL(u).hostname.toLowerCase());
    } catch {
      // ignore: not a URL, reported by the caller
    }
  }
  for (const h of r.list("POLVO_ALLOWED_HOSTS", /,/)) {
    const name = h.toLowerCase();
    if (!/^[a-z0-9.-]+$|^\[[0-9a-f:.]+\]$/.test(name))
      problems.push(`POLVO_ALLOWED_HOSTS holds "${name}", which is not a host name (no scheme, port or path).`);
    else hosts.add(name);
  }
  return [...hosts];
}

/**
 * `POLVO_EGRESS_ALLOW`: extra hosts (or `*.domain`) runs may reach with network off, separated by
 * commas or white space, normalized. An entry that is not a host name was always dropped; now it
 * is dropped with a warning.
 */
export function egressAllowFrom(r: Reader, warnings: string[]): string[] {
  const out: string[] = [];
  for (const entry of r.list("POLVO_EGRESS_ALLOW")) {
    const host = normalizeHostPattern(entry);
    if (host === null) warnings.push(`POLVO_EGRESS_ALLOW holds "${entry}", which is not a host name; it is ignored.`);
    else out.push(host);
  }
  return out;
}

const TRUSTED_HOST_WHY: Record<Exclude<TrustedHostParse, { ok: true }>["why"], string> = {
  host: "is not a host name or an IP address (no *.domain; IPv6 in brackets, as [fd7a::1]:22)",
  port: "has no port from 1 to 65535 (host:port, one port per entry)",
  never: "is loopback, link-local or another address no run may reach",
};

/**
 * `POLVO_EGRESS_TRUSTED_HOSTS` (#761): exact `host:port` targets every run may reach through the
 * egress proxy, network on or off, on that port, private-network addresses included when listed
 * (engine egress/policy.ts). Separated by commas or white space; repeats are dropped. A bad entry
 * is a warning and is ignored, as with `POLVO_EGRESS_ALLOW`.
 *
 * Its own variable, not `POLVO_EGRESS_ALLOW`: that one holds names (and `*.domain`) for network
 * off only, with no port. A port-bearing entry there would change what a line means by its shape,
 * and a wildcard must never lift the address rule.
 */
export function egressTrustedFrom(r: Reader, warnings: string[]): TrustedHost[] {
  const out = new Map<string, TrustedHost>();
  for (const entry of r.list("POLVO_EGRESS_TRUSTED_HOSTS")) {
    const parsed = parseTrustedHost(entry);
    if (!parsed.ok) {
      warnings.push(`POLVO_EGRESS_TRUSTED_HOSTS holds "${entry}", which ${TRUSTED_HOST_WHY[parsed.why]}; it is ignored.`);
      continue;
    }
    const key = `${parsed.host.host} ${parsed.host.port}`;
    if (!out.has(key)) out.set(key, parsed.host);
  }
  return [...out.values()];
}

export interface SidePorts {
  mcp: number;
  egress: number;
}

/** Ports beside the API's own (architecture 14.1). 0 picks a free one. */
export function sidePortsFrom(r: Reader): SidePorts {
  return {
    mcp: r.int("POLVO_MCP_PORT", 4421, 0, 65535),
    egress: r.int("POLVO_EGRESS_PORT", 4422, 0, 65535),
  };
}

export interface GithubBases {
  /** `POLVO_GITHUB_API_BASE`: an http(s) URL, no trailing `/`. Null: api.github.com. */
  apiBase: string | null;
  /** `POLVO_GITHUB_GIT_BASE`: an http(s) URL, no trailing `/`. Null: github.com. */
  gitBase: string | null;
  /** `gitBase` when it is a loopback http URL outside production (a fake GitHub), else null. */
  loopbackGitBase: string | null;
}

/**
 * The GitHub bases (design §6.8): host env only, never plugin settings, so a settings edit cannot
 * redirect the GitHub token. Only dev and test setups set them (the live check's fake GitHub).
 */
export function githubFrom(r: Reader, production: boolean): GithubBases {
  const apiBase = r.url("POLVO_GITHUB_API_BASE", ["http:", "https:"]);
  const gitBase = r.url("POLVO_GITHUB_GIT_BASE", ["http:", "https:"]);
  return { apiBase, gitBase, loopbackGitBase: loopbackGitBaseOf(gitBase, production) };
}

/** Plain http to a loopback fake GitHub: only outside production, and only a loopback literal. */
export function loopbackGitBaseOf(gitBase: string | null, production: boolean): string | null {
  return gitBase && !production && isLoopbackHttpUrl(gitBase) ? gitBase : null;
}
