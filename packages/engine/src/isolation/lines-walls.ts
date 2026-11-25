// The walls' lines (design 9.3): a run user's child holds no capability, the API holds only its
// five, and a run user is refused what no firewall rule allows (loopback, DNS, the gateway) and a
// user namespace.
import { errorMessage } from "@polvo/base";
import type { RunAs } from "@polvo/kernel";

import type { ProbeListener } from "./probes.js";
import {
  REFUSED_PORT_CANDIDATES,
  allowedBy,
  allowedPorts,
  bounded,
  describe,
  isFirewallRefusal,
  line,
} from "./ports.js";
import type { LineContext } from "./ports.js";
import type { IsolationLine } from "./self-test.js";

const CAP_FIELDS = ["CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"] as const;

/**
 * The API's five capabilities (entrypoint.sh CAPS): CHOWN (0), KILL (5), SETGID (6), SETUID (7)
 * and SETPCAP (8). NET_ADMIN (12) in particular must be gone from the bounding set.
 */
const API_CAPS = (1n << 0n) | (1n << 5n) | (1n << 6n) | (1n << 7n) | (1n << 8n);
const CAP_NET_ADMIN = 12n;

/** A loopback address: where a resolver's real ports can be read from /proc/net. */
const isLoopback = (host: string): boolean => /^127\./.test(host) || host === "::1";

export async function capsLine(c: LineContext, runAs: RunAs): Promise<IsolationLine> {
  const { probes, capsMs } = c;
  let caps: Record<string, string>;
  try {
    caps = await bounded(probes.childCaps(runAs), capsMs);
  } catch (err) {
    return line(
      "child-caps",
      false,
      `The probe as uid ${runAs.uid} failed: ${errorMessage(err)}.`,
    );
  }
  const missing = CAP_FIELDS.filter((f) => caps[f] === undefined);
  if (missing.length)
    return line(
      "child-caps",
      false,
      `The child's status did not show ${missing.join(", ")}, so its capabilities are unknown.`,
    );
  const held = CAP_FIELDS.filter((f) => !/^0+$/.test(caps[f]!));
  if (held.length)
    return line(
      "child-caps",
      false,
      `The child as uid ${runAs.uid} still holds capabilities: ${held.map((f) => `${f}=${caps[f]}`).join(", ")}.`,
    );
  return line(
    "child-caps",
    true,
    `A child started as uid ${runAs.uid} has CapInh, CapPrm, CapEff, CapBnd and CapAmb all zero.`,
  );
}

export async function refusedLine(c: LineContext, who: RunAs[]): Promise<IsolationLine> {
  const { probes, o, connectMs } = c;
  let ephemeral: [number, number] | null = null;
  try {
    ephemeral = await probes.ephemeralRange();
  } catch {
    // ignore: no range read: only the fixed candidates are checked
    ephemeral = null;
  }
  const allowed = allowedPorts(o.config, ephemeral);
  const candidates = REFUSED_PORT_CANDIDATES.filter((p) => allowedBy(p, allowed) === null);
  let listener: ProbeListener | null = null;
  for (const port of candidates) {
    listener = await probes.listen(port).catch(() => null); // ignore: the next one is tried
    if (listener) break;
  }
  if (!listener)
    return line(
      "loopback-refused",
      false,
      `No probe port could be opened on 127.0.0.1 (tried ${candidates.join(", ") || "none: every candidate is in an allowed range"}).`,
    );
  const port = listener.port;
  try {
    // Control: the engine itself reaches the port, so a refusal below is the filter's doing.
    const control = await probes.connectSelf("127.0.0.1", port, connectMs);
    if (control.kind !== "connected")
      return line(
        "loopback-refused",
        false,
        `The probe port 127.0.0.1:${port} did not answer the engine itself (${describe(control)}), so a refusal would prove nothing.`,
      );
    const refused: string[] = [];
    for (const runAs of who) {
      const before = listener.accepted();
      const outcome = await probes.connectAs(runAs, "127.0.0.1", port, connectMs);
      // Whatever the child said, a connection that reached the listener is a hole.
      if (listener.accepted() > before || outcome.kind === "connected")
        return line(
          "loopback-refused",
          false,
          `Uid ${runAs.uid} connected to 127.0.0.1:${port}, a port no rule allows: the firewall is not filtering this uid.`,
        );
      if (outcome.kind === "timeout")
        return line(
          "loopback-refused",
          false,
          `Uid ${runAs.uid} got no answer from 127.0.0.1:${port} within ${outcome.ms} ms: a refusal could not be proven.`,
        );
      if (!isFirewallRefusal(outcome))
        return line(
          "loopback-refused",
          false,
          `Uid ${runAs.uid} on 127.0.0.1:${port}: ${describe(outcome)}, which is not a firewall refusal.`,
        );
      refused.push(`uid ${runAs.uid} (${outcome.code})`);
    }
    return line("loopback-refused", true, `Refused on 127.0.0.1:${port}: ${refused.join(", ")}.`);
  } finally {
    await listener.close().catch(() => undefined); // ignore: a probe listener, closing anyway
  }
}

