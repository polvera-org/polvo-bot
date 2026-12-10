// The model proxy's credential grants (#330, #392): a run uses a saved inference key (OpenRouter,
// OpenAI) through `http://127.0.0.1:<port>/cred/<grant>/v1` with a per-run token, and never holds
// the key. Per request, all fail-closed:
//
//   1. The target is origin-form under /cred/; the query is split off first and the path is never
//      decoded: `..`, `/.`, `\`, `%` and control characters are refused (400).
//   2. The token matches the path's grant (sha256, timing-safe): a token of grant A cannot call
//      grant B (401).
//   3. The host is the grant's primary host, or `/@<host>/` naming another; it must be on the key's
//      hosts AND the provider's (403). The upstream host never comes from a request header.
//   4. The route is one the key (or the provider) allows; account paths never pass (403).
//   5. Caps: body (413), spend and the run's budget, requests per run, per minute, at once (429).
//   6. The name resolves once to public addresses only, and the connection is pinned to them (502).
//   7. The key is read live (`withAuth`, the store re-checks the row's hosts and type) and set as
//      `authorization` only inside that callback. A callback's error is never echoed or logged.
//   8. Redirects are passed back, never followed; set-cookie is dropped.
//
// Every request gets one decision (`onEgressDecision`) and one metadata-only log line: never a
// header value, a body or a token. OpenRouter answers are tapped for `usage.cost` as they stream;
// one the run leaves after sending its whole request is still read to its end for that cost (the
// provider bills it anyway), holding its place in the key's limits until then. An answer whose
// cost could not be read (compressed, too big, cut) is reported as unknown, never as free (#394).
// Time limits: 30 s to reach the provider, then only silence counts (5 min), so a long answer is
// never cut.
//
// Revoking a grant (#394) refuses its token at once and closes the run's side of what is in
// flight; an OpenRouter answer already asked for is still read for its cost, for at most
// `CREDENTIAL_REVOKE_GRACE_MS`, then cut. `settled()` says when nothing is left. Closing the proxy
// (`clear()`) cuts everything at once, the answers of grants revoked before it included.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";

import {
  CREDENTIAL_PROXY_SPECS,
  CREDENTIAL_PROXY_TOKEN_PREFIX,
  matchCredentialProxyProvider,
  type CredentialProxyProvider,
} from "@polvo/base";
import type { Logger } from "@polvo/kernel";

import { Flight, settle, type FlightContext, type Live } from "./credential-flight.js";
import { hostAllowed, normalizeHost, normalizeHostPattern } from "./policy.js";
import type { EgressDecision } from "./proxy.js";
import { reply, tokenOf, type UpstreamCheck } from "./upstream.js";

export { CREDENTIAL_DRAIN_MAX_BYTES } from "./credential-flight.js";

export interface CredentialProxyAuth {
  headerName: "authorization";
  headerValue: string;
}

export interface CredentialProxyUsage {
  runId: string;
  credentialId: string;
  /** Null: the answer was billed but its cost could not be read (unknown, not free). */
  costMicrousd: number | null;
  inputTokens: number;
  outputTokens: number;
}

export interface CredentialProxyGrant {
  runId: string;
  credentialId: string;
  provider: CredentialProxyProvider;
  /** First concrete hostname in allowedHosts (default target). */
  primaryHost: string;
  /** Snapshot of allowedHosts at grant time; live check still runs inside `withAuth`. */
  allowedHosts: readonly string[];
  /** Effective routes (override or provider defaults). */
  allowedRoutes?: readonly string[];
  maxRequestsPerRun?: number;
  maxRequestsPerMinute?: number;
  maxConcurrent?: number;
  maxRunSpendMicrousd?: number | null;
  /** Live host-side decrypt callback (e.g. CredentialStore.withProxyAuth). Never returns a secret. */
  withAuth: (host: string, fn: (auth: CredentialProxyAuth) => Promise<void> | void) => Promise<void>;
  /**
   * Called once upstream reports usage (OpenRouter JSON or terminal SSE chunk), and once with a
   * null cost for an answer whose cost could not be read.
   */
  onUsage?: (u: CredentialProxyUsage) => void;
  /** Called with the host of each request forwarded to the provider (after every check). */
  onUse?: (host: string) => void;
  /** Optional live check for the run's overall budget cap (`meter.state().capped`). */
  isBudgetCapped?: () => boolean;
}

export interface IssuedCredentialGrant {
  /** Random 16-hex path id (never the DB credential UUID). */
  id: string;
  /** `polvo-cred-<64 hex>`. */
  token: string;
  /** `http://127.0.0.1:<port>/cred/<id>/v1` (ends in `/v1`). */
  baseUrl: string;
  /** The token stops working now; what is in flight ends as the top of this file says. */
  revoke(): void;
  /** Resolves once the grant has no request in flight (at once when it has none). */
  settled(): Promise<void>;
}

