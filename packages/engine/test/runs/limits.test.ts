// Per-run limits and the disk watermark (workspace container design 9.1 and 9.2, W12). The limits
// go on every run with a run user, autonomous or not, and an autonomous run cannot be built
// without them. The watermark refuses a run with a sentence while the disk is under the floor,
// and lets the next one start once it is back over it.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createMemoryLogger } from "@polvo/kernel/testing";

import { DEFAULT_MIN_FREE_GB, engineConfigFromEnv, minFreeGbFrom } from "../../src/core/context.js";
import { ISOLATION_CHECK_IDS, type IsolationReport } from "../../src/isolation/index.js";
import { decideAutonomy, type AutonomyInput } from "../../src/runs/autonomy.js";
import {
  RUN_PROCESS_LIMITS,
  autonomyUnderLimits,
  createDiskWatermark,
  diskLowReason,
  freeBytesOf,
  processLimitsFor,
} from "../../src/runs/limits.js";

const root = mkdtempSync(path.join(tmpdir(), "polvo-limits-"));
const runFolder = path.join(root, "runs", "r1");
mkdirSync(runFolder, { recursive: true });
afterAll(() => rmSync(root, { recursive: true, force: true }));

const GB = 1e9;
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
      // Strictly inside the data folder: the folder itself is refused.
      folders: [runFolder],
      modelProxy: true,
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

describe("POLVO_MIN_FREE_GB", () => {
  it.each([
    [undefined, DEFAULT_MIN_FREE_GB],
    ["", DEFAULT_MIN_FREE_GB],
    ["5", 5],
    [" 12 ", 12],
    ["2.5", 2.5],
    ["0", 0],
  ])("%j → %s", (raw, gb) => {
    expect(minFreeGbFrom(raw)).toBe(gb);
    expect(
      engineConfigFromEnv({ POLVO_DATA_DIR: root, ...(raw === undefined ? {} : { POLVO_MIN_FREE_GB: raw }) })
        .minFreeGb,
    ).toBe(gb);
  });

  it.each(["-1", "five", "5GB", "1e3", "NaN"])("%j is refused at boot, with the variable's name", (raw) => {
    expect(() => minFreeGbFrom(raw)).toThrow(/POLVO_MIN_FREE_GB must be a number of GB/);
  });
});

describe("the disk watermark", () => {
  it("says why in a sentence under the floor, and nothing at or over it", () => {
    expect(diskLowReason(3.25 * GB, 5)).toBe(
      "Not started: polvo's data disk has 3.2 GB free, under the 5 GB it keeps free (POLVO_MIN_FREE_GB). Free some space, then send it again; runs start as usual once there is room.",
    );
    expect(diskLowReason(5 * GB, 5)).toBeNull();
    expect(diskLowReason(80 * GB, 5)).toBeNull();
    // Off: never refuses, even on a full disk.
    expect(diskLowReason(0, 0)).toBeNull();
  });

  it("refuses while under the floor, logs the crossing once, and recovers on its own", async () => {
    const log = createMemoryLogger();
    let free = 40 * GB;
    const w = createDiskWatermark({ dataDir: root, minFreeGb: 5, log, read: () => Promise.resolve(free) });
    expect(await w.check()).toBeNull();

    free = 2 * GB;
    expect(await w.check()).toMatch(/^Not started: polvo's data disk has 2\.0 GB free, under the 5 GB/);
    expect(await w.check()).toMatch(/^Not started/);
    const warned = log.entries.filter((e) => e.level === "warn");
    expect(warned).toHaveLength(1);
    expect(warned[0]!.msg).toMatch(/under POLVO_MIN_FREE_GB: new runs are refused/);
    expect(warned[0]!.data).toMatchObject({ freeBytes: 2 * GB, minFreeGb: 5 });

    free = 6 * GB;
    expect(await w.check()).toBeNull();
    expect(await w.check()).toBeNull();
    const back = log.entries.filter((e) => e.level === "info");
    expect(back).toHaveLength(1);
    expect(back[0]!.msg).toMatch(/back over POLVO_MIN_FREE_GB: runs start again/);
  });

  it("reads POLVO_DATA_DIR, defaults to 5 GB, and is never asked when turned off", async () => {
    const seen: string[] = [];
    const read = (dir: string) => {
      seen.push(dir);
      return Promise.resolve(4.9 * GB);
    };
    const log = createMemoryLogger();
    expect(await createDiskWatermark({ dataDir: root, log, read }).check()).toMatch(/under the 5 GB/);
    expect(seen).toEqual([root]);
    expect(await createDiskWatermark({ dataDir: root, minFreeGb: 0, log, read }).check()).toBeNull();
    expect(seen).toEqual([root]);
  });

  it("a reading that fails lets the run start, and says so in the log", async () => {
    const log = createMemoryLogger();
    const w = createDiskWatermark({
      dataDir: root,
      minFreeGb: 5,
      log,
      read: () => Promise.reject(new Error("EIO")),
    });
    expect(await w.check()).toBeNull();
    expect(log.entries.find((e) => e.level === "warn")?.msg).toMatch(/could not read the free space/);
  });

  it("the real reading is the filesystem's free bytes for an unprivileged writer", async () => {
    const free = await freeBytesOf(root);
    expect(Number.isFinite(free)).toBe(true);
    expect(free).toBeGreaterThan(0);
  });
});
