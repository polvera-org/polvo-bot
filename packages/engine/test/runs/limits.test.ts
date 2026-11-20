// Per-run limits (workspace container design 9.1, W12): they go on every run with a run user,
// autonomous or not, and an autonomous run cannot be built without them.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { ISOLATION_CHECK_IDS, type IsolationReport } from "../../src/isolation/index.js";
import { decideAutonomy, type AutonomyInput } from "../../src/runs/autonomy.js";
import { RUN_PROCESS_LIMITS, autonomyUnderLimits, processLimitsFor } from "../../src/runs/limits.js";

const root = mkdtempSync(path.join(tmpdir(), "polvo-limits-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const RUN_USER = { uid: 61000, gid: 61000 };

describe("per-run process limits", () => {
  it("every run with a run user gets them; development runs (no run user) do not", () => {
    expect(processLimitsFor({ isolation: "users" }, RUN_USER)).toEqual({
      processes: 1024,
      dataBytes: 8 * 1024 ** 3,
      fileBytes: 1024 ** 3,
      openFiles: 8192,
    });
    expect(processLimitsFor({ isolation: "users" }, RUN_USER)).toEqual(RUN_PROCESS_LIMITS);
    expect(processLimitsFor({ isolation: "users" }, null)).toBeNull();
    expect(processLimitsFor({ isolation: "none" }, RUN_USER)).toBeNull();
    // A copy each time: no run can change another's.
    expect(processLimitsFor({ isolation: "users" }, RUN_USER)).not.toBe(RUN_PROCESS_LIMITS);
    expect(Object.isFrozen(RUN_PROCESS_LIMITS)).toBe(true);
  });

  it("an autonomous run always carries them, and they never turn a no of the gate into a yes", async () => {
    const report: IsolationReport = {
      status: "passed",
      ran: true,
      ranAt: "2026-11-20T00:00:00.000Z",
      passed: true,
      probeUid: 61000,
      reason: null,
      lines: ISOLATION_CHECK_IDS.map((id) => ({ id, name: id, ok: true, reason: "ok" })),
    };
    const input: AutonomyInput = {
      config: { isolation: "users", workspaceContainer: true, autonomyOff: false, dataDir: root },
      selfTest: { report: () => report },
      agentSetting: true,
      harness: { name: "Claude Code", capabilities: { autonomy: true } },
      profile: "standard",
      permission: "edit",
      runAs: RUN_USER,
      engineUid: 999,
      folders: [root],
    };
    const yes = await decideAutonomy(input);
    expect(yes.on).toBe(true);
    // The runner's order: limits from the same config and run user the gate saw, then the gate.
    const limits = processLimitsFor(input.config, input.runAs);
    expect(limits).not.toBeNull();
    expect(autonomyUnderLimits(yes, limits)).toEqual({ on: true, reason: null });
    // Without limits, no: whatever the gate said.
    for (const none of [null, undefined])
      expect(autonomyUnderLimits(yes, none)).toEqual({
        on: false,
        reason: "This run would have no per-run limits, so it asks as usual.",
      });
    // A no stays exactly that no, limits or not (W11's fail-closed gate is untouched).
    const untrusted = await decideAutonomy({ ...input, profile: "untrusted" });
    expect(autonomyUnderLimits(untrusted, limits)).toEqual(untrusted);
    const outside = await decideAutonomy({ ...input, config: { ...input.config, workspaceContainer: false } });
    expect(autonomyUnderLimits(outside, limits)).toEqual(outside);
    expect(autonomyUnderLimits({ on: false, reason: null }, limits)).toEqual({ on: false, reason: null });
  });
});
