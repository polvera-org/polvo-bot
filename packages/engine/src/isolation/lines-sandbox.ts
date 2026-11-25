// The lines of the uids that may reach the egress proxy only (a sandbox slot, the harness sign-in),
// a sandbox step's own network, and a run user's way to the egress proxy.
import type { RunAs } from "@polvo/kernel";

import { allowedPorts, describe, isFirewallRefusal, line } from "./ports.js";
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
 * `lo`, a connection to itself works, the API, the tool and model proxies, the gateway and the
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
  if (r.interfaces.join(",") !== "lo")
    return { ok: false, reason: `A sandbox step sees the interfaces ${r.interfaces.join(", ") || "none"}, not lo alone.` };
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
    reason: `A sandbox step sees lo only, reaches itself, is refused ${r.targets.map((t) => t.target).join(", ")}, reaches the egress proxy through its relay, and cannot create a user namespace.`,
  };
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
