// The network side of the configuration: the trusted proxy, the allowed `Host` names, the hosts a
// run may reach with network off, the side ports and the GitHub bases of dev and test setups.
import { normalizeHostPattern } from "@polvo/engine";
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
 * Host names a request's `Host` header may carry (S-04): the hosts of the public and pages URLs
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

export interface SidePorts {
  mcp: number;
  pages: number;
  egress: number;
}

/** Ports beside the API's own (architecture 14.1). 0 picks a free one. */
export function sidePortsFrom(r: Reader): SidePorts {
  return {
    mcp: r.int("POLVO_MCP_PORT", 4421, 0, 65535),
    pages: r.int("POLVO_PAGES_PORT", 4430, 0, 65535),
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
