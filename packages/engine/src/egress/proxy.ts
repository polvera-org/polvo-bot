// The egress proxy (architecture 7.4, wall 3): a CONNECT-only forward proxy on loopback. A harness
// reaches the internet only through it, with `HTTPS_PROXY=http://polvo:<egress token>@127.0.0.1:4422`
// (kernel `buildHarnessEnv({ proxyUrl })`). Per CONNECT:
//
//   1. Proxy-Authorization carries a live egress token, else 407.
//   2. The target is host:port with an allowed port (443 by default), else 403.
//   3. The name passes the run's policy (./policy.ts), else 403.
//   4. The name is resolved ONCE. Every resolved address must be public (./address.ts), else 403.
//   5. The tunnel connects to the first resolved address, by IP. Nothing is resolved again, so a
//      DNS answer that changes between check and connect (rebinding) cannot reach a private host.
//
// A target that is one of the run's trusted hosts (#761, `policy.trusted`, host and port exactly)
// skips the port rule (2) and the name rule (3). In step 4 each address must be public, or the
// target must be a listed private-network IP literal itself (./policy.ts `coversAddress`): a
// listed name reaches its public answers only. Loopback and link-local stay refused. Unlisted targets go through 1-5 unchanged.
//
// Plain HTTP requests are refused (405): everything goes through TLS tunnels it does not open.
// Revoking a token closes that run's tunnels.
//
// `listenUnix` adds a unix socket with the same rules, for sandbox steps: they run in a network
// namespace of their own, where 127.0.0.1:4422 is a relay to that socket (sandbox/netns.ts).
import { createHash, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import { chmod, lstat, unlink } from "node:fs/promises";
import { connect, createServer as createNetServer, isIP } from "node:net";
import type { AddressInfo, Socket } from "node:net";

import type { Disposable, Logger } from "@polvo/kernel";

import { checkAddress } from "./address.js";
import { checkHost, coversAddress, normalizeHost, trustedEntry } from "./policy.js";
import type { EgressPolicy } from "./policy.js";

export type EgressRefusal =
  | "auth"
  | "method"
  | "bad_target"
  | "port"
  | "local_name"
  | "not_allowlisted"
  | "dns"
  | "private_address"
  | "limit"
  | "connect";

export interface EgressDecision {
  runId: string | null;
  host: string;
  port: number;
  allowed: boolean;
  reason?: EgressRefusal;
  /** The address connected to (or refused). */
  address?: string;
}

export type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;

export interface EgressProxyOptions {
  /** Default 127.0.0.1. Never bind anything but loopback outside a test. */
  host?: string;
  /** Default 0 (a free port). Production uses 4422. */
  port?: number;
  /** Ports a tunnel may open. Default [443]. */
  ports?: readonly number[];
  /** Default: the system resolver, all addresses, in its order. */
  resolve?: Resolver;
  /**
   * Default: public unicast only. Tests swap it to reach a loopback fixture; nothing else should.
   * A trusted-host target is judged without it (public, or covered by its entry).
   */
  addressAllowed?: (ip: string) => boolean;
  /** Opens the upstream socket to the checked address. Default `net.connect`; tests only. */
  dial?: (address: string, port: number) => Socket;
  connectTimeoutMs?: number;
  dnsTimeoutMs?: number;
  /** Open tunnels per run token. Default 64. */
  maxTunnelsPerRun?: number;
  /** Called for every CONNECT, allowed or not. Never receives the token. */
  onDecision?: (d: EgressDecision) => void;
  log?: Logger;
}

export interface EgressProxy {
  listen(): Promise<{ host: string; port: number }>;
  /**
   * Also accept on a unix socket at `file` (mode 0666; the folder it is in decides who reaches
   * it). A stale socket there is replaced; anything else there is an error.
   */
  listenUnix(file: string): Promise<void>;
  /** The unix socket's path once `listenUnix` resolved, else null. */
  socketPath(): string | null;
  /** Lets `token` open tunnels under `policy` until the disposer or `revoke` runs. */
  grant(token: string, policy: EgressPolicy): Disposable;
  /** Ends the grant and closes the run's open tunnels. */
  revoke(token: string): void;
  /** `http://polvo:<token>@host:port`, for `buildHarnessEnv({ proxyUrl })`. Contains the token. */
  proxyUrl(token: string): string;
  /** Open tunnels, for tests and the health view. */
  tunnels(): number;
  close(): Promise<void>;
}

const MIN_TOKEN_LENGTH = 32;
const digest = (token: string) => createHash("sha256").update(token, "utf8").digest();

interface Grant {
  policy: EgressPolicy;
  hash: Buffer;
  /** Client side of each tunnel; the count is what `maxTunnelsPerRun` limits. */
  clients: Set<Socket>;
  upstreams: Set<Socket>;
}

/** The token from `Proxy-Authorization: Basic base64(user:token)` or `Bearer token`. */
function tokenOf(req: IncomingMessage): string | null {
  const h = req.headers["proxy-authorization"];
  if (typeof h !== "string") return null;
  const m = /^\s*(Basic|Bearer)\s+(\S+)\s*$/i.exec(h);
  if (!m) return null;
  if (m[1]!.toLowerCase() === "bearer") return m[2]!;
  const decoded = Buffer.from(m[2]!, "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  return colon === -1 ? null : decoded.slice(colon + 1);
}

/** "host:port" or "[v6]:port". */
function parseTarget(target: string | undefined): { host: string; port: number } | null {
  if (!target) return null;
  const m = /^(?:\[([^\]]+)\]|([^:[\]]+)):(\d{1,5})$/.exec(target);
  if (!m) return null;
  const host = normalizeHost(m[1] ?? m[2] ?? "");
  const port = Number(m[3]);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

function reply(socket: Socket, status: string, reason: string, extra: string[] = []): void {
  if (socket.destroyed) return;
  const body = `${reason}\n`;
  socket.end(
    [
      `HTTP/1.1 ${status}`,
      `X-Polvo-Egress: ${reason}`,
      "Content-Type: text/plain",
      `Content-Length: ${Buffer.byteLength(body)}`,
      "Connection: close",
      ...extra,
      "",
      body,
    ].join("\r\n"),
  );
}

const STATUS: Record<EgressRefusal, string> = {
  auth: "407 Proxy Authentication Required",
  method: "405 Method Not Allowed",
  bad_target: "400 Bad Request",
  port: "403 Forbidden",
  local_name: "403 Forbidden",
  not_allowlisted: "403 Forbidden",
  dns: "502 Bad Gateway",
  private_address: "403 Forbidden",
  limit: "429 Too Many Requests",
  connect: "502 Bad Gateway",
};

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

export function createEgressProxy(o: EgressProxyOptions = {}): EgressProxy {
  const bindHost = o.host ?? "127.0.0.1";
  const ports = new Set(o.ports ?? [443]);
  const resolve: Resolver = o.resolve ?? ((host) => lookup(host, { all: true, verbatim: true }));
  const addressAllowed = o.addressAllowed ?? ((ip: string) => checkAddress(ip).ok);
  const dial = o.dial ?? ((address: string, port: number) => connect({ host: address, port }));
  const connectTimeoutMs = o.connectTimeoutMs ?? 10_000;
  const dnsTimeoutMs = o.dnsTimeoutMs ?? 5_000;
  const maxTunnels = o.maxTunnelsPerRun ?? 64;

  const grants = new Map<string, Grant>(); // sha256(token) hex -> grant
  const all = new Set<Socket>();
  let bound: { host: string; port: number } | null = null;
  let unixPath: string | null = null;
  // Connections on the unix socket are handed to the same HTTP server: one set of rules.
  const unixServer = createNetServer((socket) => server.emit("connection", socket));

  const find = (token: string | null): Grant | null => {
    if (!token || token.length < MIN_TOKEN_LENGTH) return null;
    const hash = digest(token);
    const g = grants.get(hash.toString("hex"));
    return g && timingSafeEqual(g.hash, hash) ? g : null;
  };

  const decide = (d: EgressDecision) => {
    try {
      o.onDecision?.(d);
    } catch {
      // ignore: an observer never breaks the proxy
    }
    if (!d.allowed) o.log?.info({ ...d }, "egress refused");
  };

  const server = createServer((_req, res) => {
    // Anything but CONNECT: plain HTTP would bypass TLS and could carry a token to any host.
    res.writeHead(405, { Allow: "CONNECT", "X-Polvo-Egress": "method", Connection: "close" });
    res.end("method\n");
    decide({ runId: null, host: "", port: 0, allowed: false, reason: "method" });
  });
  server.on("clientError", (_err, socket) => {
    if (!socket.destroyed) socket.destroy();
  });

  server.on("connect", (req: IncomingMessage, client: Socket, head: Buffer) => {
    all.add(client);
    client.on("close", () => all.delete(client));
    client.on("error", () => client.destroy());

    const target = parseTarget(req.url);
    const grant = find(tokenOf(req));
    const refuse = (reason: EgressRefusal, runId: string | null, address?: string) => {
      decide({
        runId,
        host: target?.host ?? "",
        port: target?.port ?? 0,
        allowed: false,
        reason,
        ...(address ? { address } : {}),
      });
      reply(
        client,
        STATUS[reason],
        reason,
        reason === "auth" ? ['Proxy-Authenticate: Basic realm="polvo"'] : [],
      );
    };

    if (!grant) return refuse("auth", null);
    const runId = grant.policy.runId;
    if (!target) return refuse("bad_target", runId);
    const policy = grant.policy;
    const trusted = trustedEntry(policy, target.host, target.port);
    if (!trusted) {
      if (!ports.has(target.port)) return refuse("port", runId);
      const name = checkHost(policy, target.host);
      if (!name.ok) return refuse(name.reason, runId);
    }
    if (grant.clients.size >= maxTunnels) return refuse("limit", runId);
    grant.clients.add(client);
    client.on("close", () => grant.clients.delete(client));

    void (async () => {
      let addresses: string[];
      if (isIP(target.host)) addresses = [target.host];
      else {
        try {
          addresses = (await withTimeout(resolve(target.host), dnsTimeoutMs)).map((a) => a.address);
        } catch {
          // ignore: an unresolvable host is refused as dns, and the decision is logged
          return refuse("dns", runId);
        }
      }
      if (addresses.length === 0) return refuse("dns", runId);
      // Every answer must be public, not only the one used: a mixed answer is a rebinding attempt.
      // A trusted target: public, or the listed private IP literal itself. Never loopback.
      const allowed = trusted
        ? (a: string) => checkAddress(a).ok || coversAddress(policy, target.host, a, target.port)
        : addressAllowed;
      const bad = addresses.find((a) => !allowed(a));
      if (bad !== undefined) return refuse("private_address", runId, bad);
      if (client.destroyed || !grants.has(grant.hash.toString("hex"))) return;

      const address = addresses[0]!;
      const upstream = dial(address, target.port);
      all.add(upstream);
      grant.upstreams.add(upstream);
      let established = false;
      const timer = setTimeout(
        () => upstream.destroy(new Error("connect timeout")),
        connectTimeoutMs,
      );
      upstream.once("connect", () => {
        clearTimeout(timer);
        established = true;
        if (client.destroyed) return upstream.destroy();
        decide({ runId, host: target.host, port: target.port, allowed: true, address });
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on("error", () => {
        clearTimeout(timer);
        if (established) client.destroy();
        else refuse("connect", runId, address);
      });
      upstream.on("close", () => {
        clearTimeout(timer);
        all.delete(upstream);
        grant.upstreams.delete(upstream);
        // After a refusal the reply is still flushing; `end` was already called on the client.
        if (established) client.destroy();
      });
      client.on("close", () => upstream.destroy());
    })();
  });

  const revoke = (token: string) => {
    const key = digest(token).toString("hex");
    const g = grants.get(key);
    if (!g) return;
    grants.delete(key);
    for (const s of [...g.clients, ...g.upstreams]) s.destroy();
    g.clients.clear();
    g.upstreams.clear();
  };

  return {
    listen() {
      return new Promise((resolveListen, reject) => {
        server.once("error", reject);
        server.listen(o.port ?? 0, bindHost, () => {
          server.off("error", reject);
          const a = server.address() as AddressInfo;
          bound = { host: bindHost, port: a.port };
          resolveListen(bound);
        });
      });
    },
    async listenUnix(file) {
      const st = await lstat(file).catch(() => null); // ignore: missing reads as null
      if (st && !st.isSocket()) throw new Error(`${file} exists and is not a socket`);
      if (st) await unlink(file);
      await new Promise<void>((resolveListen, reject) => {
        unixServer.once("error", reject);
        unixServer.listen(file, () => {
          unixServer.off("error", reject);
          resolveListen();
        });
      });
      await chmod(file, 0o666);
      unixPath = file;
    },
    socketPath: () => unixPath,
    grant(token, policy) {
      if (token.length < MIN_TOKEN_LENGTH) throw new Error("egress token too short");
      const hash = digest(token);
      grants.set(hash.toString("hex"), { policy, hash, clients: new Set(), upstreams: new Set() });
      return { dispose: () => revoke(token) };
    },
    revoke,
    proxyUrl(token) {
      if (!bound) throw new Error("egress proxy is not listening");
      const host = bound.host.includes(":") ? `[${bound.host}]` : bound.host;
      return `http://polvo:${encodeURIComponent(token)}@${host}:${bound.port}`;
    },
    tunnels: () => [...grants.values()].reduce((n, g) => n + g.clients.size, 0),
    close() {
      for (const s of all) s.destroy();
      all.clear();
      grants.clear();
      const closeUnix = unixPath
        ? new Promise<void>((r) => unixServer.close(() => r()))
        : Promise.resolve();
      unixPath = null;
      return Promise.all([closeUnix, new Promise<void>((r) => server.close(() => r()))]).then(() => undefined);
    },
  };
}
