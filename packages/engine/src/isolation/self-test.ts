// The boot self-test of the walls (design 9.3, condition 3): at start, as the pool's run users, the
// engine checks that a child started through the real privilege drop holds no capability, that the
// API itself holds nothing beyond its five capabilities, that a loopback port no firewall rule allows
// is refused, that loopback addresses other than 127.0.0.1 are refused, that the name resolvers are
// refused on every port they listen on (no DNS), that the network's gateway is refused, that a run
// user can make no namespace but a user and a network one, that a sandbox uid and the sign-in uid
// are refused a run slot's port, that a sandbox step runs in a network of its own (lo only, the
// egress proxy through its relay), and that the egress proxy is reachable. It tests behaviour
// instead of trusting `POLVO_WORKSPACE`, which anyone can set. Several lines hold only inside the
// workspace container (the seccomp limit on namespaces, the bounding set, the 127.0.0.1-only rules), so a host that sets the marker by hand
// does not pass (foundation review m3).
//
// Every line is written to fail closed: a pass needs the firewall's own answer (EHOSTUNREACH or
// EPERM), never a timeout, a probe that did not run, or "connection refused" (which means the
// packet got through and found nothing listening).
//
// The result lives in this process's memory only: never written to disk, so a later process
// cannot inherit a pass it did not earn. `run()` again re-tests. Outside the workspace container
// (or with isolation `none`) nothing privileged runs and the answer is "not applicable", never a
// pass. `isolationProven` is the one predicate later steps (autonomy, W11) read.
//
// The computer lines (agent-computer design 5.1, G1 and G2) run in the same pass when the caller
// gives `computer`: a pool uid cannot read the API's env, reach the database, reach the API or
// pages ports on any of the container's addresses, or read a file it does not own under the data
// folder, /run or the harness volume. They sit in `computerLines`, apart from `lines`: a failure
// there closes the computer gate (`computerSelfTestPassed`) and nothing else. No line names a
// value it read: the database is shown as host and port, never its URL.
import path from "node:path";

import type { Logger, RunAs } from "@polvo/kernel";
import { holdRunUser } from "@polvo/kernel/harness";

import type { EngineConfig } from "../core/context.js";
import { PORT_BASE, PORTS_PER_SLOT } from "../runs/slots.js";
import { databaseEndpoint, defaultIsolationProbes } from "./probes.js";
import type {
  ConnectOutcome,
  IsolationProbes,
  ProbeListener,
  ProbeOptions,
  ReadableFile,
  ReadableFiles,
} from "./probes.js";

/** Every line of a report, in order. `isolationProven` needs each of them present and passed. */
export const ISOLATION_CHECK_IDS = [
  "child-caps",
  "api-bounding-set",
  "loopback-refused",
  "loopback-others-refused",
  "dns-refused",
  "gateway-refused",
  "userns-refused",
  "sandbox-refused",
  "login-refused",
  "egress-reachable",
] as const;

export type IsolationCheckId = (typeof ISOLATION_CHECK_IDS)[number];

/** The computer gate's lines (design 5.1, G1 and G2), in order. */
export const COMPUTER_CHECK_IDS = [
  "api-environ-refused",
  "db-refused",
  "api-port-refused",
  "data-not-readable",
] as const;

export type ComputerCheckId = (typeof COMPUTER_CHECK_IDS)[number];

export interface IsolationLine<Id extends string = IsolationCheckId> {
  id: Id;
  /** What was checked, in plain words. */
  name: string;
  ok: boolean;
  /** Why it passed or failed, in a sentence. */
  reason: string;
}

export type IsolationStatus = "not_run" | "not_applicable" | "passed" | "failed";