/**
 * Reaching the provider takes at most this long: DNS, the key's lookup and the connection (TLS
 * included). The provider's own work is not in it: OpenAI sends a non-streaming answer's headers
 * only once the answer is complete.
 */
export const CREDENTIAL_UPSTREAM_TIMEOUT_MS = 30_000;
/** Once connected, the provider's connection may be silent at most this long (504, or cut). */
export const CREDENTIAL_UPSTREAM_IDLE_MS = 5 * 60_000;
/** A revoked grant's answers in flight are read for their cost this long at most, then cut. */
export const CREDENTIAL_REVOKE_GRACE_MS = 30_000;
/**
 * A grant nobody revoked is revoked this long after it was issued: a backstop, should a run's end
 * ever miss it. The engine has no longest run to take instead, so a generous fixed day; a run still
 * going then gets 401 from the key, never the key.
 */
export const CREDENTIAL_GRANT_MAX_LIFETIME_MS = 24 * 60 * 60_000;
const GRANT_ID = /^[0-9a-f]{16}$/;
export type CredentialTarget =
  | { ok: true; id: string; host: string | null; path: string; query: string }
  | { ok: false; id: string | null };

/**
 * A `/cred/<id>/[@<host>/]<path>[?query]` request target, read as raw text: the query is split
 * off first, nothing is decoded, and any path that a server or the provider could read as another
 * path (`..`, `/.`, `\`, an escape, a control character) is refused. `id` is given back when it is
 * there, so the caller can tell a bad target of a real grant from a call of no grant.
 */
export function parseCredentialTarget(raw: string): CredentialTarget {
  const q = raw.indexOf("?");
  const pathPart = q === -1 ? raw : raw.slice(0, q);
  const query = q === -1 ? "" : raw.slice(q);
  const m = /^\/cred\/([^/]*)(.*)$/s.exec(pathPart);
  if (!m) return { ok: false, id: null };
  const id = m[1]!;
  let rest = m[2]!;
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is refused
  if (/\.\.|\/\.|\\|%|[\u0000-\u001f\u007f]/.test(rest) || !rest.startsWith("/")) return { ok: false, id };
  let host: string | null = null;
  if (rest.startsWith("/@")) {
    const end = rest.indexOf("/", 2);
    if (end === -1) return { ok: false, id };
    const named = normalizeHost(rest.slice(2, end));
    if (!named || isIP(named) || !named.includes(".")) return { ok: false, id };
    host = named;
    rest = rest.slice(end);
  }
  if (rest.length < 2) return { ok: false, id };
  return { ok: true, id, host, path: rest, query };
}

const digest = (token: string) => createHash("sha256").update(token, "utf8").digest();

export interface CredentialGrantsOptions {
  log: Logger;
  maxBody: number;
  upstreamCheck: UpstreamCheck;
  /** `http://127.0.0.1:<port>` of the listening proxy. */
  proxyUrl: () => string;
  /** DNS, the key's lookup and the connection. Default `CREDENTIAL_UPSTREAM_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** The connected provider's longest silence. Default `CREDENTIAL_UPSTREAM_IDLE_MS`. */
  idleTimeoutMs?: number;
  /** Tests only (with insecure upstreams): send every credential request here, not to https://<host>. */
  upstreamUrl?: string;
  /** How long a revoked grant's answers are read for their cost. Default `CREDENTIAL_REVOKE_GRACE_MS`. */
  revokeGraceMs?: number;
  /** A grant nobody revoked stops after this. Default `CREDENTIAL_GRANT_MAX_LIFETIME_MS`. */
  grantLifetimeMs?: number;
  onDecision?: (d: EgressDecision) => void;
}

export interface CredentialGrants {
  grant(g: CredentialProxyGrant): IssuedCredentialGrant;
  revoke(id: string): void;
  handle(req: IncomingMessage, res: ServerResponse): void;
  clear(): void;
}

function checkGrant(g: CredentialProxyGrant): string[] {
  const spec = CREDENTIAL_PROXY_SPECS[g.provider];
  if (!spec) throw new Error("credential proxy: unknown provider");
  const hosts = g.allowedHosts.map(normalizeHostPattern).filter((h): h is string => h !== null);
  const primary = normalizeHost(g.primaryHost);
  if (
    hosts.length !== g.allowedHosts.length ||
    matchCredentialProxyProvider({ pluginId: null, type: "api_key", allowedHosts: hosts }) !== g.provider ||
    !primary ||
    !hostAllowed(primary, hosts) ||
    !hostAllowed(primary, spec.hosts)
  )
    throw new Error("credential proxy: the key's hosts do not fit its provider");
  return hosts;
}

