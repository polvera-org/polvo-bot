// The lines of the uids that may reach the egress proxy only (a sandbox slot, the harness sign-in),
// a sandbox step's own network, and a run user's way to the egress proxy.
import type { RunAs } from "@polvo/kernel";

import { allowedPorts, describe, isFirewallRefusal, line } from "./ports.js";
import type { SandboxInterface } from "./probes.js";
import type { LineContext } from "./ports.js";
import type { IsolationLine } from "./self-test.js";

/**
 * A sandbox slot uid may reach the egress proxy only (polvo.nft, untrusted_out). It must be
 * refused the last port of the run slots' range, with the firewall's answer. Nothing needs to
 * listen there: without the rule the answer would be ECONNREFUSED, or a connection. No sandbox
 * pool: nothing to wall, and the line says so.
 */
export async function sandboxLine(c: LineContext): Promise<IsolationLine> {
  const { probes, o, connectMs } = c;
  const who = o.sandboxAs ?? null;
  if (!who)
    return line(
      "sandbox-refused",
      true,
      "POLVO_UNTRUSTED_POOL is not set: there is no sandbox uid to test.",
    );
  const port = allowedPorts(o.config, null).runSlots[1];
  const outcome = await probes.connectAs(who, "127.0.0.1", port, connectMs);
  if (!isFirewallRefusal(outcome))
    return line(
      "sandbox-refused",
      false,
      `Sandbox uid ${who.uid} on 127.0.0.1:${port}: ${describe(outcome)}, which is not a firewall refusal.`,
    );
  const walled = `Sandbox uid ${who.uid} was refused on 127.0.0.1:${port} (${outcome.code})`;
  if (!o.egressSocket || o.egressPort === null) return line("sandbox-refused", true, `${walled}.`);
  const net = await sandboxNetwork(c, who, o.egressSocket, o.egressPort);
  return line("sandbox-refused", net.ok, `${walled}. ${net.reason}`);
}

/**
 * A sandbox step's network (sandbox/netns.ts), as the slot uid through the real launcher: only
 * `lo` (besides the kernel's inert fallback devices, `stepInterfaces`), a connection to itself works, the API, the tool and model proxies, the gateway and the
 * internet are unreachable, and the egress proxy answers through the relay (407: no token).
 * Fails closed: a launcher that did not run, or any target that connected or only timed out.
 */
