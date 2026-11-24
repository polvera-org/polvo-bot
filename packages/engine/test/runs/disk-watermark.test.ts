// The disk watermark in the run admission path (design 9.2, W12): under POLVO_MIN_FREE_GB a run
// ends failed with a sentence that says why, before its harness or its checkout; once the disk is
// back over the floor the next run starts as usual. The reading is faked: never fill a disk.
import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunEvent } from "@polvo/kernel";
import { assertRunLog, createFakeHarness } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import { getRun } from "@polvo/db";

import { enginePaths } from "../../src/index.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const GB = 1e9;
const status = (events: RunEvent[]) => {
  const last = events.at(-1);
  return last?.type === "run.status" ? last : null;
};

describe.skipIf(!reachable)("the disk watermark", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  let free = 1.5 * GB;
  const reads: string[] = [];

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      config: { minFreeGb: 5 },
      freeDisk: (dir) => {
        reads.push(dir);
        return Promise.resolve(free);
      },
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("refuses a run under the floor with why, then starts the next one once there is room", async () => {
    const agent = await t.agent();
    const ref = await t.engine.threads.open(t.space, agent.id);

    const low = await t.engine.threads.send(t.space, ref.threadId, {
      text: "go",
      origin: owner(t.ownerId),
    });
    if (low.kind !== "started") throw new Error("expected a run");
    const outcome = await t.done(low.runId);
    const why =
      "Not started: polvo's data disk has 1.5 GB free, under the 5 GB it keeps free (POLVO_MIN_FREE_GB). Free some space, then send it again; runs start as usual once there is room.";
    expect(outcome).toMatchObject({ state: "failed", endReason: "error" });
    const events = await t.events(low.runId);
    assertRunLog(events);
    expect(status(events)).toMatchObject({ status: "failed", endReason: "error", error: why });
    expect(await getRun(t.space, low.runId)).toMatchObject({
      status: "failed",
      endReason: "error",
    });
    // Before the harness, and the reading is of POLVO_DATA_DIR.
    expect(fake.runs.some((r) => r.runId === low.runId)).toBe(false);
    expect(reads.at(-1)).toBe(t.dataDir);
    const paths = enginePaths(t.dataDir, t.space.schemaName.slice("space_".length));
    expect(existsSync(paths.scratch(low.sessionId))).toBe(false);
    expect(t.log.entries.some((e) => e.level === "warn" && /new runs are refused/.test(e.msg))).toBe(true);

    // Space freed: the next message starts as usual, with no owner action beyond sending it.
    free = 30 * GB;
    const ok = await t.engine.threads.send(t.space, ref.threadId, {
      text: "again",
      origin: owner(t.ownerId),
    });
    if (ok.kind !== "started") throw new Error("expected a run");
    expect(await t.done(ok.runId)).toMatchObject({ state: "succeeded" });
    expect(fake.runs.some((r) => r.runId === ok.runId)).toBe(true);
    expect(existsSync(paths.scratch(ok.sessionId))).toBe(true);
    expect(t.log.entries.some((e) => e.level === "info" && /runs start again/.test(e.msg))).toBe(true);
    // Development isolation (no run user): no process limits on the request.
    expect(fake.runs.find((r) => r.runId === ok.runId)?.processLimits).toBeUndefined();
  });
});
