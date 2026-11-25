// SSRF guard for fetching URLs that came from feeds, search results or models. Ported from cib
// `packages/research/src/read.ts` (isPrivateIp, resolvePublicUrl). The web client connects to the
// address checked here (`pinnedFetch` in http.ts), never to a second lookup of the name, so a
// host whose DNS answer changes between the check and the connection gains nothing (S-06).
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

import { ResearchError } from "../errors.js";

export type Lookup = (host: string) => Promise<string[]>;

const defaultLookup: Lookup = async (host) =>
  (await dnsLookup(host, { all: true })).map((a) => a.address);

function groupsOf(ip: string): number[] | null {
  if (ip.includes(".")) return null;
  const [head, tail, extra] = ip.split("::");
  if (extra !== undefined) return null;
  const part = (x: string | undefined): string[] => (x ? x.split(":") : []);
  const a = part(head);
  const b = tail === undefined ? [] : part(tail);
  const fill = tail === undefined ? 0 : 8 - a.length - b.length;
  if (fill < 0 || (tail === undefined && a.length !== 8)) return null;
  const all = [...a, ...Array<string>(fill).fill("0"), ...b].map((x) => parseInt(x, 16));
  return all.length === 8 && all.every((n) => Number.isInteger(n)) ? all : null;
}

/** True for loopback, private, link-local, CGNAT, multicast, reserved and unspecified addresses. */
export function isPrivateIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  if (v === 6) {
    const s = ip.toLowerCase().replace(/^\[|\]$/g, "");
    const mapped = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return isPrivateIp(mapped[1]!);
    const hexMapped = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s);
    if (hexMapped) {
      const hi = parseInt(hexMapped[1]!, 16);
      const lo = parseInt(hexMapped[2]!, 16);
      return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    const g = groupsOf(s);
    if (g) {
      if (g[0] === 0x2002)
        return isPrivateIp(`${g[1]! >> 8}.${g[1]! & 255}.${g[2]! >> 8}.${g[2]! & 255}`);
      if (g[0] === 0x2001 && g[1] === 0) return true;
      if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true;
      if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    }
    return (
      s === "::" ||
      s === "::1" ||
      /^f[cd]/.test(s) ||
      /^fe[89ab]/.test(s) ||
      /^fe[c-f]/.test(s) ||
      s.startsWith("ff") ||
      /^::[0-9a-f]{1,4}(:[0-9a-f]{1,4})?$/.test(s)
    );
  }
  return true;
}

export class BlockedUrlError extends ResearchError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("blocked_url", message, options);
    this.name = "BlockedUrlError";
  }
}

/** Throws BlockedUrlError unless the URL is http(s) on 80/443 and every resolved address is public. */
export async function assertPublicUrl(raw: string, lookup: Lookup = defaultLookup): Promise<URL> {
  return (await resolvePublicUrl(raw, lookup)).url;
}

/**
 * {@link assertPublicUrl}, plus the vetted address to connect to. The caller must connect to
 * `address` and nothing else (S-06): resolving the name again would reopen the rebinding gap.
 */
export async function resolvePublicUrl(
  raw: string,
  lookup: Lookup = defaultLookup,
): Promise<{ url: URL; address: string }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlockedUrlError("invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new BlockedUrlError(`scheme ${url.protocol} not allowed`);
  if (url.username || url.password) throw new BlockedUrlError("credentials in URL not allowed");
  if (url.port && url.port !== "80" && url.port !== "443")
    throw new BlockedUrlError(`port ${url.port} not allowed`);
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  )
    throw new BlockedUrlError("host not allowed");
  let addresses: string[];
  if (isIP(host)) addresses = [host];
  else {
    try {
      addresses = await lookup(host);
    } catch (err) {
      throw new BlockedUrlError("host does not resolve", { cause: err });
    }
  }
  if (!addresses.length || addresses.some(isPrivateIp))
    throw new BlockedUrlError("host resolves to a non-public address");
  return { url, address: addresses[0]! };
}
