// The gates as they read the launcher's capabilities (01-launcher spec, 2e): for each state a
// server can be in, what the switch says, and what "Work without asking", a run on the space's
// own sign-in and the agent's computer decide. Every sentence is pinned as the owner reads it.
// The launcher is the real local one, proven as apps/api compose.ts proves it.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";
import { createLocalLauncher } from "@polvo/kernel/harness";

import type { EngineConfig } from "../../src/core/context.js";
import {
  COMPUTER_CHECK_IDS,
  ISOLATION_CHECK_IDS,
  isolationProof,
  type IsolationReport,
} from "../../src/isolation/index.js";
import { decideAutonomy, hostAutonomy, type AutonomyDecision } from "../../src/runs/autonomy.js";
import { decideComputer, type ComputerDecision } from "../../src/runs/computer.js";

const root = mkdtempSync(path.join(tmpdir(), "polvo-capability-gates-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const folders = ["checkouts/s1", "agent-home/a", "runs/r1"].map((p) => {
  const d = path.join(root, p);
  mkdirSync(d, { recursive: true });
  return d;
});

const line = <Id extends string>(id: Id, ok = true) => ({ id, name: id, ok, reason: ok ? "ok" : "it failed" });
const report = (over: Partial<IsolationReport> = {}): IsolationReport => ({
  status: "passed",
  ran: true,
  ranAt: "2026-11-26T00:00:00.000Z",
  passed: true,
  probeUid: 61001,
  reason: null,
  lines: ISOLATION_CHECK_IDS.map((id) => line(id)),
  computerLines: COMPUTER_CHECK_IDS.map((id) => line(id)),
  computerOn: true,
  ...over,
});
const NOT_RUN: IsolationReport = {
  status: "not_run",
  ran: false,
  ranAt: null,
  passed: false,
  probeUid: null,
  reason: null,
  lines: [],
  computerLines: [],
};

type Host = Pick<EngineConfig, "isolation" | "workspaceContainer">;
const CONTAINER: Host = { isolation: "users", workspaceContainer: true };

interface State {
  name: string;
  host: Host;
  /** The self-test's last report. Undefined: the host never proved the launcher. */
  report?: IsolationReport;
}

const STATES: State[] = [
  {
    name: "isolation none (a Mac in development)",
    host: { isolation: "none", workspaceContainer: false },
    report: { ...NOT_RUN, status: "not_applicable", reason: "POLVO_ISOLATION is none" },
  },
  { name: "users, proven", host: CONTAINER, report: report() },
  {
    name: "users, the self-test failed",
    host: CONTAINER,
    report: report({
      status: "failed",
      passed: false,
      lines: ISOLATION_CHECK_IDS.map((id) => line(id, id !== "loopback-refused")),
    }),
  },
  {
    name: "users, the computer self-test failed",
    host: CONTAINER,
    report: report({ computerLines: COMPUTER_CHECK_IDS.map((id) => line(id, id !== "db-refused")) }),
  },
  { name: "users, the self-test not run yet", host: CONTAINER, report: NOT_RUN },
  { name: "not checked: nothing proved the launcher", host: CONTAINER },
];

/** The launcher as compose.ts makes it: proven from the config and the self-test's live report. */
function launcherFor(s: State) {
  const launcher = createLocalLauncher();
  const r = s.report;
  if (r) launcher.prove(() => isolationProof(s.host, { report: () => r }));
  return launcher;
}

interface Answers {
  /** The text under the agent's switch (`autonomyHost`): null when the switch is available. */
  hint: string | null;
  /** Claude Code with the run's model proxy grant. */
  autonomy: AutonomyDecision;
  /** Codex on the space's own sign-in, with no grant (the owner's exception to condition 7). */
  ownSignIn: AutonomyDecision;
  /** An owner's run of Claude Code with `POLVO_COMPUTER` on. */
  computer: ComputerDecision;
}

async function answersOf(s: State): Promise<Answers> {
  const launcher = launcherFor(s);
  const config = { autonomyOff: false, dataDir: root };
  const run = {
    config,
    agentSetting: true,
    profile: "standard" as const,
    permission: "edit" as const,
    runAs: { uid: 61001, gid: 61001 },
    engineUid: 999,
    folders,
  };
  const hint = hostAutonomy(config, launcher.capabilities());
  const autonomy = await decideAutonomy({
    ...run,
    isolation: launcher.capabilities().isolation,
    harness: { name: "Claude Code", capabilities: { autonomy: true } },
    modelProxy: true,
  });
  const ownSignIn = await decideAutonomy({
    ...run,
    isolation: launcher.capabilities().isolation,
    harness: { name: "Codex", capabilities: { autonomy: true }, ownLoginAutonomy: true },
    modelProxy: false,
  });
  const computer = decideComputer({
    computerOn: true,
    isolation: s.host.isolation,
    profile: "standard",
    summary: false,
    autonomyOn: autonomy.on,
    selfTestPassed: launcher.capabilities().computer.ok,
    origin: { kind: "owner", spaceOwner: true },
  });
  return { hint, autonomy, ownSignIn, computer };
}

