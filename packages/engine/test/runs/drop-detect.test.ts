// The run stream and a harness's own compaction (#554): `postTokens` reaches the divider, and a
// harness that compacts without saying so (`compactionDropDetect`, Antigravity) is caught from a
// sharp fall of its context report, within one run or across two runs of one session. A harness
// without the capability, a fresh conversation and a new segment are never read that way.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import type { RunEvent } from "@polvo/kernel";

import { isCompactionDrop } from "../../src/runs/stream.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const report = (usedTokens: number): FakeStep => ({
  emit: { kind: "context", usedTokens, limitTokens: 1_000_000 },
});
const reports = (...used: number[]): FakeStep[] => [...used.map(report), ...fakeScripts.reply("ok")];
/** The run's dividers, without the stored envelope (`at`, `runId`, `seq`). */
const dividers = (events: RunEvent[]) =>
  events
    .filter((e) => e.type === "context.compacted")
    .map(({ at: _at, runId: _runId, seq: _seq, ...body }) => body);

describe("isCompactionDrop: the threshold", () => {
  it("needs 50k before, a fall to under half, and a fall of 30k", () => {
    expect(isCompactionDrop(510_000, 37_000)).toBe(true);
    expect(isCompactionDrop(150_000, 25_000)).toBe(true);
    expect(isCompactionDrop(60_000, 29_000)).toBe(true);
    // Under half but a fall of 29k only.
    expect(isCompactionDrop(55_000, 26_000)).toBe(false);
    // Not under half.
    expect(isCompactionDrop(100_000, 60_000)).toBe(false);
    expect(isCompactionDrop(100_000, 50_000)).toBe(false);
    // From under 50k.
    expect(isCompactionDrop(49_999, 1_000)).toBe(false);
    // Nothing known before.
    expect(isCompactionDrop(null, 1_000)).toBe(false);
  });
});

