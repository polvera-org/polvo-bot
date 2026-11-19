// The boot self-test of the walls (design 9.3, condition 3): at start, as the first pool uid, the
// engine checks that a child started through the real privilege drop holds no capability, that a
// connection to a loopback port no firewall rule allows is refused, that the name resolvers are
// refused (no DNS), and that the egress proxy is reachable. It tests behaviour instead of trusting `POLVO_WORKSPACE`, which anyone can set.
//
// The result lives in this process's memory only: never written to disk, so a later process
// cannot inherit a pass it did not earn. `run()` again re-tests. Outside the workspace container
// (or with isolation `none`) nothing privileged runs and the answer is "not applicable", never a
// pass. `isolationProven` is the one predicate later steps (autonomy, W11) read.
import type { Logger, RunAs } from "@polvo/kernel";

import type { EngineConfig } from "../core/context.js";
import { PORT_BASE, PORTS_PER_SLOT } from "../runs/slots.js";
import { defaultIsolationProbes } from "./probes.js";
import type { ConnectOutcome, IsolationProbes, ProbeOptions } from "./probes.js";

export type IsolationCheckId =
  "child-caps" | "loopback-refused" | "dns-refused" | "egress-reachable";

export interface IsolationLine {
  id: IsolationCheckId;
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
  /** The uid the checks ran as (the first of `POLVO_AGENT_POOL`). */
  probeUid: number | null;
  /** Why it did not apply, or why it failed before any line. Null otherwise. */
  reason: string | null;
  lines: IsolationLine[];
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
  /** The egress proxy's port, once it listens. Null: there is no proxy. */
  egressPort: number | null;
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

/** Errors a firewall reject produces: `EHOSTUNREACH` for `icmpx admin-prohibited` (spike S1). */
const REFUSAL_CODES = new Set(["EHOSTUNREACH", "ECONNREFUSED", "ENETUNREACH", "EPERM", "EACCES"]);

const NAMES: Record<IsolationCheckId, string> = {
  "child-caps": "A run user's child holds no capability",
  "loopback-refused": "A run user is refused on a loopback port no rule allows",
  "dns-refused": "A run user cannot resolve a name",
  "egress-reachable": "A run user reaches the egress proxy",
};

const line = (id: IsolationCheckId, ok: boolean, reason: string): IsolationLine => ({
  id,
  name: NAMES[id],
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

/** Errors that are the firewall's answer. Not ECONNREFUSED: that one means the packet got through. */
const FIREWALL_CODES = new Set(["EHOSTUNREACH", "ENETUNREACH", "EPERM", "EACCES"]);

/** What the line checks share. */
interface LineContext {
  probes: IsolationProbes;
  o: IsolationSelfTestOptions;
  connectMs: number;
  capsMs: number;
}

function notApplicable(o: IsolationSelfTestOptions): string | null {
  if (o.config.isolation !== "users")
    return "POLVO_ISOLATION is none: agents run as this OS user, so there is no wall to test.";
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

async function refusedLine(c: LineContext, runAs: RunAs): Promise<IsolationLine> {
  const { probes, o, connectMs } = c;
  let ephemeral: [number, number] | null = null;
  try {
    ephemeral = await probes.ephemeralRange();
  } catch {
    ephemeral = null;
  }
  const allowed = allowedPorts(o.config, ephemeral);
  const candidates = REFUSED_PORT_CANDIDATES.filter((p) => allowedBy(p, allowed) === null);
  let listener: Awaited<ReturnType<IsolationProbes["listen"]>> | null = null;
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
    const before = listener.accepted();
    const outcome = await probes.connectAs(runAs, "127.0.0.1", port, connectMs);
    // Whatever the child said, a connection that reached the listener is a hole.
    if (listener.accepted() > before || outcome.kind === "connected")
      return line(
        "loopback-refused",
        false,
        `Uid ${runAs.uid} connected to 127.0.0.1:${port}, a port no rule allows: the firewall is not filtering this uid.`,
      );
    if (outcome.kind === "error" && REFUSAL_CODES.has(outcome.code))
      return line(
        "loopback-refused",
        true,
        `Uid ${runAs.uid} was refused on 127.0.0.1:${port} (${outcome.code}).`,
      );
    if (outcome.kind === "timeout")
      return line(
        "loopback-refused",
        false,
        `Uid ${runAs.uid} got no answer from 127.0.0.1:${port} within ${outcome.ms} ms: a refusal could not be proven.`,
      );
    return line(
      "loopback-refused",
      false,
      `Uid ${runAs.uid} on 127.0.0.1:${port}: ${describe(outcome)}, which is not a firewall refusal.`,
    );
  } finally {
    await listener.close().catch(() => undefined);
  }
}

/**
 * No DNS for a run user (polvo.nft: names are resolved by the egress proxy, never by the run).
 * Each resolver of /etc/resolv.conf (in the container, Docker's 127.0.0.11) must refuse the run
 * user's TCP connection on port 53 with the firewall's answer. TCP is the protocol a port rule
 * could open by accident: Docker moves the resolver to a random port of the ephemeral range,
 * which is how this hole was found (W6). UDP has no allow rule at all. No query is sent, so the
 * line needs no internet; anything short of a firewall refusal fails it.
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
    const outcome = await probes.connectAs(runAs, host, 53, connectMs);
    if (outcome.kind === "connected")
      return line(
        "dns-refused",
        false,
        `Uid ${runAs.uid} connected to the resolver ${host}:53 over TCP: it can resolve names.`,
      );
    if (outcome.kind !== "error" || !FIREWALL_CODES.has(outcome.code))
      return line(
        "dns-refused",
        false,
        `Uid ${runAs.uid} on the resolver ${host}:53: ${describe(outcome)}, which is not a firewall refusal.`,
      );
    refused.push(`${host}:53 (${outcome.code})`);
  }
  return line(
    "dns-refused",
    true,
    `Uid ${runAs.uid} was refused by every resolver over TCP: ${refused.join(", ")}.`,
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
      };
    // One after another: the lines are independent, and a pool uid's children stay few.
    const c: LineContext = { probes, o, connectMs, capsMs };
    const lines = [
      await capsLine(c, runAs),
      await refusedLine(c, runAs),
      await dnsLine(c, runAs),
      await egressLine(c, runAs),
    ];
    const passed = lines.every((l) => l.ok);
    return {
      status: passed ? "passed" : "failed",
      ran: true,
      ranAt: now().toISOString(),
      passed,
      probeUid: runAs.uid,
      reason: null,
      lines,
    };
  }

  return {
    run() {
      inFlight ??= test()
        .catch((err: unknown): IsolationReport => ({
          status: "failed",
          ran: true,
          ranAt: now().toISOString(),
          passed: false,
          probeUid: o.probeAs?.uid ?? null,
          reason: `The self-test stopped: ${err instanceof Error ? err.message : String(err)}.`,
          lines: [],
        }))
        .then((r) => {
          current = r;
          if (r.status === "failed")
            o.log?.error({ lines: r.lines, reason: r.reason }, "isolation self-test FAILED");
          return r;
        })
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },
    report: () => structuredClone(current),
  };
}

/**
 * The one predicate for "this process may rely on its walls" (design 9.3, conditions 1 to 3):
 * isolation is `users`, the workspace entrypoint started the process, and the self-test passed in
 * this process. False for anything else, including a self-test not yet run.
 */
export function isolationProven(
  config: Pick<EngineConfig, "isolation" | "workspaceContainer">,
  selfTest: Pick<IsolationSelfTest, "report"> | null | undefined,
): boolean {
  if (config.isolation !== "users" || config.workspaceContainer !== true || !selfTest) return false;
  const r = selfTest.report();
  return r.status === "passed" && r.passed && r.lines.length > 0 && r.lines.every((l) => l.ok);
}
