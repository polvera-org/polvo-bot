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
// header value, a body or a token. OpenRouter answers are tapped for `usage.cost` as they stream.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { request as httpRequest } from "node:http";
import type { ClientRequest, IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

import {
  CREDENTIAL_PROXY_DEFAULTS,
  CREDENTIAL_PROXY_SPECS,
  isBlockedManagementPath,
  isProxyRouteAllowed,
  matchCredentialProxyProvider,
  type CredentialProxyProvider,
} from "@polvo/base";
import type { Logger } from "@polvo/kernel";

import { hostAllowed, normalizeHost, normalizeHostPattern } from "./policy.js";
import type { EgressDecision, EgressRefusal } from "./proxy.js";
import {
  CLIENT_AUTH,
  HOP,
  pinnedLookup,
  reply,
  tokenOf,
  type PinnedAddress,
  type UpstreamCheck,
} from "./upstream.js";
import { createUsageTap, type ProviderUsage } from "./usage.js";

export interface CredentialProxyAuth {
  headerName: "authorization";
  headerValue: string;
}

export interface CredentialProxyUsage {
  runId: string;
  credentialId: string;
  costMicrousd: number;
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
  /** Called once upstream reports usage (OpenRouter JSON or terminal SSE chunk). */
  onUsage?: (u: CredentialProxyUsage) => void;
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
  revoke(): void;
}

/** Answer headers wait at most this long (DNS, connect and the provider's first byte). */
export const CREDENTIAL_UPSTREAM_TIMEOUT_MS = 30_000;
const MINUTE_MS = 60_000;
const GRANT_ID = /^[0-9a-f]{16}$/;
/** Client headers a credential request never forwards, beyond the hop-by-hop ones. */
const DROPPED = new Set([
  ...CLIENT_AUTH,
  "proxy-authorization",
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-real-ip",
]);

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

interface Live {
  id: string;
  hash: Buffer;
  g: CredentialProxyGrant;
  hosts: string[];
  count: number;
  minute: number[];
  active: number;
  spent: number;
  /** Requests in flight: revoking ends both sides. */
  flights: Set<{ res: ServerResponse; up: ClientRequest | null }>;
}

/** What the upstream check gave: pinned addresses, or null (tests' insecure upstreams). */
type Checked = PinnedAddress[] | null;

const digest = (token: string) => createHash("sha256").update(token, "utf8").digest();

/** What a store error's code means for the run (the store's errors carry `code`). */
function storeRefusal(e: unknown): { status: number; type: string; message: string; reason: EgressRefusal } {
  const code = typeof e === "object" && e !== null ? (e as { code?: unknown }).code : undefined;
  if (code === "not_found") return { status: 401, type: "authentication_error", message: "the key is no longer saved", reason: "auth" };
  if (code === "host_not_allowed" || code === "wrong_type")
    return { status: 403, type: "not_allowlisted", message: "the key may not be used for that host", reason: "not_allowlisted" };
  return { status: 502, type: "api_error", message: "the key could not be used", reason: "auth" };
}

export interface CredentialGrantsOptions {
  log: Logger;
  maxBody: number;
  upstreamCheck: UpstreamCheck;
  /** `http://127.0.0.1:<port>` of the listening proxy. */
  proxyUrl: () => string;
  timeoutMs?: number;
  /** Tests only (with insecure upstreams): send every credential request here, not to https://<host>. */
  upstreamUrl?: string;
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

interface FlightContext {
  o: CredentialGrantsOptions;
  timeoutMs: number;
  override: URL | null;
  /** The grant is still live (not revoked). */
  isLive(id: string): boolean;
}

/** One request of one grant, from its checks to its log line. */
class Flight {
  private readonly ctx: FlightContext;
  private readonly started = Date.now();
  private decided = false;
  private host = "";
  private path = "";
  private bytesIn = 0;
  private bytesOut = 0;
  private usage: ProviderUsage | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly entry: { res: ServerResponse; up: ClientRequest | null };
  private readonly live: Live;
  private readonly req: IncomingMessage;
  private readonly res: ServerResponse;

  constructor(ctx: FlightContext, live: Live, req: IncomingMessage, res: ServerResponse) {
    this.ctx = ctx;
    this.live = live;
    this.req = req;
    this.res = res;
    this.entry = { res, up: null };
    res.on("close", () => this.closed());
  }

  private decide(allowed: boolean, reason?: EgressRefusal, address?: string): void {
    if (this.decided) return;
    this.decided = true;
    this.ctx.o.onDecision?.({
      runId: this.live.g.runId,
      host: this.host,
      port: 443,
      allowed,
      ...(reason ? { reason } : {}),
      ...(address ? { address } : {}),
    });
  }

  private refuse(status: number, type: string, message: string, reason: EgressRefusal, extra?: Record<string, string>): void {
    this.req.resume();
    this.decide(false, reason);
    reply(this.res, status, type, message, extra);
  }

  start(target: CredentialTarget): void {
    if (!target.ok) return this.refuse(400, "invalid_request_error", "the request path is not allowed", "bad_target");
    const { g } = this.live;
    const spec = CREDENTIAL_PROXY_SPECS[g.provider];
    this.host = target.host ?? normalizeHost(g.primaryHost)!;
    this.path = target.path;
    // `grant` took only hosts inside the provider's, so this is the provider's list too.
    if (!hostAllowed(this.host, this.live.hosts))
      return this.refuse(403, "not_allowlisted", "the key may not be used for that host", "not_allowlisted");
    const method = this.req.method ?? "GET";
    const upstreamPath = `${spec.upstreamPrefix}${target.path}`;
    if (!isProxyRouteAllowed(g.provider, method, target.path, g.allowedRoutes) || isBlockedManagementPath(g.provider, upstreamPath)) {
      this.ctx.o.log.warn({ runId: g.runId, credentialId: g.credentialId, method, path: target.path }, "credential proxy refused a route");
      return this.refuse(403, "permission_error", "route not allowed", "not_allowlisted");
    }
    if (Number(this.req.headers["content-length"] ?? 0) > this.ctx.o.maxBody)
      return this.refuse(413, "request_too_large", "request body too large", "limit");
    if (!this.withinLimits()) return;
    this.live.flights.add(this.entry);
    this.live.count++;
    this.live.minute.push(Date.now());
    this.live.active++;
    this.timer = setTimeout(() => this.timedOut(), this.ctx.timeoutMs);
    // Nothing in `connect` should throw; if it does, the run gets a 502, never a crashed engine.
    this.connect(method, `${upstreamPath}${target.query}`).catch(() => {
      // ignore: answered as a 502; not logged, since it could carry what a key's callback saw
      this.entry.up?.destroy();
      this.refuse(502, "api_error", "the provider could not be reached", "connect");
    });
  }

  private withinLimits(): boolean {
    const { g } = this.live;
    const now = Date.now();
    this.live.minute = this.live.minute.filter((t) => t > now - MINUTE_MS);
    const cap = g.maxRunSpendMicrousd;
    if (g.isBudgetCapped?.() || (typeof cap === "number" && this.live.spent >= cap)) {
      this.refuse(429, "budget_exceeded", "the run's spend limit for this key is reached", "limit");
      return false;
    }
    if (this.live.count >= (g.maxRequestsPerRun ?? CREDENTIAL_PROXY_DEFAULTS.maxRequestsPerRun)) {
      this.refuse(429, "rate_limit_error", "the run's request limit for this key is reached", "limit");
      return false;
    }
    if (this.live.minute.length >= (g.maxRequestsPerMinute ?? CREDENTIAL_PROXY_DEFAULTS.maxRequestsPerMinute)) {
      const wait = Math.max(1, Math.ceil((this.live.minute[0]! + MINUTE_MS - now) / 1000));
      this.refuse(429, "rate_limit_error", "too many requests a minute for this key", "limit", { "retry-after": String(wait) });
      return false;
    }
    if (this.live.active >= (g.maxConcurrent ?? CREDENTIAL_PROXY_DEFAULTS.maxConcurrentPerRun)) {
      this.refuse(429, "rate_limit_error", "too many requests at once for this key", "limit");
      return false;
    }
    return true;
  }

  private async connect(method: string, path: string): Promise<void> {
    const checked = await this.ctx.o.upstreamCheck(new URL(`https://${this.host}/`));
    // Timed out, revoked, or the run left while the name was resolved: nothing to forward.
    if (this.res.headersSent || this.res.destroyed || !this.ctx.isLive(this.live.id)) return;
    if (checked && "refused" in checked) {
      this.ctx.o.log.warn({ runId: this.live.g.runId, host: this.host, reason: checked.refused }, "credential proxy refused an upstream");
      return this.refuse(502, "api_error", checked.message, checked.refused === "dns" ? "dns" : "private_address");
    }
    const headers = this.headers();
    try {
      await this.live.g.withAuth(this.host, (auth) => {
        if (this.res.headersSent || this.res.destroyed) return;
        // The key exists only here: set (never appended) on the request, which keeps its own copy.
        headers.authorization = auth.headerValue;
        this.entry.up = this.send(method, path, headers, checked);
        delete headers.authorization;
      });
    } catch (e) {
      this.entry.up?.destroy();
      this.entry.up = null;
      // The error may name what the callback saw: only its code is kept.
      const r = storeRefusal(e);
      this.ctx.o.log.warn({ runId: this.live.g.runId, credentialId: this.live.g.credentialId, status: r.status }, "credential proxy could not use the key");
      return this.refuse(r.status, r.type, r.message, r.reason);
    }
    if (this.res.headersSent || this.res.destroyed) return void this.entry.up?.destroy();
    if (!this.entry.up) return this.refuse(502, "api_error", "the key could not be used", "auth");
    this.pipeBody(this.entry.up);
  }

  private headers(): OutgoingHttpHeaders {
    const out: OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(this.req.headers)) {
      const key = k.toLowerCase();
      if (v === undefined || HOP.has(key) || DROPPED.has(key)) continue;
      out[key] = v;
    }
    out.host = this.host;
    // Uncompressed, so usage is read as it streams and nothing is ever inflated here.
    if (CREDENTIAL_PROXY_SPECS[this.live.g.provider].parseUsage) out["accept-encoding"] = "identity";
    return out;
  }

  private send(method: string, path: string, headers: OutgoingHttpHeaders, pinned: Checked): ClientRequest {
    const { override } = this.ctx;
    const where = override
      ? { protocol: override.protocol, hostname: override.hostname, port: override.port, path: `${override.pathname.replace(/\/$/, "")}${path}` }
      : { protocol: "https:", hostname: this.host, port: 443, path, servername: this.host };
    const lookup = Array.isArray(pinned) ? { lookup: pinnedLookup(pinned) } : {};
    const send = where.protocol === "https:" ? httpsRequest : httpRequest;
    const up = send({ ...where, method, headers, ...lookup }, (upRes) => this.answered(upRes, pinned));
    up.on("error", () => {
      if (this.res.headersSent) return this.res.destroy();
      this.refuse(502, "api_error", "the provider could not be reached", "connect");
    });
    return up;
  }

  private pipeBody(up: ClientRequest): void {
    this.req.on("data", (chunk: Buffer) => {
      this.bytesIn += chunk.length;
      if (this.bytesIn > this.ctx.o.maxBody) {
        up.destroy();
        this.req.unpipe(up);
        this.refuse(413, "request_too_large", "request body too large", "limit");
      }
    });
    this.req.pipe(up);
  }

  private answered(upRes: IncomingMessage, pinned: Checked): void {
    this.clearTimer();
    this.decide(true, undefined, Array.isArray(pinned) ? pinned[0]?.address : undefined);
    const out: OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(upRes.headers))
      if (v !== undefined && !HOP.has(k.toLowerCase()) && k.toLowerCase() !== "set-cookie") out[k] = v;
    const encoding = String(upRes.headers["content-encoding"] ?? "identity").toLowerCase();
    const tap =
      CREDENTIAL_PROXY_SPECS[this.live.g.provider].parseUsage && encoding === "identity"
        ? createUsageTap(String(upRes.headers["content-type"] ?? ""))
        : null;
    this.res.writeHead(upRes.statusCode ?? 502, out);
    upRes.on("data", (chunk: Buffer) => {
      this.bytesOut += chunk.length;
      tap?.write(chunk);
    });
    upRes.on("end", () => {
      if (tap) this.counted(tap.end());
    });
    upRes.on("error", () => this.res.destroy());
    upRes.pipe(this.res);
  }

  private counted(usage: ProviderUsage | null): void {
    if (!usage) return;
    this.usage = usage;
    this.live.spent += usage.costMicrousd;
    const { g } = this.live;
    try {
      g.onUsage?.({ runId: g.runId, credentialId: g.credentialId, ...usage });
    } catch {
      // ignore: metering is the caller's; its failure must not break the run's answer
      this.ctx.o.log.warn({ runId: g.runId, credentialId: g.credentialId }, "credential proxy usage callback failed");
    }
  }

  private timedOut(): void {
    this.timer = null;
    this.entry.up?.destroy();
    this.refuse(504, "api_error", "the provider did not answer in time", "connect");
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private closed(): void {
    this.clearTimer();
    // The run left (or was revoked) mid-answer: nothing more is sent upstream.
    if (!this.res.writableFinished) this.entry.up?.destroy();
    if (this.live.flights.delete(this.entry)) this.live.active--;
    const { g } = this.live;
    this.ctx.o.log.info(
      {
        runId: g.runId,
        credentialId: g.credentialId,
        provider: g.provider,
        method: this.req.method ?? "GET",
        host: this.host,
        path: this.path,
        status: this.res.statusCode,
        latencyMs: Date.now() - this.started,
        bytesIn: this.bytesIn,
        bytesOut: this.bytesOut,
        costMicrousd: this.usage?.costMicrousd ?? 0,
      },
      "credential proxy request",
    );
  }
}

export function createCredentialGrants(o: CredentialGrantsOptions): CredentialGrants {
  const grants = new Map<string, Live>();
  const timeoutMs = o.timeoutMs ?? CREDENTIAL_UPSTREAM_TIMEOUT_MS;
  const override = o.upstreamUrl ? new URL(o.upstreamUrl) : null;
  const ctx: FlightContext = { o, timeoutMs, override, isLive: (id) => grants.has(id) };

  function find(id: string | null, token: string | null): Live | null {
    if (!id || !token || !GRANT_ID.test(id)) return null;
    const live = grants.get(id);
    return live && timingSafeEqual(digest(token), live.hash) ? live : null;
  }

  function revoke(id: string): void {
    const live = grants.get(id);
    if (!live) return;
    grants.delete(id);
    for (const f of live.flights) {
      f.up?.destroy();
      f.res.destroy();
    }
    live.flights.clear();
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
      const token = `polvo-cred-${randomBytes(32).toString("hex")}`;
      grants.set(id, { id, hash: digest(token), g, hosts, count: 0, minute: [], active: 0, spent: 0, flights: new Set() });
      return { id, token, baseUrl: `${base}/cred/${id}/v1`, revoke: () => revoke(id) };
    },
    revoke,
    handle,
    clear() {
      for (const id of [...grants.keys()]) revoke(id);
    },
  };
}
