// The boot self-test of the walls (design 9.3, condition 3): at start, as the pool's run users, the
// engine checks that a child started through the real privilege drop holds no capability, that the
// API itself holds nothing beyond its five capabilities, that a loopback port no firewall rule allows
// is refused, that loopback addresses other than 127.0.0.1 are refused, that the name resolvers are
// refused on every port they listen on (no DNS), that the network's gateway is refused, that a run
// user can make no namespace but a user and a network one, that a sandbox uid and the sign-in uid
// are refused a run slot's port, that a sandbox step runs in a network of its own (lo the only
// usable interface, any kernel fallback tunnel device down and without an address, the egress
// proxy through its relay), and that the egress proxy is reachable. It tests behaviour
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
// pass. `isolationProof` turns it into the launcher's capabilities, which the gates (autonomy,
// W11, and the computer) read; `isolationProven` and `computerSelfTestPassed` are its two halves.
//
// The computer lines (agent-computer design 5.1, G1 and G2) run in the same pass when the caller
// gives `computer`: a pool uid cannot read the API's env, reach the database, reach the API or
// pages ports on any of the container's addresses, or read a file it does not own under the data
// folder, /run or the harness volume. They sit in `computerLines`, apart from `lines`: a failure
// there closes the computer gate (`computer` in `isolationProof`) and nothing else. No line names a
// value it read: the database is shown as host and port, never its URL.
import { errorMessage } from "@polvo/base";
import type { Logger, RunAs } from "@polvo/kernel";
import type { Capability, LauncherCapabilities } from "@polvo/kernel/harness";

import type { EngineConfig } from "../core/context.js";
import { apiPortLine, dataLine, dbLine, environLine } from "./lines-computer.js";
import { egressLine, loginLine, sandboxLine } from "./lines-sandbox.js";
import {
  apiCapsLine,
  capsLine,
  dnsLine,
  gatewayLine,
  othersLine,
  refusedLine,
  usernsLine,
} from "./lines-walls.js";
import type { LineContext } from "./ports.js";
import { defaultIsolationProbes } from "./probes.js";
import type { IsolationProbes, ProbeOptions } from "./probes.js";

export {
  API_PORTS,
  DATA_DIR_NAMES,
  REFUSED_PORT_CANDIDATES,
  allowedBy,
  allowedPorts,
  publicReadable,
  type AllowedPorts,
} from "./ports.js";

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
  /** For the real probes: the launcher they start through, another node (tests). */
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

function notApplicable(o: IsolationSelfTestOptions): string | null {
  if (o.config.isolation !== "users")
    return "POLVO_ISOLATION is none, the unsafe option (POLVO_UNSAFE_NO_ISOLATION=1): agents run as this OS user, so there is no wall to test.";
  if (!o.config.workspaceContainer)
    return "POLVO_WORKSPACE is not container: this process was not started by the workspace entrypoint, so the self-test does not run here.";
  return null;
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

  // Review N2: the probes run as the first and last pool uids, which may be spaces' run users. Each
  // probe is a launcher `exec` as its uid, which the launcher holds until the probe has ended, so a
  // sweep of a space's run user never stops one.
  return {
    run() {
      inFlight ??= test()
        .catch((err: unknown): IsolationReport => ({
          status: "failed",
          ran: true,
          ranAt: now().toISOString(),
          passed: false,
          probeUid: o.probeAs?.uid ?? null,
          reason: `The self-test stopped: ${errorMessage(err)}.`,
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

/** Why the walls are not proven, for each cause the host can have. Shown under the agent's switch. */
export const ISOLATION_NONE_REASON =
  "This server runs agents without isolation (POLVO_ISOLATION=none), so they always ask.";
export const NOT_IN_CONTAINER_REASON =
  "This server does not run in polvo's workspace container, so agents always ask.";
export const SELF_TEST_NOT_PASSED_REASON =
  "The isolation self-test has not passed on this server (polvo verify), so agents always ask.";

/**
 * What the self-test proves, as the local launcher's capabilities (`LocalLauncher.prove`): the
 * host calls it on every `capabilities()`, so a later run of the self-test (`polvo verify`) opens
 * or shuts the gates at once. `isolation` is `isolationProven`, with the cause the host has as
 * its reason; `computer` is `computerSelfTestPassed`, naming what did not pass. `selfTest` null:
 * nothing was tested (a host without the self-test, test engines), so isolation is never proven.
 */
export function isolationProof(
  config: Pick<EngineConfig, "isolation" | "workspaceContainer">,
  selfTest: Pick<IsolationSelfTest, "report"> | null | undefined,
): Pick<LauncherCapabilities, "isolation" | "computer"> {
  const isolation: Capability = isolationProven(config, selfTest)
    ? { ok: true, reason: null }
    : {
        ok: false,
        reason:
          config.isolation !== "users"
            ? ISOLATION_NONE_REASON
            : config.workspaceContainer !== true
              ? NOT_IN_CONTAINER_REASON
              : SELF_TEST_NOT_PASSED_REASON,
      };
  const c = computerSelfTestPassed(config, selfTest);
  const computer: Capability = c.passed
    ? { ok: true, reason: null }
    : {
        ok: false,
        reason: `The computer self-test has not passed on this server (polvo verify): ${c.failed.join(", ")}.`,
      };
  return { isolation, computer };
}