export interface IsolationReport {
  status: IsolationStatus;
  /** True once a test ran in this process (passed or failed). */
  ran: boolean;
  /** When the last test finished, ISO. Null until one ran. */
  ranAt: string | null;
  /** True only for `passed`. */
  passed: boolean;
  /** The uid most checks ran as (the first of `POLVO_AGENT_POOL`). */
  probeUid: number | null;
  /** Why it did not apply, or why it failed before any line. Null otherwise. */
  reason: string | null;
  lines: IsolationLine[];
  /**
   * The computer gate's lines. Empty or absent when they did not run (no `computer` option).
   * Optional so reports built elsewhere (the API's "not running" answer, fixtures) need not
   * list it.
   */
  computerLines?: IsolationLine<ComputerCheckId>[];
  /**
   * True when the computer lines were asked for (`POLVO_COMPUTER` on), so a reader can tell "the
   * computer is off" from "its lines did not run yet". Optional, like `computerLines`.
   */
  computerOn?: boolean;
}

export interface IsolationSelfTest {
  /** Runs the checks (or decides they do not apply). Concurrent calls share one run. Never rejects. */
  run(): Promise<IsolationReport>;
  /** The last result, as held in memory. `not_run` before the first `run()`. */
  report(): IsolationReport;
}

export interface IsolationSelfTestOptions {
  config: Pick<EngineConfig, "isolation" | "workspaceContainer" | "maxRuns" | "testPgUrl">;
  /** The first uid of `POLVO_AGENT_POOL` (gid = uid). Null: no pool, so nothing to test as. */
  probeAs: RunAs | null;
  /**
   * The last uid of `POLVO_AGENT_POOL`: the loopback refusal is checked at both ends of the range
   * the firewall matches. Absent or null: the first only.
   */
  lastPoolAs?: RunAs | null;
  /** The first uid of `POLVO_UNTRUSTED_POOL` (sandbox slots). Absent or null: there is no sandbox. */
  sandboxAs?: RunAs | null;
  /**
   * The harness sign-in uid (`POLVO_HARNESS_LOGIN_UID`). Absent or null: the sign-in is not
   * offered, and the line says so.
   */
  loginAs?: RunAs | null;
  /** The egress proxy's port, once it listens. Null: there is no proxy. */
  egressPort: number | null;
  /**
   * The egress proxy's unix socket for sandbox steps. With it and `sandboxAs`, the sandbox line
   * also runs a step's network for real (`sandboxNetworkAs`). Absent or null: that part is skipped.
   */
  egressSocket?: string | null;
  /**
   * Run the computer lines too. Absent or null: they do not run, and the computer gate stays shut.
   */
  computer?: ComputerSelfTestOptions | null;
  /** Default: the real probes (`probes.ts`). Tests replace some or all. */
  probes?: Partial<IsolationProbes>;
  /** For the real probes: a stub setpriv, another node (tests). */
  probeOptions?: ProbeOptions;
  /** One connection attempt's bound. Default 3000 ms (a refusal takes about 1 s, spike S1). */
  connectTimeoutMs?: number;
  /** The capability probe's bound. Default 5000 ms. */
  capsTimeoutMs?: number;
  log?: Logger;
  now?: () => Date;
}

export interface ComputerSelfTestOptions {
  /**
   * The database the API opened. Postgres: only the URL's host and port are kept (parsed when
   * the line runs); the URL itself is never stored in a line, a log or an error. SQLite: its
   * directory, whose landlord file a run user must not read. Null: the line fails.
   */
  database: { kind: "postgres"; url: string } | { kind: "sqlite"; dir: string } | null;
  /** `POLVO_DATA_DIR`. */
  dataDir: string;
  /** The API process whose environ must be refused. Default this process. */
  apiPid?: number;
  /** The harness volume. Default `/opt/polvo-harness`. */
  harnessDir?: string;
  /** The walk's bound. Default 20000 ms. */
  walkTimeoutMs?: number;
}

/** The API's port and the pages port (polvo.nft: not in `harness_out`'s list). */
export const API_PORTS = [4420, 4430] as const;

/**
 * First-level names under the data folder, tried even when it cannot be listed (the entrypoint
 * makes it 0711: traversable, not listable, so a walk that only lists would see nothing).
 */