async function sandboxNetwork(
  c: LineContext,
  who: RunAs,
  socket: string,
  relayPort: number,
): Promise<{ ok: boolean; reason: string }> {
  // ignore: no gateway known: it is left out of the targets
  const gw = await c.probes.defaultGateway().catch(() => null);
  const targets: [string, number][] = [
    ["127.0.0.1", 4420],
    ["127.0.0.1", 4421],
    ["127.0.0.1", 4423],
    ...(gw ? [[gw, 53] as [string, number]] : []),
    ["1.1.1.1", 443],
  ];
  const r = await c.probes
    .sandboxNetworkAs(who, { relayPort, socket, targets }, c.connectMs)
    .catch((err: unknown) => ({ kind: "failed" as const, reason: String(err) }));
  if (r.kind === "failed")
    return { ok: false, reason: `A sandbox step could not be started in a network namespace: ${r.reason}.` };
  const ifs = stepInterfaces(r.interfaces);
  if (!ifs.ok) return ifs;
  if (r.self !== "connected")
    return { ok: false, reason: `A sandbox step could not connect to itself on loopback (${r.self}).` };
  // Its own loopback may refuse (nothing listens there); anything else must have no route: a
  // refusal from another host would mean a packet left the namespace.
  const open = r.targets.find((t) =>
    t.target.startsWith("127.")
      ? !/^error (ENETUNREACH|ECONNREFUSED)$/.test(t.outcome)
      : t.outcome !== "error ENETUNREACH",
  );
  if (open) return { ok: false, reason: `A sandbox step on ${open.target}: ${open.outcome}, not unreachable.` };
  if (!/^refused .*unshare failed: Operation not permitted/.test(r.userns))
    return { ok: false, reason: `A sandbox step could create a user namespace of its own (${r.userns}).` };
  if (!/^HTTP\/1\.1 407 /.test(r.relay))
    return { ok: false, reason: `A sandbox step did not reach the egress proxy through its relay (${r.relay}).` };
  return {
    ok: true,
    reason: `A sandbox step sees lo only${ifs.fallback.length ? ` (and the kernel's fallback devices ${ifs.fallback.join(", ")}, down and without an address)` : ""}, reaches itself, is refused ${r.targets.map((t) => t.target).join(", ")}, reaches the egress proxy through its relay, and cannot create a user namespace.`,
  };
}

/**
 * The fallback devices the kernel adds to every new network namespace while a tunnel module is
 * loaded (ipip, ip_gre, ip_vti, ip6_vti, sit, ip6_tunnel, ip6_gre): #337.
 */
export const KERNEL_FALLBACK_DEVICES: ReadonlySet<string> = new Set([
  "tunl0",
  "gre0",
  "gretap0",
  "erspan0",
  "ip_vti0",
  "ip6_vti0",
  "sit0",
  "ip6tnl0",
  "ip6gre0",
]);

const LOOPBACK_ADDRESS = /^(127\.\d+\.\d+\.\d+|::1)\/\d+$/;

/**
 * Whether a step's namespace holds `lo` and nothing that can move a packet: `lo` with loopback
 * addresses only, and anything else a kernel fallback device that is down (no `UP` flag, state
 * `DOWN`) and has no address. Fails closed: any other name, flag, state or address fails, and the
 * reason names what was seen.
 */
export function stepInterfaces(
  interfaces: readonly SandboxInterface[],
): { ok: true; fallback: string[] } | { ok: false; reason: string } {
  const seen = () => interfaces.map((i) => (i.name === "lo" ? "lo" : describeInterface(i))).join(", ") || "none";
  const lo = interfaces.filter((i) => i.name === "lo");
  const others = interfaces.filter((i) => i.name !== "lo");
  const inert = (i: SandboxInterface) =>
    KERNEL_FALLBACK_DEVICES.has(i.name) && !i.flags.includes("UP") && i.state === "DOWN" && i.addresses.length === 0;
  if (lo.length !== 1 || !others.every(inert))
    return {
      ok: false,
      reason: `A sandbox step sees the interfaces ${seen()}, not lo alone or with the kernel's fallback devices down and without an address${interfaces.length && !lo.length ? " (it has no lo)" : ""}.`,
    };
  const foreign = lo[0]!.addresses.filter((a) => !LOOPBACK_ADDRESS.test(a));
  if (foreign.length)
    return { ok: false, reason: `A sandbox step's lo carries ${foreign.join(", ")}, not loopback addresses only.` };
  return { ok: true, fallback: others.map((i) => i.name) };
}

function describeInterface(i: SandboxInterface): string {
  return `${i.name} (${i.flags.includes("UP") ? "UP" : "down"}, state ${i.state}, ${i.addresses.join(" ") || "no address"})`;
}

/**
 * The harness sign-in uid (`claude setup-token` from the plugin page) may reach the egress proxy
 * only (polvo.nft, login_out). Like the sandbox line: the last run slot port must be refused with
 * the firewall's answer. No sign-in uid: the sign-in is not offered, and the line says so.
 */
export async function loginLine(c: LineContext): Promise<IsolationLine> {
  const { probes, o, connectMs } = c;
  const who = o.loginAs ?? null;
  if (!who)
    return line(
      "login-refused",
      true,
      "POLVO_HARNESS_LOGIN_UID is not set: signing in from the page is not offered, so there is no uid to test.",
    );
  const port = allowedPorts(o.config, null).runSlots[1];
  const outcome = await probes.connectAs(who, "127.0.0.1", port, connectMs);
  if (!isFirewallRefusal(outcome))
    return line(
      "login-refused",
      false,
      `Sign-in uid ${who.uid} on 127.0.0.1:${port}: ${describe(outcome)}, which is not a firewall refusal.`,
    );
  return line(
    "login-refused",
    true,
    `Sign-in uid ${who.uid} was refused on 127.0.0.1:${port} (${outcome.code}).`,
  );
}

export async function egressLine(c: LineContext, runAs: RunAs): Promise<IsolationLine> {
  const { probes, o, connectMs } = c;
  if (o.egressPort === null)
    return line("egress-reachable", false, "The egress proxy is not running.");
  const outcome = await probes.connectAs(runAs, "127.0.0.1", o.egressPort, connectMs);
  if (outcome.kind === "connected")
    return line(
      "egress-reachable",
      true,
      `Uid ${runAs.uid} reached the egress proxy on 127.0.0.1:${o.egressPort}.`,
    );
  return line(
    "egress-reachable",
    false,
    `Uid ${runAs.uid} could not reach the egress proxy on 127.0.0.1:${o.egressPort}: ${describe(outcome)}.`,
  );
}
