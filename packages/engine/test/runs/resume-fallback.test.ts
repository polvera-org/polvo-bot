// A resumed chat that cannot be continued, and one the harness cannot measure.
//
// A run that resumes the session's conversation and fails before it says or does anything starts
// over once as a fresh conversation that carries the record of the turns, with a notice. It never
// does so after output, after the owner's stop or the budget. A harness that cannot report its
// context (`contextUsage: false`) gets a bound instead: past it, the chat counts as nearly full.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getRun, getSession, listThreadSegments, updateSession } from "@polvo/db";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import type { RunEvent } from "@polvo/kernel";

import { CHAT_RUNS_BOUND } from "../../src/index.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const NOTICE =
  "Blind could not continue the earlier chat; started a fresh one with the conversation so far.";
const NOTE = "The owner asked for a parser. It is half done.";

/**
 * Like Cursor: resume can be switched off (a restart, a CLI update), and while it is off a fresh
 * chat's id is not reported, because that chat is removed with the run.
 */
function switchable(inner: FakeHarness): { harness: FakeHarness; resume(on: boolean): void } {
  let on = true;
  const capabilities = {
    ...inner.capabilities,
    get resume() {
      return on;
    },
  };
  const harness: FakeHarness = {
    ...inner,
    capabilities,
    async start(req) {
      const handle = await inner.start(req);
      if (on) return handle;
      async function* events() {
        for await (const ev of handle.events) if (ev.kind !== "conversation") yield ev;
      }
      return { ...handle, events: events() };
    },
  };
  return {
    harness,
    resume: (v) => {
      on = v;
    },
  };
}

/** A resumed chat that is gone: the process exits without a result and says nothing. */
const gone: FakeStep[] = [{ exit: { code: 1, signal: null, stderrTail: "chat not found" } }];

