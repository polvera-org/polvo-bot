// `/compact` by hand (#554): a harness that compacts on request does it itself and the segment
// stays; nothing to compact is a normal end; any reported failure falls back to the engine's
// compaction (a new segment), and a harness that cannot compact on request goes there at once.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import { listSessionMessages, listSessionRuns, listThreadSegments } from "@polvo/db";

import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const NOTE = "Summed up by the engine.";
const report = (usedTokens: number): FakeStep => ({
  emit: { kind: "context", usedTokens, limitTokens: 1_000_000 },
});

describe.skipIf(!reachable)("/compact: native first, the engine as the fallback", () => {
  let db: TestDb;
  let t: TestEngine;
  let native: FakeHarness;
  let plain: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    native = createFakeHarness({ id: "native", name: "Native", capabilities: { manualCompact: true } });
    plain = createFakeHarness({ id: "plain", name: "Plain" });
    t = await startEngine({ space: await db.space(), harnesses: [native, plain] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  const by = () => ({ userId: t.ownerId });
  async function warm(h: FakeHarness, name: string) {
    const agent = await t.agent({ name, harness: h.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    h.script([report(80_000), ...fakeScripts.reply("did it")]);
    const sent = await t.engine.threads.send(t.space, ref.threadId, {
      text: "work",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error(`was ${sent.kind}`);
    const out = await t.done(sent.runId);
    return { threadId: ref.threadId, sessionId: out.sessionId };
  }
  const compact = (threadId: string) =>
    t.engine.threads.command(t.space, threadId, { kind: "compact", by: by() });
  const cards = async (sessionId: string) =>
    (await listSessionMessages(t.space, sessionId)).filter(
      (m) => (m.card as { kind?: unknown } | null)?.kind === "compaction",
    );
  const summaryAsks = (h: FakeHarness) => h.calls.filter((c) => c.req.purpose === "summary");

  it("native: the segment stays, one card, no engine summary", async () => {
    const { threadId, sessionId } = await warm(native, "Native ok");
    native.script([
      { emit: { kind: "compacted", trigger: "manual", preTokens: 80_000, postTokens: 9_000 } },
      ...fakeScripts.reply("Compacted."),
    ]);
    const asks = summaryAsks(native).length;
    const changed: string[] = [];
    const off = t.kernel.events.on("session.changed", (e) => void changed.push(e.sessionId));
    const result = await compact(threadId);
    await new Promise((r) => setTimeout(r, 20));
    void off.dispose();
    // The chat hears of the card at once.
    expect(changed).toContain(sessionId);
    expect(result).toMatchObject({ ok: true });
    expect(await listThreadSegments(t.space, threadId)).toHaveLength(1);
    expect(await cards(sessionId)).toHaveLength(1);
    expect(summaryAsks(native)).toHaveLength(asks);
  });

  it("nothing to compact: a normal end, no card, no engine compaction", async () => {
    const { threadId, sessionId } = await warm(native, "Native noop");
    native.script(fakeScripts.reply("Nothing to compact yet."));
    expect(await compact(threadId)).toMatchObject({ ok: true });
    expect(await listThreadSegments(t.space, threadId)).toHaveLength(1);
    expect(await cards(sessionId)).toEqual([]);
  });

  it("native failure: the engine compacts into a new segment", async () => {
    const { threadId } = await warm(native, "Native unseen");
    // The native attempt fails (harness_error); the next ask is the engine's summary.
    native.script([
      { emit: { kind: "error", message: "compaction failed upstream", fatal: true } },
      { exit: { code: 1, signal: null, stderrTail: "" } },
    ]);
    native.script(fakeScripts.summary(NOTE));
    const result = await compact(threadId);
    expect(result).toMatchObject({ ok: true });
    const segments = await listThreadSegments(t.space, threadId);
    expect(segments).toHaveLength(2);
    expect(segments[1]).toMatchObject({ startedReason: "compact" });
  });

  it("a harness that cannot compact on request: the engine compacts at once", async () => {
    const { threadId } = await warm(plain, "Plain");
    plain.script(fakeScripts.summary(NOTE));
    expect(await compact(threadId)).toMatchObject({ ok: true });
    const segments = await listThreadSegments(t.space, threadId);
    expect(segments).toHaveLength(2);
    expect(segments[1]).toMatchObject({ startedReason: "compact", summary: NOTE });
    expect(plain.calls.some((c) => c.req.prompt === "/compact")).toBe(false);
  });
  it("a message sent during /compact starts once it is done, after the card", async () => {
    const { threadId, sessionId } = await warm(native, "Native queued");
    native.script([
      { sleepMs: 500 },
      { emit: { kind: "compacted", trigger: "manual", preTokens: 80_000, postTokens: 9_000 } },
      ...fakeScripts.reply("Compacted."),
    ]);
    const compacting = compact(threadId);
    while (!t.engine.threads.isCompacting(threadId)) await new Promise((r) => setTimeout(r, 10));
    native.script(fakeScripts.reply("after"));
    const sent = await t.engine.threads.send(t.space, threadId, { text: "meanwhile", origin: owner(t.ownerId) });
    expect(sent.kind).toBe("queued");
    expect(await compacting).toMatchObject({ ok: true });
    let runs = await listSessionRuns(t.space, sessionId);
    for (let i = 0; i < 100 && runs.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 50));
      runs = await listSessionRuns(t.space, sessionId);
    }
    expect(runs).toHaveLength(2);
    await t.done(runs[1]!.id);
    const messages = await listSessionMessages(t.space, sessionId);
    const card = messages.findIndex((m) => (m.card as { kind?: unknown } | null)?.kind === "compaction");
    const queued = messages.findIndex((m) => m.text === "meanwhile");
    expect(card).toBeGreaterThanOrEqual(0);
    expect(queued).toBeGreaterThan(card);
  });

  it("the engine fallback: a message sent meanwhile starts in the new segment", async () => {
    const { threadId } = await warm(plain, "Plain queued");
    plain.script([{ sleepMs: 500 }, ...fakeScripts.summary(NOTE)]);
    const compacting = compact(threadId);
    while (!t.engine.threads.isCompacting(threadId)) await new Promise((r) => setTimeout(r, 10));
    plain.script(fakeScripts.reply("after"));
    const sent = await t.engine.threads.send(t.space, threadId, { text: "meanwhile", origin: owner(t.ownerId) });
    expect(sent.kind).toBe("queued");
    expect(await compacting).toMatchObject({ ok: true });
    const segments = await listThreadSegments(t.space, threadId);
    expect(segments).toHaveLength(2);
    let runs = await listSessionRuns(t.space, segments[1]!.id);
    for (let i = 0; i < 100 && runs.length < 1; i++) {
      await new Promise((r) => setTimeout(r, 50));
      runs = await listSessionRuns(t.space, segments[1]!.id);
    }
    expect(runs).toHaveLength(1);
  });
  // #554: every reported failure of the native way falls back, and the card says why. When a
  // budget or a refusal stops the summary's runs too, the ladder ends on the clipped transcript,
  // which needs no run, so the owner's /compact still frees the context.
  it.each([
    ["unsupported", "a scratch folder cannot be guarded"],
    ["session_gone", "there is no conversation to compact"],
    ["budget", "there is no budget left for it"],
    ["refused", "a run in this space works without asking"],
    ["harness_error", "it timed out"],
    ["not_observed", "it finished without compacting"],
    ["folder", "the harness edited files during compaction"],
  ] as const)("native %s: the engine compacts, and the card names the reason", async (failure, reason) => {
    const { threadId } = await warm(native, `Native ${failure}`);
    const spy = vi
      .spyOn(t.engine.runs, "compactNative")
      .mockResolvedValueOnce({ ok: false, failure, reason });
    native.script(fakeScripts.summary(NOTE));
    try {
      expect(await compact(threadId)).toMatchObject({ ok: true });
    } finally {
      spy.mockRestore();
    }
    const segments = await listThreadSegments(t.space, threadId);
    expect(segments).toHaveLength(2);
    const [card] = await cards(segments[1]!.id);
    expect(card?.card).toMatchObject({
      kind: "compaction",
      path: "engine",
      trigger: "manual",
      fallbackNotice: expect.stringContaining(reason),
    });
  });
});
