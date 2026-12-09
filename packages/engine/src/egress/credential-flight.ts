// One request of a credential grant (#392, #394), from its checks to its log line: the limits, the
// key's lookup, the upstream request, the usage tap, the drain of an answer the run left, and the
// end of a revoked grant's requests. `credential-grants.ts` issues the grants and routes to these.
import { request as httpRequest } from "node:http";
import type { ClientRequest, IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";

import { CREDENTIAL_PROXY_DEFAULTS, CREDENTIAL_PROXY_SPECS, isBlockedManagementPath, isProxyRouteAllowed } from "@polvo/base";

import type {
  CredentialGrantsOptions,
  CredentialProxyGrant,
  CredentialProxyUsage,
  CredentialTarget,
} from "./credential-grants.js";
import { hostAllowed, normalizeHost } from "./policy.js";
import type { EgressRefusal } from "./proxy.js";
import { CLIENT_AUTH, HOP, pinnedLookup, reply, type PinnedAddress } from "./upstream.js";
import { createUsageTap, type ProviderUsage, type UsageTap } from "./usage.js";

/**
 * An OpenRouter answer the run left is still read for its `usage.cost` (the provider bills it
 * anyway), up to this many bytes of answer in all; past it the answer is cut, its cost unknown.
 */
export const CREDENTIAL_DRAIN_MAX_BYTES = 32 * 1024 * 1024;
const MINUTE_MS = 60_000;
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
  // The key's org and project are the key's own: a run does not pick another the key can reach.
  "openai-organization",
  "openai-project",
]);
/** A provider's refusal of the key: its own body can name the key (OpenAI quotes the last 4). */
const KEY_REFUSED: Record<number, [type: string, message: string]> = {
  401: ["authentication_error", "the provider refused the saved key"],
  403: ["permission_error", "the provider refused the saved key for this request"],
};

export interface Live {
  id: string;
  hash: Buffer;
  g: CredentialProxyGrant;
  hosts: string[];
  count: number;
  minute: number[];
  active: number;
  spent: number;
  /** An answer's cost could not be read: a spend cap can no longer be kept. */
  unknown: boolean;
  /** Requests in flight. */
  flights: Set<Flight>;
  /** Waiting for `flights` to empty (`settled`). */
  waiters: (() => void)[];
  /** Revoked: what is in flight is cut when this fires. */
  grace: NodeJS.Timeout | null;
}

/** What the upstream check gave: pinned addresses, or null (tests' insecure upstreams). */
type Checked = PinnedAddress[] | null;

/** What a store error's code means for the run (the store's errors carry `code`). */
function storeRefusal(e: unknown): { status: number; type: string; message: string; reason: EgressRefusal } {
  const code = typeof e === "object" && e !== null ? (e as { code?: unknown }).code : undefined;
  if (code === "not_found") return { status: 401, type: "authentication_error", message: "the key is no longer saved", reason: "auth" };
  if (code === "host_not_allowed" || code === "wrong_type")
    return { status: 403, type: "not_allowlisted", message: "the key may not be used for that host", reason: "not_allowlisted" };
  return { status: 502, type: "api_error", message: "the key could not be used", reason: "auth" };
}

export interface FlightContext {
  o: CredentialGrantsOptions;
  timeoutMs: number;
  idleTimeoutMs: number;
  override: URL | null;
  /** The grant is still live (not revoked). */
  isLive(id: string): boolean;
}

/** One request of one grant, from its checks to its log line. */
export class Flight {
  private readonly ctx: FlightContext;
  private readonly started = Date.now();
  private decided = false;
  private host = "";
  private path = "";
  private bytesIn = 0;
  private bytesOut = 0;
  private usage: ProviderUsage | null = null;
  /** Until the provider's connection is up (`timeoutMs`). */
  private timer: NodeJS.Timeout | null = null;
  private upRes: IncomingMessage | null = null;
  private tap: UsageTap | null = null;
  /** The answer reached its end (usage read, if it had any). */
  private answerEnded = false;
  /** The run left; the provider's answer is still read for its cost. */
  private draining = false;
  /** The provider's request is over (ended, cut or failed): a drain would never end. */
  private upClosed = false;
  /** Cut at the idle limit: the provider may have billed what it did. */
  private idleCut = false;
  /** The answer came compressed: its usage cannot be read. */
  private encoded = false;
  private finished = false;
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

