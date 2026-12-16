// What the self-test's lines share (self-test.ts has the reasons): the ports and folders it knows,
// the line constructors, and how a probe's outcome reads.
import path from "node:path";

import type { EngineConfig } from "../core/context.js";
import { PORT_BASE, PORTS_PER_SLOT } from "../runs/slots.js";
import type { ConnectOutcome, IsolationProbes } from "./probes.js";
import type {
  ComputerCheckId,
  IsolationCheckId,
  IsolationLine,
  IsolationSelfTestOptions,
} from "./self-test.js";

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
  "attachments",
] as const;

/**
 * Files a pool uid may read that it does not own, because they are public by design (agent-computer
 * spike, item 6): the firewall rules the entrypoint writes, the image's uid ranges, the host update
 * helper's `helper.env` and `status.json` (root 0644, bound read-only at /run/polvo-update: a
 * schema, the channel, the repository, and the last update's state, log lines and backup file
 * name; no secret, and the owner chose to let runs read both), and, on the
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
      "/run/polvo-update/helper.env",
      "/run/polvo-update/status.json",
    ].includes(file)
  )
    return true;
  const rel = path.relative(harnessDir, file);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return false;
  const parts = rel.split(path.sep);
  return parts.length >= 2 && !parts[0]!.startsWith(".");
}

/**
 * Candidates for the port that must be refused, tried in order until one binds. Why these: the
 * firewall (`deploy/workspace/polvo.nft`, chain `harness_out`) lets a pool uid reach loopback on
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
      // ignore: not a URL, so there is no test Postgres port to allow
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

export const line = (id: IsolationCheckId, ok: boolean, reason: string): IsolationLine => ({
  id,
  name: NAMES[id],
  ok,
  reason,
});

export const cline = (
  id: ComputerCheckId,
  ok: boolean,
  reason: string,
): IsolationLine<ComputerCheckId> => ({
  id,
  name: COMPUTER_NAMES[id],
  ok,
  reason,
});

/** Rejects after `ms` with "timeout"; the caller treats it as a failure to prove. */
export function bounded<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

export const describe = (o: ConnectOutcome): string =>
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

export const isFirewallRefusal = (o: ConnectOutcome): o is { kind: "error"; code: string } =>
  o.kind === "error" && FIREWALL_CODES.has(o.code);

/** What the line checks share. */
export interface LineContext {
  probes: IsolationProbes;
  o: IsolationSelfTestOptions;
  connectMs: number;
  capsMs: number;
}
