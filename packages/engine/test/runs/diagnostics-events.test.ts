import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RunPermissions } from "@polvo/kernel";
import { FAKE_MODELS, createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import { listRunEvents } from "@polvo/db";

import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const SECRET = "synthetic-diagnostic-secret-for-redaction";
const fake = createFakeHarness({
  capabilities: { hostPrompts: true },
  models: FAKE_MODELS.map((model) => ({
    ...model,
    price: {
      inputMicrousdPerMTok: 2_000_000,
      outputMicrousdPerMTok: 4_000_000,
      cacheReadMicrousdPerMTok: 500_000,
      cacheWriteMicrousdPerMTok: 3_000_000,
      pricedAt: "2026-12-11",
    },
  })),
});

describe.skipIf(!(await postgresReachable()))("stored run diagnostics", () => {
  let db: TestDb;
  let t: TestEngine;
  let threadId: string;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({ space: await db.space(), harnesses: [fake], secrets: [SECRET] });
    const agent = await t.agent({ model: "fake-fast" });
    ({ threadId } = await t.engine.threads.open(t.space, agent.id));
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  async function start() {
    const sent = await t.engine.threads.send(t.space, threadId, {
      text: "Go",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("expected a new run");
    return sent.runId;
  }

  it("redacts entire refusal fields before clipping and stores the notice", async () => {
    fake.script(fakeScripts.hang());
    const runId = await start();
    await until(() => fake.runs.some((req) => req.runId === runId), "the harness to start");
    const service = t.kernel.services.get(RunPermissions);
    service.refused?.(t.space, runId, {
      toolCallId: "guarded",
      toolName: "write",
      reason: "r".repeat(285) + SECRET + "r".repeat(20),
      rule: "control " + SECRET,
      matchedText: "p".repeat(385) + SECRET + "p".repeat(20),
    });
    await t.engine.runs.stop(t.space, runId, { userId: t.ownerId });
    await t.done(runId);
    const stored = await listRunEvents(t.space, runId);
    expect(stored.filter((row) => row.type === "notice").map((row) => row.data)).toContainEqual(
      expect.objectContaining({
        code: "guard_refused",
        toolCallId: "guarded",
        toolName: "write",
        rule: "control [redacted]",
        message: "r".repeat(285) + "[redacted]" + "r".repeat(4) + "…",
        matchedText: "p".repeat(385) + "[redacted]" + "p".repeat(4) + "…",
      }),
    );
  });

  it("stores each priced usage report and exposes cumulative cache counts", async () => {
    fake.script([
      { emit: { kind: "context", usedTokens: 123, limitTokens: null } },
      {
        emit: {
          kind: "usage",
          mode: "delta",
          inputTokens: 100,
          outputTokens: 5,
          cacheReadTokens: 40,
          cacheWriteTokens: 10,
        },
      },
      {
        emit: {
          kind: "usage",
          mode: "total",
          inputTokens: 200,
          outputTokens: 10,
          cacheReadTokens: 80,
          cacheWriteTokens: 20,
        },
      },
      { emit: { kind: "result", ok: true, text: "Done.", stopReason: "end_turn" } },
    ]);
    const runId = await start();
    await t.done(runId);
    const stored = await listRunEvents(t.space, runId);
    expect(stored.filter((row) => row.type === "usage.request").map((row) => row.data)).toEqual([
      expect.objectContaining({
        requestIndex: 1,
        mode: "delta",
        inputTokens: 100,
        outputTokens: 5,
        cacheReadTokens: 40,
        cacheWriteTokens: 10,
        costMicrousd: 170,
        estimated: true,
        contextTokens: 123,
      }),
      expect.objectContaining({
        requestIndex: 2,
        mode: "total",
        inputTokens: 200,
        outputTokens: 10,
        cacheReadTokens: 80,
        cacheWriteTokens: 20,
        costMicrousd: 340,
        estimated: true,
        contextTokens: 123,
      }),
    ]);
    expect(stored.filter((row) => row.type === "usage").at(-1)?.data).toMatchObject({
      cacheReadTokens: 80,
      cacheWriteTokens: 20,
    });
  });
});