describe.skipIf(!reachable)("resuming a chat that cannot be continued", () => {
  let db: TestDb;
  let t: TestEngine;
  // Like Cursor with resume on: it resumes, but reports no context usage; the engine compacts.
  let blind: FakeHarness;
  // Like Cursor with resume off.
  let fresh: FakeHarness;
  // Like Cursor with resume on and no cost or token counts: the engine's estimate is all there
  // is, once at factor 1 and once at the plugin's estimate factor 3.
  let unpriced: FakeHarness;
  let tripled: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    blind = createFakeHarness({
      id: "blind",
      name: "Blind",
      capabilities: { contextUsage: false, compaction: "engine" },
    });
    fresh = createFakeHarness({ id: "fresh", name: "Fresh", capabilities: { resume: false } });
    const estimated = {
      contextUsage: false,
      compaction: "engine" as const,
      cost: "none" as const,
      usage: false,
    };
    unpriced = createFakeHarness({ id: "unpriced", capabilities: estimated });
    tripled = createFakeHarness({
      id: "tripled",
      capabilities: estimated,
      billing: { mode: "metered", estimateFactor: 3 },
    });
    t = await startEngine({
      space: await db.space(),
      harnesses: [blind, fresh, unpriced, tripled],
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  async function send(threadId: string, text: string) {
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
    return sent;
  }
  async function say(harness: FakeHarness, threadId: string, text: string, script?: FakeStep[]) {
    if (script) harness.script(script);
    const sent = await send(threadId, text);
    const outcome = await t.done(sent.runId);
    const events = await t.events(sent.runId);
    const calls = harness.calls.filter((c) => c.req.runId === sent.runId);
    return { ...sent, outcome, events, calls };
  }
  const session = (id: string) => t.db((d) => getSession(d, id));
  const notices = (events: RunEvent[]) =>
    events.flatMap((e) => (e.type === "notice" ? [e.message] : []));

  async function chat(harness: FakeHarness, name: string) {
    const agent = await t.agent({ name, harness: harness.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(harness, ref.threadId, "what is 2+2?", fakeScripts.reply("It is 4."));
    const conversationId = (await session(first.sessionId))!.conversationId;
    expect(conversationId).toBeTruthy();
    return { ref, sessionId: first.sessionId, conversationId: conversationId! };
  }

  it("starts over once, fresh and with the record, when the resume fails before any output", async () => {
    const { ref, sessionId, conversationId } = await chat(blind, "Retry");
    blind.script(gone);
    blind.script(fakeScripts.reply("Sunny."));
    const second = await say(blind, ref.threadId, "and the weather?");

    expect(second.outcome).toMatchObject({ state: "succeeded", summary: "Sunny." });
    expect(second.calls.map((c) => c.mode)).toEqual(["resume", "start"]);
    expect(second.calls[0]!.req.conversationId).toBe(conversationId);
    const retry = second.calls[1]!.req;
    expect(retry.conversationId ?? null).toBeNull();
    expect(retry.instructions).toContain("conversation-record");
    expect(retry.instructions).toContain("Owner: what is 2+2?");
    expect(retry.instructions).toContain("You: It is 4.");
    expect(notices(second.events)).toContain(NOTICE);
    // The failed resume's error is not shown: the run did not fail.
    expect(second.events.some((e) => e.type === "error")).toBe(false);
    // The session now holds the fresh conversation, and the next message resumes that one.
    const now = (await session(sessionId))!.conversationId;
    expect(now).toBeTruthy();
    expect(now).not.toBe(conversationId);
    const third = await say(blind, ref.threadId, "thanks", fakeScripts.reply("ok"));
    expect(third.calls.map((c) => c.mode)).toEqual(["resume"]);
    expect(third.calls[0]!.req.conversationId).toBe(now);
  });

  it("starts over when the resumed harness reports a failure with nothing said", async () => {
    const { ref } = await chat(blind, "Refused");
    blind.script([
      {
        emit: { kind: "result", ok: false, text: "no such chat", stopReason: "error", numTurns: 0 },
      },
    ]);
    blind.script(fakeScripts.reply("Back."));
    const second = await say(blind, ref.threadId, "hello again");
    expect(second.calls.map((c) => c.mode)).toEqual(["resume", "start"]);
    expect(second.outcome.state).toBe("succeeded");
  });

  it("starts over at most once", async () => {
    const { ref, sessionId, conversationId } = await chat(blind, "Twice");
    blind.script(gone);
    blind.script(gone);
    const second = await say(blind, ref.threadId, "anyone?");
    expect(second.calls.map((c) => c.mode)).toEqual(["resume", "start"]);
    expect(second.outcome.state).toBe("failed");
    expect(notices(second.events)).toContain(NOTICE);
    // The fresh attempt's own error is shown.
    expect(second.events.some((e) => e.type === "error")).toBe(true);
    // Both failed before any output, so the cause was likely not the chat: it is kept.
    expect((await session(sessionId))!.conversationId).toBe(conversationId);
    const third = await say(blind, ref.threadId, "back?", fakeScripts.reply("yes"));
    expect(third.calls.map((c) => c.mode)).toEqual(["resume"]);
    expect(third.calls[0]!.req.conversationId).toBe(conversationId);
  });

  it("never starts over after a refusal before the run started (retry: false), and shows it as is", async () => {
    const { ref, sessionId, conversationId } = await chat(blind, "Refusal");
    const refusal =
      "cursor: could not prepare the run (Cursor's home folder holds a file that makes Cursor start other programs on every run (/h/.cursor/mcp.json).)";
    // What a harness's `failedHandle(message, prepared, { retry: false })` sends.
    blind.script([
      { emit: { kind: "error", message: refusal, fatal: true, retry: false } },
      { exit: { code: null, signal: null, stderrTail: "" } },
    ]);
    const second = await say(blind, ref.threadId, "still there?");
    expect(second.calls.map((c) => c.mode)).toEqual(["resume"]);
    expect(second.outcome.state).toBe("failed");
    // No claim that the chat could not be continued: the refusal is what the owner reads.
    expect(notices(second.events)).not.toContain(NOTICE);
    const errors = second.events.flatMap((e) => (e.type === "error" ? [e.message] : []));
    expect(errors).toEqual([refusal]);
    // The chat itself was never the problem: the session keeps it.
    expect((await session(sessionId))!.conversationId).toBe(conversationId);
  });

  it("starts over when the resume lands in another chat", async () => {
    const { ref, sessionId, conversationId } = await chat(blind, "Elsewhere");
    // What the Cursor harness sends when the CLI reports another chat id; it stops the child.
    blind.script([
      {
        emit: {
          kind: "error",
          message: `cursor-agent reported chat other-chat, expected ${conversationId}`,
          fatal: true,
        },
      },
      { exit: { code: null, signal: "SIGTERM", stderrTail: "" } },
    ]);
    blind.script(fakeScripts.reply("Fresh."));
    const second = await say(blind, ref.threadId, "still there?");
    expect(second.calls.map((c) => c.mode)).toEqual(["resume", "start"]);
    expect(second.outcome).toMatchObject({ state: "succeeded", summary: "Fresh." });
    expect(second.calls[1]!.req.instructions).toContain("You: It is 4.");
    expect(second.events.some((e) => e.type === "error")).toBe(false);
    const now = (await session(sessionId))!.conversationId;
    expect(now).toBeTruthy();
    expect(now).not.toBe(conversationId);
  });

  it("a run that starts over costs both attempts", async () => {
    const { ref } = await chat(blind, "Twice paid");
    blind.script([
      { emit: { kind: "cost", microusd: 50_000, mode: "total", estimated: false } },
      ...gone,
    ]);
    // Above the engine's own estimate before the report (the meter keeps the higher of the two).
    blind.script(fakeScripts.reply("Paid.", { costMicrousd: 20_000 }));
    const second = await say(blind, ref.threadId, "how much?");
    expect(second.calls.map((c) => c.mode)).toEqual(["resume", "start"]);
    expect(second.outcome).toMatchObject({ state: "succeeded", costMicrousd: 70_000 });
  });

  it("the fresh attempt keeps the estimate factor", async () => {
    const reply = "x".repeat(40_000);
    const costOf = async (harness: FakeHarness) => {
      const { ref } = await chat(harness, `Factor ${harness.id}`);
      harness.script(gone);
      harness.script([
        { emit: { kind: "text", messageId: "m1", text: reply, delta: false } },
        { emit: { kind: "turn", n: 1 } },
        { emit: { kind: "result", ok: true, text: "done", stopReason: "end_turn" } },
      ]);
      const second = await say(harness, ref.threadId, "again");
      expect(second.calls.map((c) => c.mode)).toEqual(["resume", "start"]);
      expect(second.outcome.state).toBe("succeeded");
      return (await t.db((d) => getRun(d, second.runId)))!.costMicrousd;
    };
    const one = await costOf(unpriced);
    const three = await costOf(tripled);
    expect(one).toBeGreaterThan(0);
    // Both attempts at the factor (names and ids in the instructions differ a little).
    expect(three / one).toBeGreaterThan(2.9);
    expect(three / one).toBeLessThan(3.1);
  });

  it("does not start over after a reply or a tool call", async () => {
    const { ref, sessionId, conversationId } = await chat(blind, "Said");
    const said = await say(blind, ref.threadId, "go on", fakeScripts.crash("boom"));
    expect(said.calls.map((c) => c.mode)).toEqual(["resume"]);
    expect(said.outcome.state).toBe("failed");
    expect(notices(said.events)).not.toContain(NOTICE);
    expect(said.events.some((e) => e.type === "error")).toBe(true);

    const tooled = await say(blind, ref.threadId, "edit it", [
      fakeScripts.harnessTool()[0]!,
      { exit: { code: 1, signal: null, stderrTail: "boom" } },
    ]);
    expect(tooled.calls.map((c) => c.mode)).toEqual(["resume"]);
    expect(tooled.outcome.state).toBe("failed");
    expect((await session(sessionId))!.conversationId).toBe(conversationId);
  });

  it("does not start over after the owner's stop", async () => {
    const { ref, sessionId, conversationId } = await chat(blind, "Stopped");
    blind.script([{ hang: true }]);
    const sent = await send(ref.threadId, "wait");
    await until(() => blind.calls.some((c) => c.req.runId === sent.runId), "the resume");
    await t.engine.runs.stop(t.space, sent.runId, { userId: t.ownerId });
    expect(await t.done(sent.runId)).toMatchObject({ state: "cancelled", endReason: "user" });
    expect(blind.calls.filter((c) => c.req.runId === sent.runId)).toHaveLength(1);
    expect(notices(await t.events(sent.runId))).not.toContain(NOTICE);
    expect((await session(sessionId))!.conversationId).toBe(conversationId);
  });

  it("does not start over when the budget ends the run", async () => {
    const agent = await t.agent({ name: "Broke", harness: blind.id, runCapMicrousd: 10_000 });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await say(blind, ref.threadId, "hi", fakeScripts.reply("hi", { costMicrousd: 1_000 }));
    const capped = await say(blind, ref.threadId, "spend", [
      { emit: { kind: "cost", microusd: 12_500, mode: "total", estimated: false } },
      { hang: true },
    ]);
    expect(capped.outcome).toMatchObject({ state: "capped", endReason: "budget" });
    expect(capped.calls.map((c) => c.mode)).toEqual(["resume"]);
    expect(notices(capped.events)).not.toContain(NOTICE);
  });

  it("starts fresh, with the record, when resume is off but an old chat id is stored", async () => {
    const agent = await t.agent({ name: "Stale", harness: fresh.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(fresh, ref.threadId, "what is 2+2?", fakeScripts.reply("It is 4."));
    // An id from before resume was switched off.
    await t.db((d) => updateSession(d, first.sessionId, { conversationId: "old-chat" }));
    const second = await say(fresh, ref.threadId, "again", fakeScripts.reply("Still 4."));
    expect(second.calls.map((c) => c.mode)).toEqual(["start"]);
    expect(second.calls[0]!.req.conversationId ?? null).toBeNull();
    expect(second.calls[0]!.req.instructions).toContain("You: It is 4.");
    expect(notices(second.events)).not.toContain(NOTICE);
    // The stale id is forgotten: once resume is back, it would skip this turn.
    expect((await session(first.sessionId))!.conversationId).not.toBe("old-chat");
  });

  it("forgets a chat that resume was off for, so the turns in between are not lost", async () => {
    const toggled = switchable(
      createFakeHarness({
        id: "toggled",
        name: "Toggled",
        capabilities: { contextUsage: false, compaction: "engine" },
      }),
    );
    const h = toggled.harness;
    const t2 = await startEngine({ space: await db.space(), harnesses: [h] });
    try {
      const agent = await t2.agent({ name: "Toggled", harness: h.id });
      const ref = await t2.engine.threads.open(t2.space, agent.id);
      const run = async (text: string, script: FakeStep[]) => {
        h.script(script);
        const sent = await t2.engine.threads.send(t2.space, ref.threadId, {
          text,
          origin: owner(t2.ownerId),
        });
        if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
        await t2.done(sent.runId);
        return { ...sent, calls: h.calls.filter((c) => c.req.runId === sent.runId) };
      };
      const first = await run("hello", fakeScripts.reply("hi"));
      const stored = () => t2.db((d) => getSession(d, first.sessionId));
      expect((await stored())!.conversationId).toBeTruthy();

      toggled.resume(false);
      const off = await run("the hint is PELICAN", fakeScripts.reply("noted"));
      expect(off.calls.map((c) => c.mode)).toEqual(["start"]);
      expect((await stored())!.conversationId).toBeNull();

      toggled.resume(true);
      const back = await run("what was the hint?", fakeScripts.reply("PELICAN"));
      expect(back.calls.map((c) => c.mode)).toEqual(["start"]);
      expect(back.calls[0]!.req.instructions).toContain("conversation-record");
      expect(back.calls[0]!.req.instructions).toContain("Owner: the hint is PELICAN");
      expect((await stored())!.conversationId).toBeTruthy();
    } finally {
      await t2.dispose();
    }
  });
});

describe.skipIf(!reachable)("the bound on a chat the harness cannot measure", () => {
  let db: TestDb;
  let t: TestEngine;
  let blind: FakeHarness;
  // Cannot report its context and compacts by itself: the engine has no compaction to offer.
  let selfish: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    blind = createFakeHarness({
      id: "blind",
      name: "Blind",
      capabilities: { contextUsage: false, compaction: "engine" },
    });
    selfish = createFakeHarness({
      id: "selfish",
      name: "Selfish",
      capabilities: { contextUsage: false, compaction: "self" },
    });
    t = await startEngine({ space: await db.space(), harnesses: [blind, selfish] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  async function say(harness: FakeHarness, threadId: string, text: string, script?: FakeStep[]) {
    if (script) harness.script(script);
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
    await t.done(sent.runId);
    return { ...sent, calls: harness.calls.filter((c) => c.req.runId === sent.runId) };
  }
  const segments = (id: string) => t.db((d) => listThreadSegments(d, id));

  it(`compacts after ${CHAT_RUNS_BOUND} runs, and the next run starts from the summary`, async () => {
    const agent = await t.agent({ name: "Long", harness: blind.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    for (let i = 1; i < CHAT_RUNS_BOUND; i++) {
      const r = await say(blind, ref.threadId, `turn ${i}`, fakeScripts.reply(`ok ${i}`));
      expect(r.calls[0]!.mode).toBe(i === 1 ? "start" : "resume");
    }
    expect(await segments(ref.threadId)).toHaveLength(1);

    blind.script(fakeScripts.reply("last"));
    blind.script(fakeScripts.summary(NOTE));
    await say(blind, ref.threadId, `turn ${CHAT_RUNS_BOUND}`);
    const [s0, s1] = await until(async () => {
      const all = await segments(ref.threadId);
      return all.length === 2 ? all : null;
    }, "the compacted segment");
    expect(s1).toMatchObject({ startedReason: "compact", summary: NOTE, harness: "blind" });
    // The summary was asked of the old chat.
    const asked = blind.calls.find((c) => c.req.purpose === "summary")!;
    expect(asked).toMatchObject({ mode: "resume" });
    expect(asked.req.conversationId).toBe(s0!.conversationId);

    const next = await say(blind, ref.threadId, "carry on", fakeScripts.reply("on it"));
    expect(next.calls.map((c) => c.mode)).toEqual(["start"]);
    expect(next.calls[0]!.req.conversationId ?? null).toBeNull();
    expect(next.calls[0]!.req.instructions).toContain(NOTE);
    expect(next.sessionId).toBe(s1!.id);
  });

  it("does not compact a run with many turns: billed input is not the chat's size", async () => {
    const agent = await t.agent({ name: "Busy", harness: blind.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await say(blind, ref.threadId, "one", fakeScripts.reply("ok"));
    // Forty model calls over a small context: their input adds up to far more than any window.
    const turns: FakeStep[] = Array.from({ length: 40 }, (_, i) => ({
      emit: { kind: "turn", n: i + 1 },
    }));
    blind.script([
      ...turns,
      { emit: { kind: "cost", microusd: 5_000, mode: "total", estimated: false } },
      { emit: { kind: "usage", inputTokens: 2_000_000, outputTokens: 10, mode: "total" } },
      ...fakeScripts.reply("done").filter((s) => !("emit" in s && s.emit.kind === "usage")),
    ]);
    const busy = await say(blind, ref.threadId, "two");
    expect(busy.calls.map((c) => c.mode)).toEqual(["resume"]);
    const next = await say(blind, ref.threadId, "three", fakeScripts.reply("ok"));
    expect(next.calls.map((c) => c.mode)).toEqual(["resume"]);
    expect(await segments(ref.threadId)).toHaveLength(1);
  });

  it("without engine compaction, forgets the chat so the next run carries the record", async () => {
    const agent = await t.agent({ name: "Self", harness: selfish.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    let last = null as Awaited<ReturnType<typeof say>> | null;
    for (let i = 1; i <= CHAT_RUNS_BOUND; i++)
      last = await say(selfish, ref.threadId, `turn ${i}`, fakeScripts.reply(`ok ${i}`));
    expect((await t.db((d) => getSession(d, last!.sessionId)))!.conversationId).toBeNull();
    expect(await segments(ref.threadId)).toHaveLength(1);
    const next = await say(selfish, ref.threadId, "carry on", fakeScripts.reply("on it"));
    expect(next.calls.map((c) => c.mode)).toEqual(["start"]);
    expect(next.calls[0]!.req.instructions).toContain("conversation-record");
    expect(next.calls[0]!.req.instructions).toContain("You: ok 1");
  });
});
