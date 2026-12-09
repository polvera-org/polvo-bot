// S-01: the model API proxy (design §6.3). A run's CLI talks to 127.0.0.1 with a per-run token;
// the proxy swaps it for the real credential host-side, so the Claude token (OAuth or API key) is
// never in the child's env, where an agent's `env` or /proc read would find it.
//
// - Accepts only `Authorization: Bearer <runToken>` or `x-api-key: <runToken>` of a live grant.
// - Forwards only the grant's routes ("POST /v1/messages"); the query string rides along.
// - Drops every client credential header and adds the grant's headers (`anthropic-beta` values
//   are merged, so the OAuth beta joins the CLI's own).
// - Streams both ways, caps request bodies, and logs no body, header value or token.
// - Forwards only to an https upstream whose name resolves (once) to public addresses only, and
//   connects only to the addresses it checked: a grant can never point the key at a private network.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import type { IncomingMessage, OutgoingHttpHeaders, Server, ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import type { AddressInfo, LookupFunction } from "node:net";

import type { Logger, UpstreamAuth } from "@polvo/kernel";

import {
  createCredentialGrants,
  type CredentialProxyGrant,
  type IssuedCredentialGrant,
} from "./credential-grants.js";
import type { EgressDecision, Resolver } from "./proxy.js";
import {
  CLIENT_AUTH,
  HOP,
  createUpstreamCheck,
  pinnedLookup,
  reply,
  tokenOf,
  type PinnedAddress,
} from "./upstream.js";

export { pinnedLookup, type PinnedAddress } from "./upstream.js";
export {
  CREDENTIAL_GRANT_MAX_LIFETIME_MS,
  CREDENTIAL_REVOKE_GRACE_MS,
  CREDENTIAL_UPSTREAM_TIMEOUT_MS,
  parseCredentialTarget,
  type CredentialProxyAuth,
  type CredentialProxyGrant,
  type CredentialProxyUsage,
  type CredentialTarget,
  type IssuedCredentialGrant,
} from "./credential-grants.js";

export const DEFAULT_MODEL_PROXY_PORT = 4423;
export const MODEL_PROXY_MAX_BODY = 32 * 1024 * 1024;

export interface ModelProxy {
  /** `http://127.0.0.1:<port>` once started. */
  url(): string;
  start(): Promise<string>;
  close(): Promise<void>;
  /** A new per-run token for `auth`. Revoke it when the run's network closes. */
  grant(auth: UpstreamAuth, label?: string): string;
  revoke(token: string): void;
  /**
   * A saved key a run may use under `/cred/<id>/` (#392) without holding it. Needs the proxy
   * listening (the base URL names its port). Revoke it when the run ends.
   */
  grantCredential(grant: CredentialProxyGrant): IssuedCredentialGrant;
  /**
   * Ends a credential grant: its token at once, the run's side of its requests in flight too; an
   * answer already asked for is still read for its cost, for a grace (`IssuedCredentialGrant.settled`).
   */
  revokeCredential(id: string): void;
  /** Live root grants, for tests and diagnostics. */
  size(): number;
}

export interface ModelProxyOptions {
  host?: string;
  port: number;
  log: Logger;
  maxBodyBytes?: number;
  /** Default: the system resolver, all addresses. */
  resolve?: Resolver;
  /** Default: public unicast only (`checkAddress`). */
  addressAllowed?: (ip: string) => boolean;
  /** Tests only: forward to plain-http and private upstreams (a loopback fake). Never in the engine. */
  insecureUpstreams?: boolean;
  /**
   * Tests only, with `insecureUpstreams`: credential requests go to this base (a loopback fake)
   * instead of `https://<host>`; the `host` header still names the provider host.
   */
  credentialUpstreamUrl?: string;
  /** Credential requests: DNS, the key's lookup and the connection within this. Default 30 s. */
  upstreamTimeoutMs?: number;
  /** Credential requests: the connected provider's longest silence. Default 5 min. */
  credentialIdleTimeoutMs?: number;
  /** A revoked credential grant's answers are read for their cost this long at most. Default 30 s. */
  credentialRevokeGraceMs?: number;
  /** Tests only: a credential grant nobody revoked stops after this. Default 24 h. */
  credentialGrantLifetimeMs?: number;
  /** One decision per credential request, allowed or refused. Never receives a token. */
  onEgressDecision?: (d: EgressDecision) => void;
}

interface Grant {
  auth: UpstreamAuth;
  label: string;
  key: Buffer;
}

