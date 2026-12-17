// Which addresses a harness may reach through the egress proxy: public unicast only. Private,
// loopback, link-local, CGNAT (which holds the Tailscale tailnet, 100.64.0.0/10), unique-local IPv6
// (which holds Tailscale's fd7a:115c:a1e0::/48), multicast, documentation and reserved ranges are
// refused. IPv6 forms that embed an IPv4 address (mapped, NAT64, 6to4) are judged by that address.
import { BlockList, isIP } from "node:net";

const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // CGNAT, Tailscale tailnet
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
];

const V6_BLOCKED: [string, number][] = [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["100::", 64], // discard-only
  ["2001::", 23], // IETF protocol assignments (Teredo and others)
  ["2001:db8::", 32], // documentation
  ["3fff::", 20], // documentation (RFC 9637)
  ["fc00::", 7], // unique local, Tailscale fd7a:115c:a1e0::/48
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
];

const v4 = new BlockList();
for (const [net, prefix] of V4_BLOCKED) v4.addSubnet(net, prefix, "ipv4");
const v6 = new BlockList();
for (const [net, prefix] of V6_BLOCKED) v6.addSubnet(net, prefix, "ipv6");

/** Expands an IPv6 address to its 8 hextets. */
function hextets(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone !== -1) s = s.slice(0, zone);
  // A dotted IPv4 tail ("::ffff:1.2.3.4") becomes two hextets.
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    const parts = dotted[1]!.split(".").map(Number);
    if (parts.some((p) => p > 255)) return null;
    const tail = `${((parts[0]! << 8) | parts[1]!).toString(16)}:${((parts[2]! << 8) | parts[3]!).toString(16)}`;
    s = s.slice(0, -dotted[1]!.length) + tail;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const all = [...head, ...Array<string>(Math.max(0, fill)).fill("0"), ...tail];
  if (all.length !== 8) return null;
  const out = all.map((h) => parseInt(h, 16));
  return out.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff) ? null : out;
}

const v4From = (hi: number, lo: number) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

/** The IPv4 address embedded in an IPv6 one (mapped, compatible, NAT64, 6to4), or null. */
export function embeddedV4(ip: string): string | null {
  const h = hextets(ip);
  if (!h) return null;
  const zeros = (from: number, to: number) => h.slice(from, to).every((x) => x === 0);
  // ::ffff:a.b.c.d (mapped) and ::a.b.c.d (deprecated compatible, not :: or ::1)
  if (zeros(0, 5) && (h[5] === 0xffff || (h[5] === 0 && (h[6]! !== 0 || h[7]! > 1))))
    return v4From(h[6]!, h[7]!);
  // 64:ff9b::/96 NAT64
  if (h[0] === 0x64 && h[1] === 0xff9b && zeros(2, 6)) return v4From(h[6]!, h[7]!);
  // 2002::/16 6to4
  if (h[0] === 0x2002) return v4From(h[1]!, h[2]!);
  return null;
}

export type AddressVerdict = { ok: true } | { ok: false; reason: "not_ip" | "private_address" };

/** Public unicast or not. Anything unparseable is refused. */
export function checkAddress(ip: string): AddressVerdict {
  const family = isIP(ip);
  if (family === 4)
    return v4.check(ip, "ipv4") ? { ok: false, reason: "private_address" } : { ok: true };
  if (family === 6) {
    const inner = embeddedV4(ip);
    if (inner !== null) return checkAddress(inner);
    const h = hextets(ip);
    if (!h) return { ok: false, reason: "not_ip" };
    // Only 2000::/3 is global unicast today.
    if ((h[0]! & 0xe000) !== 0x2000) return { ok: false, reason: "private_address" };
    return v6.check(ip.split("%")[0]!, "ipv6")
      ? { ok: false, reason: "private_address" }
      : { ok: true };
  }
  return { ok: false, reason: "not_ip" };
}

export const isPublicAddress = (ip: string): boolean => checkAddress(ip).ok;

// The private networks a trusted-host entry (#761, ./policy.ts) may lift the refusal for: the
// owner's LAN, a tailnet. Loopback, link-local, "this" network, multicast, documentation and
// reserved ranges are never listable: the API, its proxies and the database listen on loopback,
// and link-local holds the cloud metadata service.
const v4Listable = new BlockList();
for (const [net, prefix] of [
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
] as const)
  v4Listable.addSubnet(net, prefix, "ipv4");
const v6Listable = new BlockList();
v6Listable.addSubnet("fc00::", 7, "ipv6");

/** A private-network address an entry may name: RFC 1918, CGNAT (tailnet) or unique-local IPv6. */
export function isListableAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return v4Listable.check(ip, "ipv4");
  if (family !== 6) return false;
  const inner = embeddedV4(ip);
  if (inner !== null) return isListableAddress(inner);
  return ip.includes("%") ? false : v6Listable.check(ip, "ipv6");
}

/**
 * One spelling per address, so a listed address matches the resolver's answer: IPv4 as given
 * (`isIP` refuses leading zeros), IPv6 in its compressed lower-case form. Null for anything
 * else, a zone index included.
 */
export function canonicalIp(ip: string): string | null {
  const family = isIP(ip);
  if (family === 4) return ip;
  if (family !== 6 || ip.includes("%")) return null;
  try {
    return new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  } catch {
    // ignore: not an address a URL takes, so not one an entry can match
    return null;
  }
}
