// What the model proxy's two kinds of grant share (S-01 root grants, #392 credential grants): the
// headers never forwarded, the error answer, and the upstream address check (https only, the name
// resolved once, every address public, and the connection pinned to the addresses checked).
import { lookup } from "node:dns/promises";
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import { isIP, type LookupFunction } from "node:net";

import { checkAddress } from "./address.js";
import type { Resolver } from "./proxy.js";

export const HOP = new Set([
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
export const CLIENT_AUTH = new Set(["authorization", "x-api-key", "cookie", "anthropic-api-key"]);

/** The run token, from `Authorization: Bearer <token>` or `x-api-key: <token>`. */
export function tokenOf(h: IncomingHttpHeaders): string | null {
  const bearer = /^Bearer\s+(\S+)$/i.exec(String(h.authorization ?? ""));
  if (bearer) return bearer[1]!;
  const key = h["x-api-key"];
  return typeof key === "string" && key ? key : null;
}

export function reply(
  res: ServerResponse,
  status: number,
  type: string,
  message: string,
  extra: Record<string, string> = {},
): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { "content-type": "application/json", ...extra });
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

export type UpstreamRefusal = { refused: "not_https" | "dns" | "private_address"; message: string };

/**
 * The addresses to connect to for `target`, every one checked; or why not. All of them, so the
 * client still falls back across addresses and IP families. Insecure (tests): none, and the
 * request resolves as usual.
 */
export type UpstreamCheck = (target: URL) => Promise<PinnedAddress[] | UpstreamRefusal | null>;

export function createUpstreamCheck(o: {
  resolve?: Resolver;
  addressAllowed?: (ip: string) => boolean;
  insecureUpstreams?: boolean;
}): UpstreamCheck {
  const resolve: Resolver = o.resolve ?? ((name) => lookup(name, { all: true, verbatim: true }));
  const addressAllowed = o.addressAllowed ?? ((ip: string) => checkAddress(ip).ok);
  return async (target) => {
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
  };
}
