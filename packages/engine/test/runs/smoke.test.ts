import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertRunLog, createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";

import { REDACTED } from "../../src/index.js";
import { MAX_SUMMARY } from "../../src/runs/ctx.js";
import { owner, startEngine, types } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("a run, end to end", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    t = await startEngine({ space: await db.space(), harnesses: [fake] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("runs the first message of a thread in a scratch folder", async () => {
    const agent = await t.agent();
    const ref = await t.engine.threads.open(t.space, agent.id);
    fake.script(fakeScripts.reply("hello there"));
    const sent = await t.engine.threads.send(t.space, ref.threadId, {
      text: "hi",
      origin: owner(t.ownerId),
    });
    expect(sent.kind).toBe("started");
    if (sent.kind !== "started") return;
    const outcome = await t.done(sent.runId);
    expect(outcome.state).toBe("succeeded");
    expect(outcome.summary).toBe("hello there");
    expect(outcome.costMicrousd).toBe(12_000);
    const events = await t.events(sent.runId);
    assertRunLog(events);
    expect(types(events).filter((x) => x !== "usage" && x !== "usage.request")).toEqual([
      "run.status",
      "router.picked",
      "run.status",
      "notice",
      "text.delta",
      "text.done",
      "report",
      "run.status",
    ]);
    expect(events.filter((e) => e.type === "usage.request")).toHaveLength(1);
    const usage = events.filter((e) => e.type === "usage").at(-1);
    expect(usage).toMatchObject({ costMicrousd: 12_000, estimated: false, turns: 1 });
    const report = events.find((e) => e.type === "report");
    expect(report?.type === "report" && report.report).toMatchObject({
      state: "succeeded",
      summary: "hello there",
      costMicrousd: 12_000,
      estimated: false,
    });
  });

  it("keeps the whole answer past the summary's cap, redacted before any cut", async () => {
    const agent = await t.agent();
    const ref = await t.engine.threads.open(t.space, agent.id);
    // An obviously fake key that straddles the summary's cut: cut first, only `sk-fake-` would be
    // left, too short for the redactor's shape, and stored as is.
    const secret = "sk-fake-not-a-real-key-0000";
    const tail = "\n\n```polvo-findings\n{}\n```";
    const answer = `${"x".repeat(MAX_SUMMARY - 10)} ${secret} ${"y".repeat(500)}${tail}`;
    fake.script(fakeScripts.reply(answer));
    const sent = await t.engine.threads.send(t.space, ref.threadId, {
      text: "review it",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("expected the run to start");
    const live = await t.done(sent.runId);
    const stored = await t.engine.runs.outcome(t.space, sent.runId);
    for (const outcome of [live, stored]) {
      expect(outcome?.state).toBe("succeeded");
      expect(outcome?.summary).toHaveLength(MAX_SUMMARY);
      expect(outcome?.summary).not.toContain("sk-fake");
      expect(outcome?.answer).not.toContain("sk-fake");
      expect(outcome?.answer).toContain(REDACTED);
      expect(outcome?.answer?.endsWith(tail)).toBe(true);
    }
    const report = (await t.events(sent.runId)).find((e) => e.type === "report");
    expect(report?.type === "report" && report.report.summary).toBe(live.summary);
  });
});