describe.skipIf(!reachable)("the run stream and native compaction", () => {
  let db: TestDb;
  let t: TestEngine;
  /** Compacts by itself and says nothing, like Antigravity. */
  let silent: FakeHarness;
  /** Compacts by itself and says so: no drop detection. */
  let says: FakeHarness;
  /** The engine compacts for it: the capability alone never makes a fall a compaction. */
  let engineSide: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    silent = createFakeHarness({
      id: "silent",
      name: "Silent",
      capabilities: { compaction: "self", compactionDropDetect: true },
    });
    says = createFakeHarness({ id: "says", name: "Says" });
    engineSide = createFakeHarness({
      id: "engine-side",
      name: "EngineSide",
      capabilities: { compaction: "engine", compactionDropDetect: true },
    });
    t = await startEngine({ space: await db.space(), harnesses: [silent, says, engineSide] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  async function open(h: FakeHarness, name: string) {
    const agent = await t.agent({ name, harness: h.id });
    return (await t.engine.threads.open(t.space, agent.id)).threadId;
  }
  async function send(h: FakeHarness, threadId: string, text: string, script: FakeStep[]) {
    h.script(script);
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
    await t.done(sent.runId);
    return {
      events: await t.events(sent.runId),
      modes: h.calls.filter((c) => c.req.runId === sent.runId).map((c) => c.mode),
    };
  }

  it("a fall from one run to the next (510k to 37k) is one compaction with both counts", async () => {
    const id = await open(silent, "Across");
    const one = await send(silent, id, "one", reports(200_000, 510_000));
    expect(dividers(one.events)).toEqual([]);
    const two = await send(silent, id, "two", reports(37_000, 41_000));
    expect(two.modes).toEqual(["resume"]);
    expect(dividers(two.events)).toEqual([
      { type: "context.compacted", trigger: "auto", preTokens: 510_000, postTokens: 37_000 },
    ]);
  });

  it("a fall inside one run (150k to 25k) is reported once, not again on a later fall", async () => {
    const id = await open(silent, "Inside");
    const run = await send(silent, id, "go", reports(150_000, 25_000, 130_000, 20_000));
    expect(dividers(run.events)).toEqual([
      { type: "context.compacted", trigger: "auto", preTokens: 150_000, postTokens: 25_000 },
    ]);
  });

  it("a drop, then the harness's own report of the same compaction: one divider", async () => {
    const id = await open(silent, "Both");
    const run = await send(silent, id, "go", [
      report(150_000),
      report(25_000),
      { emit: { kind: "compacted", trigger: "auto", preTokens: 150_000, postTokens: 25_000 } },
      ...fakeScripts.reply("ok"),
    ]);
    expect(dividers(run.events)).toEqual([
      { type: "context.compacted", trigger: "auto", preTokens: 150_000, postTokens: 25_000 },
    ]);
  });

  it("small falls and growth are no compaction", async () => {
    const id = await open(silent, "Small");
    for (const [text, used] of [
      ["a", [100_000, 60_000]],
      ["b", [40_000, 10_000]],
      ["c", [55_000, 26_000]],
      ["d", [30_000, 45_000, 52_000]],
    ] as const) {
      const run = await send(silent, id, text, reports(...used));
      expect(dividers(run.events), text).toEqual([]);
    }
  });

  it("a harness without the capability, or one the engine compacts, is never read this way", async () => {
    for (const [h, name] of [
      [says, "NoCap"],
      [engineSide, "EngineCompacts"],
    ] as const) {
      const id = await open(h, name);
      await send(h, id, "one", reports(510_000));
      const two = await send(h, id, "two", reports(37_000));
      expect(dividers(two.events), name).toEqual([]);
    }
  });

  it("a fresh-chat retry after a failed resume does not take its small first report for a drop", async () => {
    const id = await open(silent, "Retry");
    await send(silent, id, "one", reports(300_000));
    // The resume dies before any output; the fresh attempt starts small.
    silent.script([{ exit: { code: 1, signal: null, stderrTail: "conversation not found" } }]);
    const two = await send(silent, id, "two", reports(6_000));
    expect(two.modes).toEqual(["resume", "start"]);
    expect(dividers(two.events)).toEqual([]);
  });

  it("a new session or segment starts fresh: its first report is no drop", async () => {
    const id = await open(silent, "Segment");
    await send(silent, id, "one", reports(400_000));
    // Another model opens a new segment, whose run starts a new conversation.
    const switched = await t.engine.threads.setModel(
      t.space,
      id,
      { harness: silent.id, model: "fake-deep" },
      { by: { userId: t.ownerId } },
    );
    if (!switched.ok) throw new Error(`switch was ${switched.reason}`);
    const two = await send(silent, id, "two", reports(9_000));
    expect(two.modes).toEqual(["start"]);
    expect(dividers(two.events)).toEqual([]);
    // A new chat of its own, too.
    const other = await open(silent, "NewSession");
    const first = await send(silent, other, "hi", reports(5_000));
    expect(dividers(first.events)).toEqual([]);
  });

  it("a `compacted` event carries postTokens and the estimate flag onto the divider", async () => {
    const id = await open(says, "Both");
    const run = await send(says, id, "go", [
      {
        emit: {
          kind: "compacted",
          trigger: "manual",
          preTokens: 90_000,
          postTokens: 12_000,
          postTokensEstimated: true,
        },
      },
      ...fakeScripts.reply("ok"),
    ]);
    expect(dividers(run.events)).toEqual([
      {
        type: "context.compacted",
        trigger: "manual",
        preTokens: 90_000,
        postTokens: 12_000,
        postTokensEstimated: true,
      },
    ]);
  });

  it("without preTokens: this run's report, else the last run's, else none", async () => {
    const id = await open(says, "Pre");
    const compacted: FakeStep = { emit: { kind: "compacted", trigger: "auto" } };
    const one = await send(says, id, "one", [report(70_000), compacted, ...fakeScripts.reply("ok")]);
    expect(dividers(one.events)).toEqual([
      { type: "context.compacted", trigger: "auto", preTokens: 70_000 },
    ]);
    // The last run compacted after its last report: that report is no longer the size, none is given.
    const two = await send(says, id, "two", [compacted, ...fakeScripts.reply("ok")]);
    expect(two.modes).toEqual(["resume"]);
    expect(dividers(two.events)).toEqual([{ type: "context.compacted", trigger: "auto" }]);
    // A run that did not compact: what it left is the size the next one compacts from.
    await send(says, id, "three", [report(64_000), ...fakeScripts.reply("ok")]);
    const four = await send(says, id, "four", [compacted, ...fakeScripts.reply("ok")]);
    expect(four.modes).toEqual(["resume"]);
    expect(dividers(four.events)).toEqual([
      { type: "context.compacted", trigger: "auto", preTokens: 64_000 },
    ]);
    const fresh = await open(says, "PreNone");
    const none = await send(says, fresh, "one", [compacted, ...fakeScripts.reply("ok")]);
    expect(dividers(none.events)).toEqual([{ type: "context.compacted", trigger: "auto" }]);
  });

  it("without postTokens, the next report is stored at once, ahead of the usage throttle", async () => {
    const id = await open(says, "Post");
    const run = await send(says, id, "go", [
      report(80_000),
      { emit: { kind: "compacted", trigger: "auto" } },
      report(9_000),
      { emit: { kind: "text", messageId: "m1", text: "after", delta: true } },
      ...fakeScripts.reply("ok"),
    ]);
    const divider = run.events.findIndex((e) => e.type === "context.compacted");
    const after = run.events.findIndex((e) => e.type === "text.delta");
    const stored = run.events.findIndex(
      (e, i) => i > divider && e.type === "usage" && e.contextTokens === 9_000,
    );
    expect(divider).toBeGreaterThan(-1);
    expect(stored).toBeGreaterThan(divider);
    expect(stored).toBeLessThan(after);
  });

  it("between a `compacted` without postTokens and the next report, no usage carries the size before (#633)", async () => {
    const id = await open(says, "Mid");
    const run = await send(says, id, "go", [
      report(80_000),
      { emit: { kind: "compacted", trigger: "auto" } },
      ...fakeScripts.reply("ok"),
    ]);
    const divider = run.events.findIndex((e) => e.type === "context.compacted");
    expect(divider).toBeGreaterThan(-1);
    const after = run.events.slice(divider + 1).filter((e) => e.type === "usage");
    // The run's last usage is always stored: it says nothing of a size nobody has reported yet.
    expect(after.length).toBeGreaterThan(0);
    expect(after.filter((e) => e.type === "usage" && e.contextTokens !== undefined)).toEqual([]);
    // Nor does a model request's own usage.
    const requests = run.events.slice(divider + 1).filter((e) => e.type === "usage.request");
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.filter((e) => e.type === "usage.request" && e.contextTokens !== undefined)).toEqual([]);
  });

  it("a later `compacted` with postTokens ends the wait for a size after: that is the size now", async () => {
    const id = await open(says, "Twice");
    const run = await send(says, id, "go", [
      report(80_000),
      { emit: { kind: "compacted", trigger: "auto" } },
      { emit: { kind: "compacted", trigger: "auto", preTokens: 70_000, postTokens: 9_000 } },
      ...fakeScripts.reply("ok"),
    ]);
    const second = run.events.findLastIndex((e) => e.type === "context.compacted");
    const usages = run.events.slice(second + 1).filter((e) => e.type === "usage");
    expect(usages.length).toBeGreaterThan(0);
    expect(usages.map((e) => (e.type === "usage" ? (e.contextTokens ?? null) : null))).toEqual(
      usages.map(() => 9_000),
    );
  });
});
