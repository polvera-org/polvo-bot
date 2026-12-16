// An agent's own compaction target (#644) reaches the request its harness gets; without one the
// request carries none, and the harness uses the model's.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";

import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("an agent's compaction target", () => {
  let db: TestDb;
  let t: TestEngine;
  const harness = createFakeHarness({ id: "compact-at" });

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({ space: await db.space(), harnesses: [harness] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  async function requestOf(compactAtPct: number | null) {
    const agent = await t.agent({ harness: harness.id, compactAtPct });
    harness.script(fakeScripts.reply("ok"));
    const started = await t.engine.runs.start(t.space, {
      agentId: agent.id,
      prompt: "Go.",
      origin: owner(t.ownerId),
    });
    await t.done(started.runId);
    return harness.calls.find((c) => c.req.runId === started.runId)!.req;
  }

  it("is in the run's request when the agent has one", async () => {
    expect((await requestOf(40)).compactAtPct).toBe(40);
    expect((await requestOf(100)).compactAtPct).toBe(100);
  });

  it("is absent when the agent has none, so the model's default stands", async () => {
    expect(await requestOf(null)).not.toHaveProperty("compactAtPct");
  });
});