export function createCredentialGrants(o: CredentialGrantsOptions): CredentialGrants {
  const grants = new Map<string, Live>();
  /** Revoked grants whose answers are still read for their cost (in their grace). */
  const retiring = new Set<Live>();
  const graceMs = o.revokeGraceMs ?? CREDENTIAL_REVOKE_GRACE_MS;
  const lifetimeMs = o.grantLifetimeMs ?? CREDENTIAL_GRANT_MAX_LIFETIME_MS;
  /** Each live grant's lifetime: revoked when it fires, cleared when revoked first. */
  const lifetimes = new Map<string, NodeJS.Timeout>();
  const timeoutMs = o.timeoutMs ?? CREDENTIAL_UPSTREAM_TIMEOUT_MS;
  const idleTimeoutMs = o.idleTimeoutMs ?? CREDENTIAL_UPSTREAM_IDLE_MS;
  const override = o.upstreamUrl ? new URL(o.upstreamUrl) : null;
  const ctx: FlightContext = { o, timeoutMs, idleTimeoutMs, override, isLive: (id) => grants.has(id) };

  function find(id: string | null, token: string | null): Live | null {
    if (!id || !token || !GRANT_ID.test(id)) return null;
    const live = grants.get(id);
    return live && timingSafeEqual(digest(token), live.hash) ? live : null;
  }

  function cut(live: Live): void {
    for (const f of [...live.flights]) f.cut();
  }

  function revoke(id: string, now = false): void {
    const live = grants.get(id);
    if (!live) return;
    grants.delete(id);
    clearTimeout(lifetimes.get(id));
    lifetimes.delete(id);
    for (const f of [...live.flights]) f.retire();
    if (live.flights.size === 0) return settle(live);
    if (now) return cut(live);
    // Still read for its cost: `clear()` must reach it too, though it is no longer a grant.
    retiring.add(live);
    live.waiters.push(() => retiring.delete(live));
    live.grace = setTimeout(() => cut(live), graceMs);
    live.grace.unref();
  }

  function handle(req: IncomingMessage, res: ServerResponse): void {
    const raw = req.url ?? "/";
    // An absolute-form target (`GET https://host/...`) is a forward-proxy request: never served.
    const absolute = /^https?:\/\//i.test(raw);
    const target = absolute ? ({ ok: false, id: null } as const) : parseCredentialTarget(raw);
    const live = find(target.id, tokenOf(req.headers));
    if (!live) {
      req.resume();
      o.onDecision?.({ runId: null, host: "", port: 443, allowed: false, reason: absolute ? "bad_target" : "auth" });
      return absolute
        ? reply(res, 400, "invalid_request_error", "the request target must be a path")
        : reply(res, 401, "authentication_error", "unknown or expired credential token");
    }
    new Flight(ctx, live, req, res).start(target);
  }

  return {
    grant(g) {
      const hosts = checkGrant(g);
      const base = o.proxyUrl();
      if (!base) throw new Error("credential proxy: the model proxy is not listening");
      let id = randomBytes(8).toString("hex");
      while (grants.has(id)) id = randomBytes(8).toString("hex");
      const token = `${CREDENTIAL_PROXY_TOKEN_PREFIX}${randomBytes(32).toString("hex")}`;
      const live: Live = {
        id,
        hash: digest(token),
        g,
        hosts,
        count: 0,
        minute: [],
        active: 0,
        spent: 0,
        unknown: false,
        flights: new Set(),
        waiters: [],
        grace: null,
      };
      grants.set(id, live);
      const lifetime = setTimeout(() => {
        o.log.warn({ runId: g.runId, credentialId: g.credentialId }, "a credential grant reached its lifetime unrevoked: revoked now");
        revoke(id);
      }, lifetimeMs);
      lifetime.unref();
      lifetimes.set(id, lifetime);
      return {
        id,
        token,
        baseUrl: `${base}/cred/${id}/v1`,
        revoke: () => revoke(id),
        settled: () => (live.flights.size === 0 ? Promise.resolve() : new Promise<void>((r) => live.waiters.push(r))),
      };
    },
    revoke: (id) => revoke(id),
    handle,
    clear() {
      // The proxy is closing: nothing is read on, a revoked grant's answers in their grace included.
      for (const id of [...grants.keys()]) revoke(id, true);
      for (const live of [...retiring]) {
        if (live.grace) clearTimeout(live.grace);
        live.grace = null;
        cut(live);
      }
    },
  };
}