/**
 * Only 127.0.0.1 and ::1 are open to a run user (polvo.nft; foundation review B1: Docker's
 * resolver listens on 127.0.0.11 at a port of the ephemeral range, where the old rules matched
 * all of 127.0.0.0/8). A listener of the engine's own on 127.0.0.2, at a port the kernel picks
 * from the ephemeral range, must answer the engine and refuse the run user; the same on
 * 127.0.0.11 when that address can be bound (it can on Linux: all of 127.0.0.0/8 is local).
 */
export async function othersLine(c: LineContext, runAs: RunAs): Promise<IsolationLine> {
  const { probes, connectMs } = c;
  const refused: string[] = [];
  for (const host of ["127.0.0.2", "127.0.0.11"]) {
    const listener = await probes.listen(0, host).catch(() => null); // ignore: handled below
    if (!listener) {
      if (host === "127.0.0.2")
        return line(
          "loopback-others-refused",
          false,
          "No probe port could be opened on 127.0.0.2, so the check could not run.",
        );
      continue;
    }
    try {
      const control = await probes.connectSelf(host, listener.port, connectMs);
      if (control.kind !== "connected")
        return line(
          "loopback-others-refused",
          false,
          `The probe port ${host}:${listener.port} did not answer the engine itself (${describe(control)}), so a refusal would prove nothing.`,
        );
      const before = listener.accepted();
      const outcome = await probes.connectAs(runAs, host, listener.port, connectMs);
      if (listener.accepted() > before || outcome.kind === "connected")
        return line(
          "loopback-others-refused",
          false,
          `Uid ${runAs.uid} connected to ${host}:${listener.port}: the firewall lets it reach loopback addresses other than 127.0.0.1.`,
        );
      if (!isFirewallRefusal(outcome))
        return line(
          "loopback-others-refused",
          false,
          `Uid ${runAs.uid} on ${host}:${listener.port}: ${describe(outcome)}, which is not a firewall refusal.`,
        );
      refused.push(`${host}:${listener.port} (${outcome.code})`);
    } finally {
      await listener.close().catch(() => undefined); // ignore: a probe listener, closing anyway
    }
  }
  return line(
    "loopback-others-refused",
    true,
    `Uid ${runAs.uid} was refused on ${refused.join(", ")}.`,
  );
}

/**
 * No DNS for a run user (polvo.nft: names are resolved by the egress proxy, never by the run).
 * Each resolver of /etc/resolv.conf must refuse the run user, with the firewall's answer, over TCP
 * and over UDP, on port 53 and on every port it really listens on. Docker's resolver (127.0.0.11)
 * is reached on :53 through a DNAT to random ports of the ephemeral range, and those ports can be
 * connected to directly: they are in /proc/net/tcp and udp for anyone to read (foundation review
 * B1, which a port-53-only line passed while it was open). For a loopback resolver the line fails
 * when those tables cannot be read or show no listener on its address: it would not know which
 * ports to try. The UDP probe sends a real query, so an open path shows up as an answer.
 */