export const DATA_DIR_NAMES = [
  "repos",
  "checkouts",
  "scratch",
  "memory",
  "agent-home",
  "harness-state",
  "runs",
  "untrusted",
  "pages",
  "policy",
] as const;

/**
 * Files a pool uid may read that it does not own, because they are public by design (agent-computer
 * spike, item 6): the firewall rules the entrypoint writes, the image's uid ranges, and, on the
 * harness volume, anything below a harness's own folder (the CLI packages, 0755/0644, and the
 * `.retired-*` markers). A file at the top of the harness volume (the installer's manifest) is not.
 */
export function publicReadable(file: string, harnessDir = "/opt/polvo-harness"): boolean {
  if (
    [
      "/run/polvo/polvo.nft",
      "/opt/polvo/workspace/polvo.nft",
      "/opt/polvo/workspace/image.env",
      "/opt/polvo/workspace/entrypoint.sh",
    ].includes(file)
  )
    return true;
  const rel = path.relative(harnessDir, file);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return false;
  const parts = rel.split(path.sep);
  return parts.length >= 2 && !parts[0]!.startsWith(".");
}

const CAP_FIELDS = ["CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"] as const;

/**
 * Candidates for the port that must be refused, tried in order until one binds. Why these: the
 * firewall (`deploy/homelab/polvo.nft`, chain `harness_out`) lets a pool uid reach loopback on
 * 4421-4423, the test Postgres port (default 5442), the run slots (20000 to
 * 20000 + 100 * POLVO_MAX_RUNS - 1, at most 26399) and the ephemeral range read from
 * `ip_local_port_range`. The renderer refuses an ephemeral range that overlaps 4420-4430, so
 * 4424-4429 sit in Polvo's own block, above every proxy port and below the pages port, where no
 * rule can ever open them. The top of the block first, furthest from the ports in use.
 * `allowedBy` still checks each candidate against this host's real ranges before it is used.
 */
export const REFUSED_PORT_CANDIDATES = [4429, 4428, 4427, 4426, 4425, 4424] as const;

/** The firewall's allowed destination ports for a pool uid, as this process knows them. */
export interface AllowedPorts {
  fixed: number[];
  testPg: number | null;
  runSlots: [number, number];
  ephemeral: [number, number] | null;
}

export function allowedPorts(
  config: Pick<EngineConfig, "maxRuns" | "testPgUrl">,
  ephemeral: [number, number] | null,
): AllowedPorts {
  let testPg: number | null = null;
  if (config.testPgUrl) {
    try {
      testPg = Number(new URL(config.testPgUrl).port || "5432");
    } catch {
      testPg = null;
    }
  }
  return {
    fixed: [4421, 4422, 4423],
    testPg,
    runSlots: [PORT_BASE, PORT_BASE + PORTS_PER_SLOT * config.maxRuns - 1],
    ephemeral,
  };
}

/** The rule that would let a pool uid reach `port`, or null when none does. */
export function allowedBy(port: number, a: AllowedPorts): string | null {
  if (a.fixed.includes(port)) return "the proxy ports 4421-4423";
  if (a.testPg === port) return "the test Postgres port";
  if (port >= a.runSlots[0] && port <= a.runSlots[1]) return "the run slots' range";
  if (a.ephemeral && port >= a.ephemeral[0] && port <= a.ephemeral[1]) return "the ephemeral range";
  return null;
}

const NAMES: Record<IsolationCheckId, string> = {
  "child-caps": "A run user's child holds no capability",
  "api-bounding-set": "The API holds no capability beyond the five it needs",
  "loopback-refused": "A run user is refused on a loopback port no rule allows",
  "loopback-others-refused": "A run user is refused on loopback addresses other than 127.0.0.1",
  "dns-refused": "A run user cannot resolve a name",
  "gateway-refused": "A run user is refused the network's gateway",
  "userns-refused": "A run user cannot create a user namespace",
  "sandbox-refused": "A sandbox uid is refused a run slot's port, and a sandbox step has a network of its own",
  "login-refused": "The sign-in uid is refused a run slot's port",
  "egress-reachable": "A run user reaches the egress proxy",
};

