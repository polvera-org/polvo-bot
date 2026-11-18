// Which peers may set the client address with `X-Forwarded-For` (`POLVO_TRUSTED_PROXY`, S-07).
// config.ts parses the list once at boot; app.ts turns it into the one trust function Fastify
// uses. So `req.ip` is the only client address in the API: the sign-in and setup limiter, the
// account-deletion limiter and BetterAuth's limiter (through `authHeaders`) all read it, and
// cannot disagree.
import { BlockList, isIP } from "node:net";

/** The default, and the only value before the container: a proxy on this host's loopback. */
export const DEFAULT_TRUSTED_PROXY: readonly string[] = ["127.0.0.1/32"];

/**
 * Docker Desktop's host address. Through a port published on 0.0.0.0 every client arrives from
 * it, LAN clients included (spike S5), so trusting it would let anyone pick their address.
 */
export const DOCKER_DESKTOP_NAT = "192.168.65.1";

// The widest entry accepted. A trusted proxy is one host; the list names its addresses. /24 still
// covers a whole Docker bridge (compose pins 172.30.44.0/24) or a small LAN segment; anything wider
// trusts machines that are not proxies, and each of them could then pick its rate-limit address.
// /64 is one IPv6 subnet, the smallest a network hands out. 127.0.0.0/8 is the one exception: it
// is this host.
const MIN_V4_PREFIX = 24;
const MIN_V6_PREFIX = 64;

type Family = "ipv4" | "ipv6";

const familyOf = (address: string): Family => (isIP(address) === 6 ? "ipv6" : "ipv4");

const listOf = (entries: readonly { address: string; prefix: number }[]): BlockList => {
  const list = new BlockList();
  for (const e of entries) list.addSubnet(e.address, e.prefix, familyOf(e.address));
  return list;
};

/** Holds IPv4-mapped IPv6 addresses too: BlockList matches across the two forms. */
const holds = (list: BlockList, address: string): boolean => isIP(address) !== 0 && list.check(address, familyOf(address));

const LOOPBACK = listOf([
  { address: "127.0.0.0", prefix: 8 },
  { address: "::1", prefix: 128 },
]);
const MAPPED_V4 = listOf([{ address: "::ffff:0:0", prefix: 96 }]);

/**
 * `POLVO_TRUSTED_PROXY`: comma-separated addresses or CIDRs, IPv4 or IPv6. Answers the entries as
 * `address/prefix`, and a sentence per refused entry. Refused: anything that is not an address or
 * CIDR, a prefix wider than /24 (IPv4, loopback aside) or /64 (IPv6), and any entry holding
 * {@link DOCKER_DESKTOP_NAT}.
 */
export function parseTrustedProxy(raw: string): { entries: string[]; problems: string[] } {
  const entries: string[] = [];
  const problems: string[] = [];
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) problems.push("POLVO_TRUSTED_PROXY holds no address. Leave it empty for the default, 127.0.0.1.");
  for (const part of parts) {
    const m = /^([^/]+)(?:\/(\d{1,3}))?$/.exec(part);
    const address = m?.[1] ?? "";
    const version = isIP(address);
    const bits = version === 6 ? 128 : 32;
    const prefix = m?.[2] === undefined ? bits : Number(m[2]);
    if (!m || version === 0 || prefix > bits) {
      problems.push(`POLVO_TRUSTED_PROXY holds "${part}", which is not an IP address or CIDR (like 172.30.44.1 or 10.0.0.0/24).`);
      continue;
    }
    const one = listOf([{ address, prefix }]);
    // An IPv6 entry over IPv4-mapped addresses is an IPv4 range: the IPv4 bound applies to it.
    const mapped = version === 6 && (prefix >= 96 ? holds(MAPPED_V4, address) : holds(one, "::ffff:0.0.0.0"));
    const v4Prefix = version === 4 ? prefix : mapped ? prefix - 96 : null;
    const wide =
      v4Prefix !== null
        ? v4Prefix < MIN_V4_PREFIX && !(v4Prefix >= 8 && holds(LOOPBACK, address))
        : prefix < MIN_V6_PREFIX;
    if (wide) {
      problems.push(
        `POLVO_TRUSTED_PROXY holds "${part}", which is wider than /${MIN_V4_PREFIX} (IPv4) or /${MIN_V6_PREFIX} (IPv6): name the proxy's own address.`,
      );
      continue;
    }
    if (holds(one, DOCKER_DESKTOP_NAT)) {
      problems.push(
        `POLVO_TRUSTED_PROXY holds "${part}", which includes ${DOCKER_DESKTOP_NAT}: on Docker Desktop every client of a port published on 0.0.0.0 comes from that address, so trusting it lets anyone set their own client address.`,
      );
      continue;
    }
    entries.push(`${address}/${prefix}`);
  }
  return { entries, problems };
}

/** True when an entry overlaps loopback (127.0.0.0/8, ::1, or their IPv4-mapped forms). */
export function trustsLoopback(entries: readonly string[]): boolean {
  return entries.some((e) => {
    const [address = "", prefix = ""] = e.split("/");
    const one = listOf([{ address, prefix: Number(prefix) }]);
    // An entry overlapping loopback either starts inside it or is wide enough to hold 127.0.0.1 or ::1.
    return holds(LOOPBACK, address) || holds(one, "127.0.0.1") || holds(one, "::1");
  });
}

/** Fastify's `trustProxy` for the parsed entries: is this hop (the peer, then each XFF entry from the right) a proxy? */
export function trustedProxyCheck(entries: readonly string[]): (address: string) => boolean {
  const list = listOf(
    entries.map((e) => {
      const [address = "", prefix = ""] = e.split("/");
      return { address, prefix: Number(prefix) };
    }),
  );
  return (address) => holds(list, address);
}