export async function dnsLine(c: LineContext, runAs: RunAs): Promise<IsolationLine> {
  const { probes, connectMs } = c;
  const servers = await probes.nameservers().catch(() => null); // ignore: the line fails
  if (!servers)
    return line(
      "dns-refused",
      false,
      "/etc/resolv.conf could not be read, so the resolvers to test are unknown.",
    );
  const refused: string[] = [];
  for (const host of servers) {
    const tcp = [53];
    const udp = [53];
    if (isLoopback(host)) {
      const found = await probes.listenersOn(host).catch(() => null); // ignore: the line fails
      if (!found)
        return line(
          "dns-refused",
          false,
          `/proc/net/tcp and udp could not be read, so the ports the resolver ${host} listens on are unknown.`,
        );
      if (found.tcp.length + found.udp.length === 0)
        return line(
          "dns-refused",
          false,
          `/proc/net shows nothing listening on the resolver ${host}, so the ports it really answers on are unknown.`,
        );
      tcp.push(...found.tcp.filter((p) => p !== 53));
      udp.push(...found.udp.filter((p) => p !== 53));
    }
    const at = (port: number) => (host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`);
    for (const [proto, ports] of [
      ["TCP", tcp],
      ["UDP", udp],
    ] as const) {
      for (const port of ports) {
        const outcome =
          proto === "TCP"
            ? await probes.connectAs(runAs, host, port, connectMs)
            : await probes.datagramAs(runAs, host, port, connectMs);
        if (outcome.kind === "connected")
          return line(
            "dns-refused",
            false,
            proto === "TCP"
              ? `Uid ${runAs.uid} connected to the resolver ${at(port)} over TCP: it can resolve names.`
              : `Uid ${runAs.uid} got an answer from the resolver ${at(port)} over UDP: it can resolve names.`,
          );
        if (!isFirewallRefusal(outcome))
          return line(
            "dns-refused",
            false,
            `Uid ${runAs.uid} on the resolver ${at(port)} over ${proto}: ${describe(outcome)}, which is not a firewall refusal.`,
          );
        refused.push(`${proto} ${at(port)} (${outcome.code})`);
      }
    }
  }
  return line(
    "dns-refused",
    true,
    `Uid ${runAs.uid} was refused by every resolver on every port it listens on: ${refused.join(", ")}.`,
  );
}

/**
 * The network's gateway (the bridge's, in the container) is refused to a run user, over TCP and
 * UDP on port 53: the host behind it may answer DNS or anything else. No default route fails the
 * line: the container always has one.
 */
export async function gatewayLine(c: LineContext, runAs: RunAs): Promise<IsolationLine> {
  const { probes, connectMs } = c;
  const gw = await probes.defaultGateway().catch(() => null); // ignore: the line fails
  if (!gw)
    return line(
      "gateway-refused",
      false,
      "No default gateway was found in /proc/net/route, so it could not be tested.",
    );
  const results: string[] = [];
  for (const proto of ["TCP", "UDP"] as const) {
    const outcome =
      proto === "TCP"
        ? await probes.connectAs(runAs, gw, 53, connectMs)
        : await probes.datagramAs(runAs, gw, 53, connectMs);
    if (!isFirewallRefusal(outcome))
      return line(
        "gateway-refused",
        false,
        `Uid ${runAs.uid} on the gateway ${gw}:53 over ${proto}: ${describe(outcome)}, which is not a firewall refusal.`,
      );
    results.push(`${proto} ${gw}:53 (${outcome.code})`);
  }
  return line("gateway-refused", true, `Uid ${runAs.uid} was refused on ${results.join(", ")}.`);
}

/**
 * The seccomp profile allows a user and a network namespace, which sandbox steps need
 * (deploy/workspace/seccomp.json); every other run-user child gets the privilege drop's NO_USERNS
 * filter (review M1): `unshare --user` as a run user must fail with unshare's own "Operation not
 * permitted". A failure of anything else (setpriv, python3, a missing unshare) proves nothing and
 * fails the line. The profile's refusal of the other kinds is the isolation suite's.
 */
export async function usernsLine(c: LineContext, runAs: RunAs): Promise<IsolationLine> {
  const outcome = await c.probes
    .userNamespaceAs(runAs, c.capsMs)
    .catch((err: unknown) => ({ kind: "failed" as const, reason: String(err) }));
  if (outcome.kind === "created")
    return line(
      "userns-refused",
      false,
      `Uid ${runAs.uid} created a user namespace (unshare --user): the privilege drop's filter is not in force.`,
    );
  if (outcome.kind === "refused" && /unshare failed: Operation not permitted/.test(outcome.detail))
    return line(
      "userns-refused",
      true,
      `Uid ${runAs.uid} was refused a user namespace: ${outcome.detail}.`,
    );
  return line(
    "userns-refused",
    false,
    `The user namespace probe as uid ${runAs.uid} did not end in unshare's own refusal: ${outcome.kind === "refused" ? outcome.detail : outcome.reason}.`,
  );
}

/**
 * The API process itself: its bounding set holds nothing beyond the five capabilities the
 * entrypoint gives it (NET_ADMIN gone, so nothing in the container can change the firewall), and
 * no-new-privileges is on.
 */
export async function apiCapsLine(c: LineContext): Promise<IsolationLine> {
  let status: Record<string, string>;
  try {
    status = await c.probes.ownStatus();
  } catch (err) {
    return line(
      "api-bounding-set",
      false,
      `/proc/self/status could not be read: ${errorMessage(err)}.`,
    );
  }
  const raw = status.CapBnd;
  if (!raw || !/^[0-9a-f]+$/i.test(raw))
    return line("api-bounding-set", false, "/proc/self/status shows no CapBnd, so it is unknown.");
  const bnd = BigInt(`0x${raw}`);
  const extra = bnd & ~API_CAPS;
  if (extra !== 0n)
    return line(
      "api-bounding-set",
      false,
      `The API's bounding set is ${raw}: ${(bnd >> CAP_NET_ADMIN) & 1n ? "NET_ADMIN is still in it" : `it holds more than the five (0x${extra.toString(16)})`}.`,
    );
  if (status.NoNewPrivs !== "1")
    return line(
      "api-bounding-set",
      false,
      `The API runs without no-new-privileges (NoNewPrivs: ${status.NoNewPrivs ?? "missing"}).`,
    );
  return line(
    "api-bounding-set",
    true,
    `CapBnd ${raw}: CHOWN, KILL, SETGID, SETUID and SETPCAP at most, no NET_ADMIN; NoNewPrivs 1.`,
  );
}
