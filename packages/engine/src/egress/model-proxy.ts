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
import { lookup } from "node:dns/promises";
import { createServer, request as httpRequest } from "node:http";
import type { IncomingMessage, IncomingHttpHeaders, OutgoingHttpHeaders, Server, ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type AddressInfo, type LookupFunction } from "node:net";

import type { Logger, UpstreamAuth } from "@polvo/kernel";

import { checkAddress } from "./address.js";
import type { Resolver } from "./proxy.js";

export const DEFAULT_MODEL_PROXY_PORT = 4423;
export const MODEL_PROXY_MAX_BODY = 32 * 1024 * 1024;

const HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);
/** Client headers that could carry a credential: never forwarded. */
const CLIENT_AUTH = new Set(["authorization", "x-api-key", "cookie", "anthropic-api-key"]);

export interface ModelProxy {
  /** `http://127.0.0.1:<port>` once started. */
  url(): string;
  start(): Promise<string>;
  close(): Promise<void>;
  /** A new per-run token for `auth`. Revoke it when the run's network closes. */
  grant(auth: UpstreamAuth, label?: string): string;
  revoke(token: string): void;
  /** Live grants, for tests and diagnostics. */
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
}

interface Grant {
  auth: UpstreamAuth;
  label: string;
  key: Buffer;
}

function tokenOf(h: IncomingHttpHeaders): string | null {
  const bearer = /^Bearer\s+(\S+)$/i.exec(String(h.authorization ?? ""));
  if (bearer) return bearer[1]!;
  const key = h["x-api-key"];
  return typeof key === "string" && key ? key : null;
}

function reply(res: ServerResponse, status: number, type: string, message: string): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ type: "error", error: { type, message } }));
}

/** An upstream address the proxy checked and may connect to. */
export interface PinnedAddress {
  address: string;
  family: number;
}

/**
 * The `lookup` a forwarded request gets: it answers only from `pinned` (every address checked),
 * never a second answer of the resolver. With `all`, every pinned address, so the client still
 * falls back across addresses and IP families (`autoSelectFamily`); otherwise the first of the
 * requested family, if any, else the first.
 */
export function pinnedLookup(pinned: readonly PinnedAddress[]): LookupFunction {
  return (_name, opts, cb) => {
    if (opts.all) return cb(null, pinned.map((a) => ({ ...a })));
    const want = opts.family === "IPv4" ? 4 : opts.family === "IPv6" ? 6 : opts.family;
    const one = (want ? pinned.find((a) => a.family === want) : undefined) ?? pinned[0]!;
    cb(null, one.address, one.family);
  };
}

/** Strips the brackets of an IPv6 literal in a URL's hostname. */
const bare = (hostname: string) => hostname.replace(/^\[(.*)\]$/, "$1");

export function createModelProxy(o: ModelProxyOptions): ModelProxy {
  const host = o.host ?? "127.0.0.1";
  const resolve: Resolver = o.resolve ?? ((name) => lookup(name, { all: true, verbatim: true }));
  const addressAllowed = o.addressAllowed ?? ((ip: string) => checkAddress(ip).ok);

  /**
   * The addresses to connect to for `target`, every one checked; or why not. All of them, so the
   * client still falls back across addresses and IP families. Insecure (tests): none, and the
   * request resolves as usual.
   */
  async function upstreamAddress(target: URL): Promise<PinnedAddress[] | { refused: string; message: string } | null> {
    if (o.insecureUpstreams) return null;
    if (target.protocol !== "https:") return { refused: "not_https", message: "the model API's address is not allowed" };
    const name = bare(target.hostname);
    let found: PinnedAddress[];
    if (isIP(name)) found = [{ address: name, family: isIP(name) }];
    else {
      try {
        found = await resolve(name);
      } catch {
        // ignore: a name that does not resolve is refused below
        found = [];
      }
    }
    if (found.length === 0) return { refused: "dns", message: "the model API's address could not be resolved" };
    if (found.some((a) => !addressAllowed(a.address))) return { refused: "private_address", message: "the model API's address is not allowed" };
    return found;
  }
  const maxBody = o.maxBodyBytes ?? MODEL_PROXY_MAX_BODY;
  const grants = new Map<string, Grant>();
  let server: Server | null = null;
  let bound = "";

  function find(token: string | null): Grant | null {
    if (!token) return null;
    const g = grants.get(token);
    if (!g) return null;
    const given = Buffer.from(token);
    return given.length === g.key.length && timingSafeEqual(given, g.key) ? g : null;
  }

  function handle(req: IncomingMessage, res: ServerResponse): void {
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
    size: () => grants.size,
  };
}