export function createModelProxy(o: ModelProxyOptions): ModelProxy {
  const host = o.host ?? "127.0.0.1";
  const upstreamAddress = createUpstreamCheck(o);
  const maxBody = o.maxBodyBytes ?? MODEL_PROXY_MAX_BODY;
  const grants = new Map<string, Grant>();
  let server: Server | null = null;
  let bound = "";
  if (o.credentialUpstreamUrl && !o.insecureUpstreams)
    throw new Error("model proxy: credentialUpstreamUrl is for tests with insecureUpstreams only");
  const credentials = createCredentialGrants({
    log: o.log,
    maxBody,
    upstreamCheck: upstreamAddress,
    proxyUrl: () => bound,
    ...(o.upstreamTimeoutMs !== undefined ? { timeoutMs: o.upstreamTimeoutMs } : {}),
    ...(o.credentialIdleTimeoutMs !== undefined ? { idleTimeoutMs: o.credentialIdleTimeoutMs } : {}),
    ...(o.credentialRevokeGraceMs !== undefined ? { revokeGraceMs: o.credentialRevokeGraceMs } : {}),
    ...(o.credentialGrantLifetimeMs !== undefined ? { grantLifetimeMs: o.credentialGrantLifetimeMs } : {}),
    ...(o.credentialUpstreamUrl ? { upstreamUrl: o.credentialUpstreamUrl } : {}),
    ...(o.onEgressDecision ? { onDecision: o.onEgressDecision } : {}),
  });

  function find(token: string | null): Grant | null {
    if (!token) return null;
    const g = grants.get(token);
    if (!g) return null;
    const given = Buffer.from(token);
    return given.length === g.key.length && timingSafeEqual(given, g.key) ? g : null;
  }

  function handle(req: IncomingMessage, res: ServerResponse): void {
    // `/cred/...` is a credential grant's alone, and so is any absolute-form target (refused there):
    // neither ever reaches a root grant.
    if (/^\/cred(?:[/?]|$)|^https?:\/\//i.test(req.url ?? "")) return credentials.handle(req, res);
    // A refused request's body is read and dropped, so the client sees the answer, not a reset.
    const refuse = (status: number, type: string, message: string) => {
      req.resume();
      reply(res, status, type, message);
    };
    const g = find(tokenOf(req.headers));
    if (!g) return refuse(401, "authentication_error", "unknown or expired run token");
    const u = new URL(req.url ?? "/", "http://proxy.invalid");
    const route = `${req.method ?? "GET"} ${u.pathname}`;
    if (!g.auth.routes.includes(route)) {
      o.log.warn({ run: g.label, route }, "model proxy refused a route");
      return refuse(403, "permission_error", "route not allowed");
    }
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > maxBody) return refuse(413, "request_too_large", "request body too large");

    const base = new URL(g.auth.baseUrl);
    const target = new URL(base.toString());
    target.pathname = `${base.pathname.replace(/\/$/, "")}${u.pathname}`;
    target.search = u.search;

    const headers: OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const key = k.toLowerCase();
      if (v === undefined || HOP.has(key) || CLIENT_AUTH.has(key)) continue;
      headers[key] = v;
    }
    for (const [k, v] of Object.entries(g.auth.headers)) {
      const key = k.toLowerCase();
      if (key === "anthropic-beta" && typeof headers[key] === "string") {
        const merged = new Set(
          `${String(headers[key])},${v}`.split(",").map((s) => s.trim()).filter(Boolean),
        );
        headers[key] = [...merged].join(",");
      } else headers[key] = v;
    }

    void upstreamAddress(target).then((checked) => {
      if (checked && "refused" in checked) {
        o.log.warn({ run: g.label, host: target.hostname, reason: checked.refused }, "model proxy refused an upstream");
        return refuse(502, "api_error", checked.message);
      }
      forward(req, res, target, headers, checked);
    });
  }

  function forward(
    req: IncomingMessage,
    res: ServerResponse,
    target: URL,
    headers: OutgoingHttpHeaders,
    pinned: PinnedAddress[] | null,
  ): void {
    // The client left while the name was being resolved: nothing to forward.
    if (res.destroyed) return;
    // Connect only to the addresses checked above, never a second answer of the resolver. TLS still
    // checks the certificate against the host name.
    const lookupPinned: LookupFunction | undefined = pinned ? pinnedLookup(pinned) : undefined;
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const up = send(target, { method: req.method, headers, ...(lookupPinned ? { lookup: lookupPinned } : {}) }, (upRes) => {
      const out: OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(upRes.headers))
        if (v !== undefined && !HOP.has(k.toLowerCase()) && k.toLowerCase() !== "set-cookie")
          out[k] = v;
      res.writeHead(upRes.statusCode ?? 502, out);
      upRes.pipe(res);
      upRes.on("error", () => res.destroy());
    });
    up.on("error", () => reply(res, 502, "api_error", "the model API could not be reached"));
    let seen = 0;
    req.on("data", (chunk: Buffer) => {
      seen += chunk.length;
      if (seen > maxBody) {
        up.destroy();
        req.unpipe(up);
        reply(res, 413, "request_too_large", "request body too large");
        req.resume();
      }
    });
    req.pipe(up);
    res.on("close", () => {
      if (!res.writableFinished) up.destroy();
    });
  }

  return {
    url: () => bound,
    async start() {
      if (server) return bound;
      const s = createServer(handle);
      s.on("clientError", (_e, socket) => socket.destroy());
      await new Promise<void>((resolve, reject) => {
        s.once("error", reject);
        s.listen(o.port, host, () => resolve());
      });
      server = s;
      bound = `http://${host}:${(s.address() as AddressInfo).port}`;
      return bound;
    },
    async close() {
      const s = server;
      server = null;
      grants.clear();
      credentials.clear();
      if (!s) return;
      s.closeAllConnections?.();
      await new Promise<void>((r) => s.close(() => r()));
    },
    grant(auth, label = "") {
      const token = `polvo-run-${randomBytes(32).toString("hex")}`;
      grants.set(token, { auth, label, key: Buffer.from(token) });
      return token;
    },
    revoke(token) {
      grants.delete(token);
    },
    grantCredential: (g) => credentials.grant(g),
    revokeCredential: (id) => credentials.revoke(id),
    size: () => grants.size,
  };
}
