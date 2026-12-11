// What the run stream says of a compaction (#554): a harness that compacts without saying
// (Antigravity: `compactionDropDetect`) is noticed from a sharp fall of its context report, across
// runs and inside one; a `compacted` event carries both counts and, without the second, the next
// report is stored at once; and a fresh conversation's small first report is never a drop.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import type { RunEvent } from "@polvo/kernel";

import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const context = (usedTokens: number): FakeStep => ({
  emit: { kind: "context", usedTokens, limitTokens: 1_048_576 },
});
const turnWith = (...used: number[]): FakeStep[] => [
  ...used.map(context),
  ...fakeScripts.reply("done"),
];
/** A resumed chat that is gone: the process exits without a result and says nothing. */
const gone: FakeStep[] = [{ exit: { code: 1, signal: null, stderrTail: "chat not found" } }];

describe.skipIf(!reachable)("the run stream and compaction", () => {
  let db: TestDb;
  let t: TestEngine;
  let agy: FakeHarness;
  let plain: FakeHarness;
  let selfish: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    // Compacts by itself and says nothing about it, like Antigravity.
    agy = createFakeHarness({
      id: "agy",
      name: "Agy",
      capabilities: { compaction: "self", compactionDropDetect: true },
    });
    // Compacts by itself and says so.
    selfish = createFakeHarness({ id: "selfish", name: "Selfish" });
    // Reports its context but does not compact: the engine does, so a fall is never its doing.
    plain = createFakeHarness({
      id: "plain",
      name: "Plain",
      capabilities: { compaction: "engine", compactionDropDetect: true },
    });
    t = await startEngine({ space: await db.space(), harnesses: [agy, selfish, plain] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  async function say(harness: FakeHarness, threadId: string, text: string, script: FakeStep[]) {
    harness.script(script);
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
    await t.done(sent.runId);
    const events = await t.events(sent.runId);
    return { events, calls: harness.calls.filter((c) => c.req.runId === sent.runId) };
  }
  const compacted = (events: RunEvent[]) =>
    events.filter((e) => e.type === "context.compacted");
  async function chat(harness: FakeHarness, name: string) {
    const agent = await t.agent({ name, harness: harness.id });
    return t.engine.threads.open(t.space, agent.id);
  }

  it("510k to 37k between two runs is a compaction the harness did not report", async () => {
    const ref = await chat(agy, "Across");
    const first = await say(agy, ref.threadId, "one", turnWith(300_000, 510_000));
    expect(compacted(first.events)).toEqual([]);
    const second = await say(agy, ref.threadId, "two", turnWith(37_000, 40_000));
    expect(second.calls[0]!.mode).toBe("resume");
    expect(compacted(second.events)).toMatchObject([
      { type: "context.compacted", trigger: "auto", preTokens: 510_000, postTokens: 37_000 },
    ]);
  });

  it("150k to 25k inside one run is one, and only one: a later report is no second drop", async () => {
    const ref = await chat(agy, "Inside");
    const run = await say(agy, ref.threadId, "go", turnWith(150_000, 25_000, 120_000, 20_000));
    expect(compacted(run.events)).toMatchObject([
      { trigger: "auto", preTokens: 150_000, postTokens: 25_000 },
    ]);
  });

  it("small falls, a short conversation and slow growth are not compactions", async () => {
    const ref = await chat(agy, "Small");
    // 100k to 60k: not under half. 40k to 10k: from under 50k. 80k to 45k: the fall is 35k but
    // not under half. Each is a run of its own, so the report before is the last run's.
    const a = await say(agy, ref.threadId, "a", turnWith(100_000, 60_000));
    const b = await say(agy, ref.threadId, "b", turnWith(40_000, 10_000));
    const c = await say(agy, ref.threadId, "c", turnWith(80_000, 45_000));
    // A conversation that only grows.
    const d = await say(agy, ref.threadId, "d", turnWith(45_000, 50_000, 55_000));
    for (const r of [a, b, c, d]) expect(compacted(r.events)).toEqual([]);
  });

  it("falls by under 30k tokens are small even when they halve the report", async () => {
    const ref = await chat(agy, "Under30");
    // 55k to 26k: a fall of 29k and under half.
    const run = await say(agy, ref.threadId, "go", turnWith(55_000, 26_000));
    expect(compacted(run.events)).toEqual([]);
    // 60k to 29k: a fall of 31k and under half.
    const next = await say(agy, ref.threadId, "again", turnWith(60_000, 29_000));
    expect(compacted(next.events)).toMatchObject([{ preTokens: 60_000, postTokens: 29_000 }]);
  });

  it("a fresh-chat retry does not read its small first report as a drop", async () => {
    const ref = await chat(agy, "Retry");
    await say(agy, ref.threadId, "one", turnWith(200_000));
    // The resume fails before any output; the fresh attempt starts small.
    agy.script(gone);
    const retry = await say(agy, ref.threadId, "two", turnWith(8_000));
    expect(retry.calls.map((c) => c.mode)).toEqual(["resume", "start"]);
    expect(compacted(retry.events)).toEqual([]);
  });

  it("a harness without the capability, or that compacts in the engine, is never read this way", async () => {
    const mark = async (h: FakeHarness, name: string) => {
      const ref = await chat(h, name);
      await say(h, ref.threadId, "one", turnWith(510_000));
      return say(h, ref.threadId, "two", turnWith(37_000));
    };
    expect(compacted((await mark(plain, "Plain")).events)).toEqual([]);
    expect(compacted((await mark(selfish, "Selfish")).events)).toEqual([]);
  });

  it("a `compacted` event is stored with both counts and the estimate flag", async () => {
    const ref = await chat(selfish, "Both");
    const run = await say(selfish, ref.threadId, "go", [
      { emit: { kind: "compacted", trigger: "manual", preTokens: 90_000, postTokens: 12_000, postTokensEstimated: true } },
      ...fakeScripts.reply("ok"),
    ]);
    expect(compacted(run.events)).toMatchObject([
      { trigger: "manual", preTokens: 90_000, postTokens: 12_000, postTokensEstimated: true },
    ]);
  });

  it("preTokens falls back to this run's last report, then to the last run's", async () => {
    const ref = await chat(selfish, "Pre");
    const first = await say(selfish, ref.threadId, "one", [
      context(70_000),
      { emit: { kind: "compacted", trigger: "auto" } },
      ...fakeScripts.reply("ok"),
    ]);
    expect(compacted(first.events)).toMatchObject([{ preTokens: 70_000 }]);
    expect(compacted(first.events)[0]).not.toHaveProperty("postTokens");
    // Resumed, before any report of its own: what the last run left.
    const second = await say(selfish, ref.threadId, "two", [
      { emit: { kind: "compacted", trigger: "auto" } },
      ...fakeScripts.reply("ok"),
    ]);
    expect(second.calls[0]!.mode).toBe("resume");
    expect(compacted(second.events)).toMatchObject([{ preTokens: 70_000 }]);
    // Nothing known: no number is made up.
    const fresh = await chat(selfish, "Pre2");
    const none = await say(selfish, fresh.threadId, "one", [
      { emit: { kind: "compacted", trigger: "auto" } },
      ...fakeScripts.reply("ok"),
    ]);
    expect(compacted(none.events)[0]).not.toHaveProperty("preTokens");
  });

  it("without postTokens the very next report is stored at once, not when the usage line is due", async () => {
    const ref = await chat(selfish, "Post");
    const run = await say(selfish, ref.threadId, "go", [
      context(80_000),
      { emit: { kind: "compacted", trigger: "auto" } },
      context(9_000),
      // Text after the report: a stored usage line must come before it, throttle or not.
      { emit: { kind: "text", messageId: "m1", text: "after", delta: true } },
      ...fakeScripts.reply("ok"),
    ]);
    const types = run.events.map((e) => e.type);
    const divider = types.indexOf("context.compacted");
    const after = types.indexOf("text.delta");
    const post = run.events.findIndex(
      (e, i) => i > divider && e.type === "usage" && e.contextTokens === 9_000,
    );
    expect(divider).toBeGreaterThan(-1);
    expect(post).toBeGreaterThan(divider);
    expect(post).toBeLessThan(after);
  });
});
