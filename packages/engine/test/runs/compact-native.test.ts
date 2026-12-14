// A native manual compaction (#554): `runs.compactNative` asks the session's own harness to
// compact its live conversation, records a silent `compaction` card and keeps the session. It is
// no turn (no run row, no unread, no `onFinished`), it holds the folder's run lock so a message
// that arrives meanwhile runs after it, and each way it fails is reported apart.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import type { RunEvent } from "@polvo/kernel";
import { getSession, getThread, listSessionMessages, listSessionRuns } from "@polvo/db";

import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const report = (usedTokens: number): FakeStep => ({
  emit: { kind: "context", usedTokens, limitTokens: 1_000_000 },
});
const compacted = (o: { preTokens?: number; postTokens?: number; estimated?: boolean } = {}): FakeStep => ({
  emit: {
    kind: "compacted",
    trigger: "manual",
    ...(o.preTokens !== undefined ? { preTokens: o.preTokens } : {}),
    ...(o.postTokens !== undefined ? { postTokens: o.postTokens } : {}),
    ...(o.estimated ? { postTokensEstimated: true } : {}),
  },
});
const dividers = (events: RunEvent[]) => events.filter((e) => e.type === "context.compacted");

describe.skipIf(!reachable)("compactNative: the harness compacts its own conversation", () => {
  let db: TestDb;
  let t: TestEngine;
  /** Compacts on request and says so, like Claude Code. */
  let native: FakeHarness;
  /** Compacts on request without saying, like Antigravity: its report falls. */
  let quiet: FakeHarness;
  /** Cannot compact on request. */
  let plain: FakeHarness;
  const finished: string[] = [];

  beforeAll(async () => {
    db = await openTestDb();
    native = createFakeHarness({ id: "native", name: "Native", capabilities: { manualCompact: true } });
    quiet = createFakeHarness({
      id: "quiet",
      name: "Quiet",
      capabilities: { manualCompact: true, compactionDropDetect: true },
    });
    plain = createFakeHarness({ id: "plain", name: "Plain" });
    t = await startEngine({ space: await db.space(), harnesses: [native, quiet, plain] });
    t.engine.runs.onFinished((run) => void finished.push(run.run.id));
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  async function chat(h: FakeHarness, name: string) {
    const agent = await t.agent({ name, harness: h.id });
    return t.engine.threads.open(t.space, agent.id);
  }
  async function send(h: FakeHarness, threadId: string, text: string, script: FakeStep[]) {
    h.script(script);
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
    const out = await t.done(sent.runId);
    return { runId: sent.runId, sessionId: out.sessionId, events: await t.events(sent.runId) };
  }
  /** A chat with one turn behind it, whose conversation held `tokens`. */
  async function warm(h: FakeHarness, name: string, tokens: number) {
    const ref = await chat(h, name);
    const first = await send(h, ref.threadId, "work", [report(tokens), ...fakeScripts.reply("did it")]);
    return { threadId: ref.threadId, sessionId: first.sessionId };
  }
  const cards = async (sessionId: string) =>
    (await listSessionMessages(t.space, sessionId)).filter(
      (m) => (m.card as { kind?: unknown } | null)?.kind === "compaction",
    );
  const compactCalls = (h: FakeHarness) => h.calls.filter((c) => c.req.purpose === "compact");

  it("compacts in place: same session and conversation, one silent card, no turn", async () => {
    const { threadId, sessionId } = await warm(native, "Ok", 120_000);
    const before = await getSession(t.space, sessionId);
    const threadBefore = await getThread(t.space, threadId);
    const runsBefore = (await listSessionRuns(t.space, sessionId)).length;
    const finishedBefore = finished.length;
    native.script([compacted({ preTokens: 120_000, postTokens: 15_000 }), ...fakeScripts.reply("Compacted.")]);

    const result = await t.engine.runs.compactNative(t.space, sessionId);

    expect(result).toMatchObject({
      ok: true,
      noop: false,
      tokensBefore: 120_000,
      tokensAfter: 15_000,
      tokensAfterEstimated: false,
    });
    const call = compactCalls(native).at(-1)!;
    expect(call.mode).toBe("resume");
    expect(call.req).toMatchObject({ prompt: "/compact", conversationId: before!.conversationId, mcp: null });
    // The segment and its conversation stay.
    const after = await getSession(t.space, sessionId);
    expect(after).toMatchObject({ id: sessionId, conversationId: before!.conversationId, endedAt: null });
    expect((await getThread(t.space, threadId))!.currentSessionId).toBe(sessionId);
    // One silent system message with the card.
    const [card, ...more] = await cards(sessionId);
    expect(more).toEqual([]);
    expect(card).toMatchObject({
      authorKind: "system",
      text: "",
      card: { kind: "compaction", path: "native", trigger: "manual", tokensBefore: 120_000, tokensAfter: 15_000 },
    });
    expect(result.ok && !result.noop && result.messageId).toBe(card!.id);
    // No turn: no run row, nothing finished, the thread's preview and unread untouched.
    expect((await listSessionRuns(t.space, sessionId)).length).toBe(runsBefore);
    expect(finished.length).toBe(finishedBefore);
    const threadAfter = await getThread(t.space, threadId);
    expect(threadAfter!.lastMessageAt).toEqual(threadBefore!.lastMessageAt);
    expect(threadAfter!.unreadCount).toBe(threadBefore!.unreadCount);

    // The next turn continues the same conversation.
    const next = await send(native, threadId, "go on", fakeScripts.reply("ok"));
    expect(next.sessionId).toBe(sessionId);
    expect(native.calls.find((c) => c.req.runId === next.runId)).toMatchObject({
      mode: "resume",
      req: { conversationId: before!.conversationId },
    });
  });

  it("without postTokens, the first report after the event is the size after; preTokens falls back to the last turn's", async () => {
    const { sessionId } = await warm(native, "NoPost", 90_000);
    native.script([compacted({}), report(11_000), ...fakeScripts.reply("Compacted.")]);
    expect(await t.engine.runs.compactNative(t.space, sessionId)).toMatchObject({
      ok: true,
      noop: false,
      tokensBefore: 90_000,
      tokensAfter: 11_000,
      tokensAfterEstimated: false,
    });
  });

  it("an estimated postTokens is marked so on the card", async () => {
    const { sessionId } = await warm(native, "Estimated", 90_000);
    native.script([compacted({ postTokens: 9_000, estimated: true }), ...fakeScripts.reply("Compacted.")]);
    expect(await t.engine.runs.compactNative(t.space, sessionId)).toMatchObject({
      ok: true,
      tokensAfter: 9_000,
      tokensAfterEstimated: true,
    });
    expect((await cards(sessionId))[0]!.card).toMatchObject({ tokensAfterEstimated: true });
  });

  it("a harness that compacts without saying: the drop is the compaction, and the next turn is not a second one", async () => {
    const { threadId, sessionId } = await warm(quiet, "Drop", 200_000);
    quiet.script([report(30_000), ...fakeScripts.reply("Compacted.")]);
    expect(await t.engine.runs.compactNative(t.space, sessionId)).toMatchObject({
      ok: true,
      noop: false,
      tokensBefore: 200_000,
      tokensAfter: 30_000,
    });
    // The turn after starts small: the compaction is already recorded, so no divider again.
    const next = await send(quiet, threadId, "next", [report(31_000), ...fakeScripts.reply("ok")]);
    expect(dividers(next.events)).toEqual([]);
  });

  it("a silent harness with no report is taken at its word: the size after is not known yet", async () => {
    const { sessionId } = await warm(quiet, "NoReport", 200_000);
    quiet.script(fakeScripts.reply("Done."));
    expect(await t.engine.runs.compactNative(t.space, sessionId)).toMatchObject({
      ok: true,
      noop: false,
      tokensBefore: 200_000,
      tokensAfter: null,
    });
  });

  it("nothing to compact: a no-op, no card", async () => {
    const { sessionId } = await warm(native, "Nothing", 3_000);
    native.script(fakeScripts.reply("Nothing to compact yet."));
    expect(await t.engine.runs.compactNative(t.space, sessionId)).toEqual({ ok: true, noop: true });
    expect(await cards(sessionId)).toEqual([]);
  });

  it("the harness errors: harness_error, no card", async () => {
    const { sessionId } = await warm(native, "Errors", 80_000);
    native.script([
      { emit: { kind: "error", message: "compaction failed upstream", fatal: true } },
      { exit: { code: 1, signal: null, stderrTail: "" } },
    ]);
    const result = await t.engine.runs.compactNative(t.space, sessionId);
    expect(result).toMatchObject({ ok: false, failure: "harness_error" });
    expect(result.ok === false && result.reason).toContain("compaction failed upstream");
    expect(await cards(sessionId)).toEqual([]);
  });

  it("the run ends with no compaction seen: not_observed", async () => {
    const { sessionId } = await warm(native, "Unseen", 80_000);
    native.script(fakeScripts.reply("Sure."));
    expect(await t.engine.runs.compactNative(t.space, sessionId)).toMatchObject({
      ok: false,
      failure: "not_observed",
    });
    // A silent harness whose report did not fall did not compact either.
    const q = await warm(quiet, "NoFall", 80_000);
    quiet.script([report(79_000), ...fakeScripts.reply("Done.")]);
    expect(await t.engine.runs.compactNative(t.space, q.sessionId)).toMatchObject({
      ok: false,
      failure: "not_observed",
    });
    expect(await cards(sessionId)).toEqual([]);
  });

  it("the session is gone, or has no conversation: session_gone; a harness that cannot: unsupported", async () => {
    expect(
      await t.engine.runs.compactNative(t.space, "00000000-0000-4000-8000-000000000000"),
    ).toMatchObject({ ok: false, failure: "session_gone" });
    const fresh = await chat(native, "Fresh");
    expect(await t.engine.runs.compactNative(t.space, fresh.sessionId)).toMatchObject({
      ok: false,
      failure: "session_gone",
    });
    const p = await warm(plain, "Plain", 80_000);
    expect(await t.engine.runs.compactNative(t.space, p.sessionId)).toMatchObject({
      ok: false,
      failure: "unsupported",
    });
    expect(compactCalls(plain)).toEqual([]);
  });

  it("holds the folder's run lock: a message that arrives meanwhile runs after the compaction", async () => {
    const { threadId, sessionId } = await warm(native, "Busy", 150_000);
    native.script([
      { sleepMs: 600 },
      compacted({ preTokens: 150_000, postTokens: 20_000 }),
      ...fakeScripts.reply("Compacted."),
    ]);
    const asked = compactCalls(native).length;
    const compacting = t.engine.runs.compactNative(t.space, sessionId);
    // Let the compaction take the lock and start.
    while (compactCalls(native).length === asked) await new Promise((r) => setTimeout(r, 20));
    const callsBefore = native.calls.length;
    native.script(fakeScripts.reply("after"));
    const sent = await t.engine.threads.send(t.space, threadId, { text: "meanwhile", origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`meanwhile was ${sent.kind}`);
    await new Promise((r) => setTimeout(r, 200));
    // The run waits for the lock: the harness has not been called for it yet.
    expect(native.calls.length).toBe(callsBefore);
    const result = await compacting;
    expect(result).toMatchObject({ ok: true, noop: false });
    await t.done(sent.runId);
    const turn = native.calls.findIndex((c) => c.req.runId === sent.runId);
    expect(turn).toBeGreaterThanOrEqual(callsBefore);
    expect(native.calls[turn]).toMatchObject({ mode: "resume" });
    // Same session, the card sits before the arriving message's run.
    const run = (await listSessionRuns(t.space, sessionId)).find((x) => x.id === sent.runId)!;
    expect(run.sessionId).toBe(sessionId);
    const [card] = await cards(sessionId);
    expect(card).toBeDefined();
  });
  it("a new conversation id from the compaction: the run that waited on the lock resumes it, not the old one", async () => {
    const { threadId, sessionId } = await warm(native, "Moved", 150_000);
    native.script([
      { sleepMs: 600 },
      { emit: { kind: "conversation", id: "conv-after-compact" } },
      compacted({ preTokens: 150_000, postTokens: 20_000 }),
      ...fakeScripts.reply("Compacted."),
    ]);
    const asked = compactCalls(native).length;
    const compacting = t.engine.runs.compactNative(t.space, sessionId);
    while (compactCalls(native).length === asked) await new Promise((r) => setTimeout(r, 20));
    native.script(fakeScripts.reply("after"));
    const sent = await t.engine.threads.send(t.space, threadId, { text: "meanwhile", origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`meanwhile was ${sent.kind}`);
    expect(await compacting).toMatchObject({ ok: true, noop: false });
    await t.done(sent.runId);
    expect((await getSession(t.space, sessionId))!.conversationId).toBe("conv-after-compact");
    expect(native.calls.find((c) => c.req.runId === sent.runId)).toMatchObject({
      mode: "resume",
      req: { conversationId: "conv-after-compact" },
    });
  });
});