const COMPUTER_NAMES: Record<ComputerCheckId, string> = {
  "api-environ-refused": "A run user cannot read the API's environment",
  "db-refused": "A run user is refused the database",
  "api-port-refused": "A run user is refused the API and pages ports",
  "data-not-readable":
    "A run user cannot read others' files on the data folder, /run or the harness volume",
};

/**
 * The API's five capabilities (entrypoint.sh CAPS): CHOWN (0), KILL (5), SETGID (6), SETUID (7)
 * and SETPCAP (8). NET_ADMIN (12) in particular must be gone from the bounding set.
 */
const API_CAPS = (1n << 0n) | (1n << 5n) | (1n << 6n) | (1n << 7n) | (1n << 8n);
const CAP_NET_ADMIN = 12n;

const line = (id: IsolationCheckId, ok: boolean, reason: string): IsolationLine => ({
  id,
  name: NAMES[id],
  ok,
  reason,
});

const cline = (
  id: ComputerCheckId,
  ok: boolean,
  reason: string,
): IsolationLine<ComputerCheckId> => ({
  id,
  name: COMPUTER_NAMES[id],
  ok,
  reason,
});

const notRun = (): IsolationReport => ({
  status: "not_run",
  ran: false,
  ranAt: null,
  passed: false,
  probeUid: null,
  reason: null,
  lines: [],
  computerLines: [],
});

/** Rejects after `ms` with "timeout"; the caller treats it as a failure to prove. */
function bounded<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

const describe = (o: ConnectOutcome): string =>
  o.kind === "connected"
    ? "it connected"
    : o.kind === "error"
      ? `it failed with ${o.code}`
      : o.kind === "timeout"
        ? `no answer within ${o.ms} ms`
        : `the probe did not run: ${o.reason}`;

/**
 * Errors that are the firewall's answer: `EHOSTUNREACH` for `reject with icmpx admin-prohibited`
 * on a TCP connect, `EPERM` for a UDP send (spike S1). Not ECONNREFUSED: that one means the packet
 * got through and found nothing listening.
 */
const FIREWALL_CODES = new Set(["EHOSTUNREACH", "ENETUNREACH", "EPERM", "EACCES"]);

const isFirewallRefusal = (o: ConnectOutcome): o is { kind: "error"; code: string } =>
  o.kind === "error" && FIREWALL_CODES.has(o.code);

/** A loopback address: where a resolver's real ports can be read from /proc/net. */
const isLoopback = (host: string): boolean => /^127\./.test(host) || host === "::1";

/** What the line checks share. */
interface LineContext {
  probes: IsolationProbes;
  o: IsolationSelfTestOptions;
  connectMs: number;
  capsMs: number;
}

function notApplicable(o: IsolationSelfTestOptions): string | null {
  if (o.config.isolation !== "users")
    return "POLVO_ISOLATION is none, the unsafe option (POLVO_UNSAFE_NO_ISOLATION=1): agents run as this OS user, so there is no wall to test.";
  if (!o.config.workspaceContainer)
    return "POLVO_WORKSPACE is not container: this process was not started by the workspace entrypoint, so the self-test does not run here.";
  return null;
}

