// The gate for "Work without asking" (workspace container design 9.3, W11). It fails closed:
// every condition must be shown true in this process, and each no comes with its reason.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { autonomyOffFrom, engineConfigFromEnv } from "../../src/core/context.js";
import { ISOLATION_CHECK_IDS, type IsolationReport } from "../../src/isolation/index.js";
import {
  allUnder,
  autonomyUnsupported,
  decideAutonomy,
  hostAutonomy,
  type AutonomyInput,
} from "../../src/runs/autonomy.js";

const root = mkdtempSync(path.join(tmpdir(), "polvo-autonomy-"));
const outside = mkdtempSync(path.join(tmpdir(), "polvo-autonomy-out-"));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});
const dir = (...p: string[]) => {
  const d = path.join(root, ...p);
  mkdirSync(d, { recursive: true });
  return d;
};
const folders = [dir("checkouts", "abc", "s1"), dir("agent-home", "abc"), dir("runs", "r1")];

const report = (over: Partial<IsolationReport> = {}): IsolationReport => ({
  status: "passed",
  ran: true,
  ranAt: "2026-11-20T00:00:00.000Z",
  passed: true,
  probeUid: 61000,
  reason: null,
  lines: ISOLATION_CHECK_IDS.map((id) => ({ id, name: id, ok: true, reason: "ok" })),
  ...over,
});
const selfTest = (r: IsolationReport | null) => (r ? { report: () => r } : null);

const CLAUDE = { name: "Claude Code", capabilities: { autonomy: true } };
const CURSOR = { name: "Cursor", capabilities: { autonomy: false } };

/** Everything holds: the one input for which the gate says yes. */
const ok = (): AutonomyInput => ({
  config: { isolation: "users", workspaceContainer: true, autonomyOff: false, dataDir: root },
  selfTest: selfTest(report()),
  agentSetting: true,
  harness: CLAUDE,
  profile: "standard",
  permission: "edit",
  runAs: { uid: 61000, gid: 61000 },
  engineUid: 999,
  folders,
});

describe("the autonomy gate", () => {
  it("says yes only when every condition holds", async () => {
    expect(await decideAutonomy(ok())).toEqual({ on: true, reason: null });
  });

  it("the agent's setting off: no, and nothing to say", async () => {
    expect(await decideAutonomy({ ...ok(), agentSetting: false })).toEqual({ on: false, reason: null });
  });

  it("untrusted runs (GitHub review and fix) never, whatever else holds", async () => {
    const d = await decideAutonomy({ ...ok(), profile: "untrusted" });
    expect(d).toEqual({ on: false, reason: "An untrusted run never works without asking." });
  });

  it("Cursor never: its capability is off (D3, Claude only)", async () => {
    const d = await decideAutonomy({ ...ok(), harness: CURSOR });
    expect(d).toEqual({ on: false, reason: autonomyUnsupported("Cursor") });
    expect(d.reason).toMatch(/^Cursor cannot work without asking in polvo\. Only Claude Code can/);
    // A harness that says nothing is a no as well.
    expect((await decideAutonomy({ ...ok(), harness: { name: "X", capabilities: {} } })).on).toBe(false);
  });

  it.each<[string, Partial<AutonomyInput["config"]>, IsolationReport | null, RegExp]>([
    ["POLVO_AUTONOMY=off", { autonomyOff: true }, report(), /switched off on this server/],
    ["isolation none", { isolation: "none" }, report(), /without isolation/],
    ["outside the container", { workspaceContainer: false }, report(), /workspace container/],
    ["no container marker", { workspaceContainer: undefined }, report(), /workspace container/],
    ["self-test not run", {}, null, /self-test has not passed/],
    ["self-test failed", {}, report({ status: "failed", passed: false }), /self-test has not passed/],
    [
      "self-test missing a line",
      {},
      report({ lines: report().lines.filter((l) => l.id !== "egress-reachable") }),
      /self-test has not passed/,
    ],
  ])("the host cannot prove its walls (%s): no", async (_name, config, r, why) => {
    const d = await decideAutonomy({ ...ok(), config: { ...ok().config, ...config }, selfTest: selfTest(r) });
    expect(d.on).toBe(false);
    expect(d.reason).toMatch(why);
  });

  it("never as root, as the engine's own uid, or without a run user", async () => {
    for (const runAs of [null, { uid: 0, gid: 0 }, { uid: 61000, gid: 0 }, { uid: 0, gid: 61000 }])
      expect((await decideAutonomy({ ...ok(), runAs })).on).toBe(false);
    expect((await decideAutonomy({ ...ok(), engineUid: 61000 })).on).toBe(false);
    expect((await decideAutonomy({ ...ok(), engineUid: null })).on).toBe(false);
  });

  it("a read-only run never", async () => {
    expect((await decideAutonomy({ ...ok(), permission: "read" })).on).toBe(false);
  });

  it("a folder outside POLVO_DATA_DIR, through a link or missing: no", async () => {
    const link = path.join(dir("checkouts", "abc"), "escape");
    symlinkSync(outside, link);
    for (const extra of [outside, link, path.join(root, "missing"), `${root}-sibling`]) {
      const d = await decideAutonomy({ ...ok(), folders: [...folders, extra] });
      expect(d).toEqual({ on: false, reason: "A folder of this run is outside polvo's data, so it asks as usual." });
    }
    expect((await decideAutonomy({ ...ok(), folders: [] })).on).toBe(false);
    expect(await allUnder(path.join(root, "missing-root"), folders)).toBe(false);
  });

  it("POLVO_DATA_DIR itself is not inside it: no", async () => {
    for (const extra of [root, path.join(root, "."), path.join(root, "runs", "..")]) {
      const d = await decideAutonomy({ ...ok(), folders: [...folders, extra] });
      expect(d).toEqual({ on: false, reason: "A folder of this run is outside polvo's data, so it asks as usual." });
    }
    expect(await allUnder(root, folders)).toBe(true);
  });
});

describe("POLVO_AUTONOMY", () => {
  it.each([
    [undefined, false],
    ["", false],
    ["on", false],
    [" ON ", false],
    ["off", true],
    ["Off", true],
    ["of", true],
    ["1", true],
    ["true", true],
  ])("%j → off %s (anything nobody meant fails closed)", (raw, off) => {
    expect(autonomyOffFrom(raw)).toBe(off);
    expect(engineConfigFromEnv({ POLVO_DATA_DIR: root, ...(raw === undefined ? {} : { POLVO_AUTONOMY: raw }) }).autonomyOff).toBe(
      off,
    );
  });

  it("the host half alone: null only in the container with a passed self-test", () => {
    const config = { isolation: "users" as const, workspaceContainer: true, autonomyOff: false };
    expect(hostAutonomy(config, selfTest(report()))).toBeNull();
    expect(hostAutonomy({ ...config, autonomyOff: true }, selfTest(report()))).toMatch(/POLVO_AUTONOMY/);
    expect(hostAutonomy(config, null)).toMatch(/polvo verify/);
  });
});