const NONE = "This server runs agents without isolation (POLVO_ISOLATION=none), so they always ask.";
const NOT_PASSED = "The isolation self-test has not passed on this server (polvo verify), so agents always ask.";
const NOT_CHECKED = "Isolation has not been checked on this server yet.";
const ASKS = (reason: string): AutonomyDecision => ({ on: false, reason });
const NO_AUTONOMY_COMPUTER: ComputerDecision = {
  computer: null,
  reason:
    "Working in this chat's folder, where it can run commands. Git push, gh and tools that stay installed come with Work without asking, in the agent's settings.",
};
const ON: AutonomyDecision = { on: true, reason: null };

const WANT: Record<string, Answers> = {
  "isolation none (a Mac in development)": {
    hint: NONE,
    autonomy: ASKS(NONE),
    ownSignIn: ASKS(NONE),
    // Development never has a computer, and says nothing about it.
    computer: { computer: null, reason: null },
  },
  "users, proven": {
    hint: null,
    autonomy: ON,
    ownSignIn: { on: true, reason: null, ownLogin: true },
    computer: { computer: { box: true, credential: true }, reason: null },
  },
  "users, the self-test failed": {
    hint: NOT_PASSED,
    autonomy: ASKS(NOT_PASSED),
    ownSignIn: ASKS(NOT_PASSED),
    computer: NO_AUTONOMY_COMPUTER,
  },
  "users, the computer self-test failed": {
    hint: null,
    autonomy: ON,
    ownSignIn: { on: true, reason: null, ownLogin: true },
    computer: {
      computer: null,
      reason: "No computer for this run: the computer self-test has not passed on this server (polvo verify).",
    },
  },
  "users, the self-test not run yet": {
    hint: NOT_PASSED,
    autonomy: ASKS(NOT_PASSED),
    ownSignIn: ASKS(NOT_PASSED),
    computer: NO_AUTONOMY_COMPUTER,
  },
  // Only a host that never calls `prove` gets here: apps/api proves before the engine exists.
  "not checked: nothing proved the launcher": {
    hint: NOT_CHECKED,
    autonomy: ASKS(NOT_CHECKED),
    ownSignIn: ASKS(NOT_CHECKED),
    computer: NO_AUTONOMY_COMPUTER,
  },
};

describe("the gates over each state of the server", () => {
  it.each(STATES.map((s) => [s.name, s] as const))("%s", async (name, s) => {
    expect(await answersOf(s)).toEqual(WANT[name]);
  });

  it("POLVO_AUTONOMY=off says so first, whatever the launcher proves", () => {
    const launcher = launcherFor(STATES[1]!);
    expect(launcher.capabilities().isolation.ok).toBe(true);
    expect(hostAutonomy({ autonomyOff: true }, launcher.capabilities())).toBe(
      "Work without asking is switched off on this server (POLVO_AUTONOMY).",
    );
  });

  it("reads the proof at each decision: a report that changes changes the next answer", async () => {
    let r = report();
    const launcher = createLocalLauncher();
    launcher.prove(() => isolationProof(CONTAINER, { report: () => r }));
    const decide = () =>
      decideAutonomy({
        config: { autonomyOff: false, dataDir: root },
        isolation: launcher.capabilities().isolation,
        agentSetting: true,
        harness: { name: "Claude Code", capabilities: { autonomy: true } },
        profile: "standard",
        permission: "edit",
        runAs: { uid: 61001, gid: 61001 },
        engineUid: 999,
        folders,
        modelProxy: true,
      });
    expect(await decide()).toEqual(ON);
    expect(launcher.capabilities().computer.ok).toBe(true);
    // `polvo verify` ran again and a wall failed.
    r = report({ status: "failed", passed: false, lines: ISOLATION_CHECK_IDS.map((id) => line(id, false)) });
    expect(await decide()).toEqual(ASKS(NOT_PASSED));
    expect(launcher.capabilities().computer.ok).toBe(false);
    // And again, passing.
    r = report();
    expect(await decide()).toEqual(ON);
  });
});