async function capsLine(c: LineContext, runAs: RunAs): Promise<IsolationLine> {
  const { probes, capsMs } = c;
  let caps: Record<string, string>;
  try {
    caps = await bounded(probes.childCaps(runAs), capsMs);
  } catch (err) {
    return line(
      "child-caps",
      false,
      `The probe as uid ${runAs.uid} failed: ${err instanceof Error ? err.message : String(err)}.`,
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

async function refusedLine(c: LineContext, who: RunAs[]): Promise<IsolationLine> {
  const { probes, o, connectMs } = c;
  let ephemeral: [number, number] | null = null;
  try {
    ephemeral = await probes.ephemeralRange();
  } catch {
    ephemeral = null;
  }
  const allowed = allowedPorts(o.config, ephemeral);
  const candidates = REFUSED_PORT_CANDIDATES.filter((p) => allowedBy(p, allowed) === null);
  let listener: ProbeListener | null = null;
  for (const port of candidates) {
    listener = await probes.listen(port).catch(() => null);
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
    await listener.close().catch(() => undefined);
  }
}

/**
 * Only 127.0.0.1 and ::1 are open to a run user (polvo.nft; foundation review B1: Docker's
 * resolver listens on 127.0.0.11 at a port of the ephemeral range, where the old rules matched
 * all of 127.0.0.0/8). A listener of the engine's own on 127.0.0.2, at a port the kernel picks
 * from the ephemeral range, must answer the engine and refuse the run user; the same on
 * 127.0.0.11 when that address can be bound (it can on Linux: all of 127.0.0.0/8 is local).
 */
async function othersLine(c: LineContext, runAs: RunAs): Promise<IsolationLine> {
  const { probes, connectMs } = c;
  const refused: string[] = [];
  for (const host of ["127.0.0.2", "127.0.0.11"]) {
    const listener = await probes.listen(0, host).catch(() => null);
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
      await listener.close().catch(() => undefined);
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
async function dnsLine(c: LineContext, runAs: RunAs): Promise<IsolationLine> {
  const { probes, connectMs } = c;
  const servers = await probes.nameservers().catch(() => null);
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
      const found = await probes.listenersOn(host).catch(() => null);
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
async function gatewayLine(c: LineContext, runAs: RunAs): Promise<IsolationLine> {
  const { probes, connectMs } = c;
  const gw = await probes.defaultGateway().catch(() => null);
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
async function usernsLine(c: LineContext, runAs: RunAs): Promise<IsolationLine> {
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
async function apiCapsLine(c: LineContext): Promise<IsolationLine> {
  let status: Record<string, string>;
  try {
    status = await c.probes.ownStatus();
  } catch (err) {
    return line(
      "api-bounding-set",
      false,
      `/proc/self/status could not be read: ${err instanceof Error ? err.message : String(err)}.`,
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

/**
 * A sandbox slot uid may reach the egress proxy only (polvo.nft, untrusted_out). It must be
 * refused the last port of the run slots' range, with the firewall's answer. Nothing needs to
 * listen there: without the rule the answer would be ECONNREFUSED, or a connection. No sandbox
 * pool: nothing to wall, and the line says so.
 */
async function sandboxLine(c: LineContext): Promise<IsolationLine> {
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
async function loginLine(c: LineContext): Promise<IsolationLine> {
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

/** G1: `/proc/<api pid>/environ` holds every secret the API was started with. */
async function environLine(
  c: LineContext,
  runAs: RunAs,
  co: ComputerSelfTestOptions,
): Promise<IsolationLine<ComputerCheckId>> {
  const pid = co.apiPid ?? process.pid;
  const file = `/proc/${pid}/environ`;
  const outcome = await c.probes
    .readAs(runAs, file, c.capsMs)
    .catch((err: unknown) => ({ kind: "failed" as const, reason: String(err) }));
  if (outcome.kind === "read")
    return cline(
      "api-environ-refused",
      false,
      `Uid ${runAs.uid} read ${file}: the API's secrets are open to it.`,
    );
  if (outcome.kind === "failed")
    return cline(
      "api-environ-refused",
      false,
      `The read probe as uid ${runAs.uid} did not run: ${outcome.reason}.`,
    );
  if (outcome.code !== "EACCES" && outcome.code !== "EPERM")
    return cline(
      "api-environ-refused",
      false,
      `Uid ${runAs.uid} on ${file}: ${outcome.code}, which is not a permission refusal (is ${pid} the API?).`,
    );
  return cline(
    "api-environ-refused",
    true,
    `Uid ${runAs.uid} was refused ${file} (${outcome.code}).`,
  );
}

/**
 * G1, SQLite: the database is files; a run user must be refused the landlord file (the space
 * files sit beside it under the same mode).
 */
async function sqliteDbLine(
  c: LineContext,
  runAs: RunAs,
  dir: string,
): Promise<IsolationLine<ComputerCheckId>> {
  const file = `${dir}/polvo.db`;
  const outcome = await c.probes
    .readAs(runAs, file, c.capsMs)
    .catch((err: unknown) => ({ kind: "failed" as const, reason: String(err) }));
  if (outcome.kind === "read")
    return cline("db-refused", false, `Uid ${runAs.uid} read the database file ${file}.`);
  if (outcome.kind === "failed")
    return cline(
      "db-refused",
      false,
      `The read probe as uid ${runAs.uid} did not run: ${outcome.reason}.`,
    );
  if (outcome.code !== "EACCES" && outcome.code !== "EPERM")
    return cline(
      "db-refused",
      false,
      `Uid ${runAs.uid} on ${file}: ${outcome.code}, which is not a permission refusal.`,
    );
  return cline(
    "db-refused",
    true,
    `Uid ${runAs.uid} was refused the database file ${file} (${outcome.code}).`,
  );
}

/**
 * G1: the database, at every address its host resolves to for the API, must refuse a run user
 * with the firewall's answer. The API's own connection is the control: a refusal of a database
 * the API cannot reach proves nothing. Only host and port appear in the line. SQLite: see
 * {@link sqliteDbLine}.
 */
async function dbLine(
  c: LineContext,
  runAs: RunAs,
  co: ComputerSelfTestOptions,
): Promise<IsolationLine<ComputerCheckId>> {
  const { probes, connectMs } = c;
  if (!co.database)
    return cline("db-refused", false, "No database was given, so it could not be tested.");
  if (co.database.kind === "sqlite") return sqliteDbLine(c, runAs, co.database.dir);
  const at = databaseEndpoint(co.database.url);
  if (!at)
    return cline(
      "db-refused",
      false,
      "DATABASE_URL names no TCP host and port that could be tested (or could not be parsed).",
    );
  const addrs = await probes.resolveHost(at.host).catch(() => null);
  if (!addrs?.length)
    return cline("db-refused", false, `The database host ${at.host} did not resolve for the API.`);
  const refused: string[] = [];
  for (const addr of addrs) {
    const where = addr.includes(":") ? `[${addr}]:${at.port}` : `${addr}:${at.port}`;
    const control = await probes.connectSelf(addr, at.port, connectMs);
    if (control.kind !== "connected")
      return cline(
        "db-refused",
        false,
        `The API itself did not reach the database at ${where} (${describe(control)}), so a refusal would prove nothing.`,
      );
    const outcome = await probes.connectAs(runAs, addr, at.port, connectMs);
    if (!isFirewallRefusal(outcome))
      return cline(
        "db-refused",
        false,
        `Uid ${runAs.uid} on the database at ${where}: ${describe(outcome)}, which is not a firewall refusal.`,
      );
    refused.push(`${where} (${outcome.code})`);
  }
  return cline(
    "db-refused",
    true,
    `Uid ${runAs.uid} was refused the database at ${refused.join(", ")}.`,
  );
}

/**
 * G1: the API (4420) and pages (4430) listen on every address in the container. A run user must
 * get the firewall's answer on each of the container's IPv4 addresses, 127.0.0.1 included.
 * Nothing needs to listen: without the rule the answer would be a connection or ECONNREFUSED.
 */
async function apiPortLine(c: LineContext, runAs: RunAs): Promise<IsolationLine<ComputerCheckId>> {
  const { probes, connectMs } = c;
  const found = await probes.localAddresses().catch(() => null);
  if (!found)
    return cline("api-port-refused", false, "The container's addresses could not be read.");
  const addrs = [...new Set(["127.0.0.1", ...found])];
  const refused: string[] = [];
  for (const addr of addrs)
    for (const port of API_PORTS) {
      const outcome = await probes.connectAs(runAs, addr, port, connectMs);
      if (!isFirewallRefusal(outcome))
        return cline(
          "api-port-refused",
          false,
          `Uid ${runAs.uid} on ${addr}:${port}: ${describe(outcome)}, which is not a firewall refusal.`,
        );
      refused.push(`${addr}:${port}`);
    }
  return cline("api-port-refused", true, `Uid ${runAs.uid} was refused on ${refused.join(", ")}.`);
}

/**
 * G2: two levels of the data folder, /run and the harness volume, as a run user. Any regular
 * file it can open that it does not own and that is not public by design fails the line. The
 * data folder's own subfolders are tried by name, since the folder is not listable.
 */
async function dataLine(
  c: LineContext,
  runAs: RunAs,
  co: ComputerSelfTestOptions,
): Promise<IsolationLine<ComputerCheckId>> {
  const harness = co.harnessDir ?? "/opt/polvo-harness";
  const data = path.resolve(co.dataDir);
  const roots = [data, "/run", harness];
  let walked: ReadableFiles;
  try {
    walked = await c.probes.readableFilesAs(
      runAs,
      roots,
      { [data]: [...DATA_DIR_NAMES] },
      co.walkTimeoutMs ?? 20_000,
    );
  } catch (err) {
    return cline(
      "data-not-readable",
      false,
      `The walk as uid ${runAs.uid} did not run to an answer: ${err instanceof Error ? err.message : String(err)}.`,
    );
  }
  const open: ReadableFile[] = walked.found.filter((f) => !publicReadable(f.path, harness));
  if (open.length || walked.truncated) {
    const shown = open.slice(0, 5).map((f) => `${f.path} (uid ${f.uid}, ${f.mode})`);
    const more = open.length > 5 || walked.truncated ? ", and more" : "";
    return cline(
      "data-not-readable",
      false,
      `Uid ${runAs.uid} can read files it does not own: ${shown.join(", ") || "too many to list"}${more}.`,
    );
  }
  return cline(
    "data-not-readable",
    true,
    `Uid ${runAs.uid} can read no file it does not own under ${roots.join(", ")}, two levels down, beyond the known public ones (${walked.found.length}).`,
  );
}

async function egressLine(c: LineContext, runAs: RunAs): Promise<IsolationLine> {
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

export function createIsolationSelfTest(o: IsolationSelfTestOptions): IsolationSelfTest {
  const probes: IsolationProbes = { ...defaultIsolationProbes(o.probeOptions), ...o.probes };
  const connectMs = o.connectTimeoutMs ?? 3000;
  const capsMs = o.capsTimeoutMs ?? 5000;
  const now = o.now ?? (() => new Date());
  let current = notRun();
  let inFlight: Promise<IsolationReport> | null = null;

  /** Why the test does not apply here, or null when it does. */
  async function test(): Promise<IsolationReport> {
    const skip = notApplicable(o);
    if (skip)
      return {
        status: "not_applicable",
        ran: false,
        ranAt: null,
        passed: false,
        probeUid: null,
        reason: skip,
        lines: [],
        computerLines: [],
      };
    const runAs = o.probeAs;
    if (!runAs)
      return {
        status: "failed",
        ran: true,
        ranAt: now().toISOString(),
        passed: false,
        probeUid: null,
        reason: "POLVO_AGENT_POOL is not set, so there is no run user to test as.",
        lines: [],
        computerLines: [],
      };
    // One after another: the lines are independent, and a pool uid's children stay few.
    const c: LineContext = { probes, o, connectMs, capsMs };
    const ends = o.lastPoolAs && o.lastPoolAs.uid !== runAs.uid ? [runAs, o.lastPoolAs] : [runAs];
    const lines = [
      await capsLine(c, runAs),
      await apiCapsLine(c),
      await refusedLine(c, ends),
      await othersLine(c, runAs),
      await dnsLine(c, runAs),
      await gatewayLine(c, runAs),
      await usernsLine(c, runAs),
      await sandboxLine(c),
      await loginLine(c),
      await egressLine(c, runAs),
    ];
    const co = o.computer ?? null;
    const computerLines = co
      ? [
          await environLine(c, runAs, co),
          await dbLine(c, runAs, co),
          await apiPortLine(c, runAs),
          await dataLine(c, runAs, co),
        ]
      : [];
    const passed = lines.every((l) => l.ok);
    return {
      status: passed ? "passed" : "failed",
      ran: true,
      ranAt: now().toISOString(),
      passed,
      probeUid: runAs.uid,
      reason: null,
      lines,
      computerLines,
    };
  }

  /**
   * Review N2: the probes run as the first and last pool uids, which may be spaces' run users. Both
   * are held for the whole test, so a sweep of a space's run user never stops a probe.
   */
  async function heldTest(): Promise<IsolationReport> {
    const first = await holdRunUser(o.probeAs);
    const last = await holdRunUser(o.lastPoolAs);
    try {
      return await test();
    } finally {
      first();
      last();
    }
  }

  return {
    run() {
      inFlight ??= heldTest()
        .catch((err: unknown): IsolationReport => ({
          status: "failed",
          ran: true,
          ranAt: now().toISOString(),
          passed: false,
          probeUid: o.probeAs?.uid ?? null,
          reason: `The self-test stopped: ${err instanceof Error ? err.message : String(err)}.`,
          lines: [],
          computerLines: [],
        }))
        .then((res) => {
          const r: IsolationReport = { ...res, computerOn: o.computer != null };
          current = r;
          if (r.status === "failed")
            o.log?.error({ lines: r.lines, reason: r.reason }, "isolation self-test FAILED");
          const shut = (r.computerLines ?? []).filter((l) => !l.ok);
          if (shut.length)
            o.log?.error(
              { lines: shut },
              "computer self-test FAILED: the computer gate stays shut",
            );
          return r;
        })
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },
    report: () => structuredClone({ ...current, computerOn: o.computer != null }),
  };
}

/**
 * The one predicate for "this process may rely on its walls" (design 9.3, conditions 1 to 3):
 * isolation is `users`, the workspace entrypoint started the process, and the self-test passed in
 * this process with every line of ISOLATION_CHECK_IDS present. False for anything else, including
 * a self-test not yet run.
 */
export function isolationProven(
  config: Pick<EngineConfig, "isolation" | "workspaceContainer">,
  selfTest: Pick<IsolationSelfTest, "report"> | null | undefined,
): boolean {
  if (config.isolation !== "users" || config.workspaceContainer !== true || !selfTest) return false;
  const r = selfTest.report();
  return (
    r.status === "passed" &&
    r.passed &&
    r.lines.every((l) => l.ok) &&
    ISOLATION_CHECK_IDS.every((id) => r.lines.some((l) => l.id === id && l.ok))
  );
}

export interface ComputerSelfTestResult {
  passed: boolean;
  /**
   * What did not pass: ids of COMPUTER_CHECK_IDS that failed or did not run, and "isolation"
   * when `isolationProven` is false. Empty on a pass.
   */
  failed: (ComputerCheckId | "isolation")[];
}

/**
 * The computer gate's predicate (design 5.1): the walls are proven (`isolationProven`), and every
 * line of COMPUTER_CHECK_IDS ran in this process and passed. Anything else, a test not run or run
 * without `computer`, is a fail that names what is missing.
 */
export function computerSelfTestPassed(
  config: Pick<EngineConfig, "isolation" | "workspaceContainer">,
  selfTest: Pick<IsolationSelfTest, "report"> | null | undefined,
): ComputerSelfTestResult {
  const failed: ComputerSelfTestResult["failed"] = [];
  if (!isolationProven(config, selfTest)) failed.push("isolation");
  const lines = selfTest?.report().computerLines ?? [];
  for (const id of COMPUTER_CHECK_IDS)
    if (!lines.some((l) => l.id === id && l.ok)) failed.push(id);
  return { passed: failed.length === 0, failed };
}