  /** The grant was revoked: the run's side ends; the answer is read on for its cost or ended. */
  retire(): void {
    if (!this.res.destroyed) this.res.destroy();
  }

  /** The revoked grant's grace is over: whatever is still read is cut, its cost unknown. */
  cut(): void {
    this.entry.up?.destroy();
    this.res.destroy();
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
    this.live.flights.add(this);
    this.live.count++;
    this.live.minute.push(Date.now());
    this.live.active++;
    // Cleared once the connection is up (`send`); the provider's work is under the idle limit.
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
    // The cap is soft (docs/security.md): an answer's cost is known only at its end. One whose cost
    // could not be read leaves the run's spend unknown, so a capped key stops there.
    if (typeof cap === "number" && this.live.unknown) {
      this.refuse(429, "budget_exceeded", "the run's spend through this key could not be counted", "limit");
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
        // Revoked while the key was looked up: nothing is sent.
        if (this.res.headersSent || this.res.destroyed || !this.ctx.isLive(this.live.id)) return;
        // The key exists only here: set (never appended) on the request, which keeps its own copy.
        headers.authorization = auth.headerValue;
        this.entry.up = this.send(method, path, headers, checked);
        delete headers.authorization;
      });
      if (this.entry.up) this.used();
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

  private used(): void {
    const { g } = this.live;
    try {
      g.onUse?.(this.host);
    } catch {
      // ignore: the audit is the caller's; its failure must not break the run's request
      this.ctx.o.log.warn({ runId: g.runId, credentialId: g.credentialId }, "credential proxy use callback failed");
    }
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
    // The connect limit ends with the connection (after TLS on https): a kept-alive socket is
    // already up. From then on only silence counts, however long the provider works.
    const ready = where.protocol === "https:" ? "secureConnect" : "connect";
    up.on("socket", (socket) => {
      if (!socket.connecting) return this.clearTimer();
      socket.once(ready, () => this.clearTimer());
    });
    up.setTimeout(this.ctx.idleTimeoutMs, () => this.idle());
    up.on("error", () => {
      // The run left: there is no one to answer; `close` below ends the flight.
      if (this.draining) return this.decide(false, "connect");
      if (this.res.headersSent) return this.res.destroy();
      this.refuse(502, "api_error", "the provider could not be reached", "connect");
    });
    // A drained answer ends here, whether it ended, was cut or was revoked.
    up.on("close", () => {
      this.upClosed = true;
      if (this.draining) this.finish();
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
    const metered = CREDENTIAL_PROXY_SPECS[this.live.g.provider].parseUsage;
    this.encoded = metered && encoding !== "identity";
    const tap = metered && !this.encoded ? createUsageTap(String(upRes.headers["content-type"] ?? "")) : null;
    this.upRes = upRes;
    this.tap = tap;
    upRes.on("data", (chunk: Buffer) => {
      this.bytesOut += chunk.length;
      tap?.write(chunk);
      // A drained answer is read only for its cost, and only so far.
      if (this.draining && this.bytesOut > CREDENTIAL_DRAIN_MAX_BYTES) this.entry.up?.destroy();
    });
    upRes.on("end", () => {
      this.answerEnded = true;
      if (tap) this.counted(tap.end());
    });
    upRes.on("error", () => this.res.destroy());
    if (this.draining) {
      // The run left before the headers came: read on for the cost, or stop when there is none.
      if (!tap) return void this.entry.up?.destroy();
      return void upRes.resume();
    }
    const refused = KEY_REFUSED[upRes.statusCode ?? 0];
    if (refused) {
      // The provider's body is read and dropped; the run gets a fixed message.
      upRes.resume();
      return reply(this.res, upRes.statusCode!, ...refused);
    }
    this.res.writeHead(upRes.statusCode ?? 502, out);
    upRes.pipe(this.res);
  }

  private counted(usage: ProviderUsage | null): void {
    if (!usage) return;
    this.usage = usage;
    this.live.spent += usage.costMicrousd;
    this.report(usage);
  }

  private report(usage: Pick<CredentialProxyUsage, "costMicrousd" | "inputTokens" | "outputTokens">): void {
    const { g } = this.live;
    try {
      g.onUsage?.({ runId: g.runId, credentialId: g.credentialId, ...usage });
    } catch {
      // ignore: metering is the caller's; its failure must not break the run's answer
      this.ctx.o.log.warn({ runId: g.runId, credentialId: g.credentialId }, "credential proxy usage callback failed");
    }
  }

  /**
   * The provider billed an answer whose cost was not read: cut at the idle limit, or a success
   * that came compressed, too big to read, or not read to its end (#394). A refusal, or an answer
   * read whole with no usage in it (a model list), costs nothing.
   */
  private costUnknown(): boolean {
    if (!CREDENTIAL_PROXY_SPECS[this.live.g.provider].parseUsage || this.usage !== null) return false;
    if (this.idleCut) return true;
    const status = this.upRes?.statusCode ?? 0;
    if (status < 200 || status > 299) return false;
    return this.encoded || this.tap?.unread === true || !this.answerEnded;
  }

  /** The provider could not be reached in time (DNS, the key's lookup, the connection). */
  private timedOut(): void {
    this.timer = null;
    this.entry.up?.destroy();
    if (this.draining) return;
    this.refuse(504, "api_error", "the provider could not be reached in time", "connect");
  }

  /** The connected provider went silent for `idleTimeoutMs`: before its headers a 504, after them cut. */
  private idle(): void {
    this.idleCut = true;
    this.entry.up?.destroy();
    if (this.draining) return;
    if (!this.res.headersSent) return this.refuse(504, "api_error", "the provider did not answer in time", "connect");
    this.res.destroy();
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * The run left with the whole request sent, on a key whose answers carry their cost: the
   * provider bills the answer anyway, so it is read to its end for that cost (and the flight keeps
   * its place among the key's requests until then). Also when the grant was revoked (for its grace),
   * but not for an answer with nothing to read.
   */
  private canDrain(up: ClientRequest): boolean {
    return (
      CREDENTIAL_PROXY_SPECS[this.live.g.provider].parseUsage === true &&
      up.writableEnded &&
      !this.upClosed &&
      !this.answerEnded &&
      (this.upRes === null || (this.tap !== null && !this.upRes.destroyed))
    );
  }

  private closed(): void {
    const up = this.entry.up;
    if (!this.res.writableFinished && up && !up.destroyed) {
      if (this.canDrain(up)) {
        this.draining = true;
        if (this.upRes) {
          this.upRes.unpipe(this.res);
          this.upRes.resume();
        }
        // The connect limit (if still running) and the idle limit both still hold.
        return;
      }
      // The run left (or was revoked) mid-answer: nothing more is sent upstream.
      up.destroy();
    }
    this.finish();
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.clearTimer();
    if (this.live.flights.delete(this)) this.live.active--;
    const { g } = this.live;
    // An answer that had a cost to read but was not read: the cost is unknown, not 0.
    const lost = this.costUnknown();
    if (lost) {
      this.live.unknown = true;
      this.report({ costMicrousd: null, inputTokens: 0, outputTokens: 0 });
    }
    if (this.live.flights.size === 0) settle(this.live);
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
        costMicrousd: lost ? null : (this.usage?.costMicrousd ?? 0),
        ...(this.draining ? { drained: true } : {}),
      },
      "credential proxy request",
    );
  }
}

/** Nothing is in flight: whoever waits is told, and a revoked grant's grace ends. */
export function settle(live: Live): void {
  if (live.grace) clearTimeout(live.grace);
  live.grace = null;
  for (const w of live.waiters.splice(0)) w();
}
