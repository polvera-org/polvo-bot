// `/compact` by hand on a harness that compacts on request (#554): the segment and the
// conversation stay, a silent record with the numbers marks the place, and the next run loads the
// memory index again. When the harness cannot or fails, the engine compacts and says why.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_RUN_LIMITS } from "@polvo/kernel";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import { listSessionMessages, listThreadSegments, getThread } from "@polvo/db";
import type { Message } from "@polvo/db";

import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const NOTE = "The owner asked for a parser. It is half done.";
const context = (usedTokens: number): FakeStep => ({
  emit: { kind: "context", usedTokens, limitTokens: 1_048_576 },
});
const compacted = (preTokens: number, postTokens?: number, estimated = false): FakeStep => ({
  emit: {
    kind: "compacted",
    trigger: "manual",
    preTokens,
    ...(postTokens !== undefined ? { postTokens } : {}),
    ...(estimated ? { postTokensEstimated: true } : {}),
  },
});
const cards = (messages: Message[]) =>
  messages.filter((m) => m.authorKind === "system" && (m.card as { kind?: string } | null)?.kind === "compaction");

describe.skipIf(!reachable)("/compact by hand, on the harness", () => {
  let db: TestDb;
  let t: TestEngine;
  let native: FakeHarness;
  let agy: FakeHarness;
  let crab: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    native = createFakeHarness({
      id: "native",
      name: "Native",
      capabilities: { compaction: "self", manualCompact: true },
    });
    // Like Antigravity: compacts on request without saying how far, and writes without asking.
    agy = createFakeHarness({
      id: "agy",
      name: "Agy",
      capabilities: {
        compaction: "self",
        manualCompact: true,
        compactionDropDetect: true,
        unaskedWrites: true,
        fork: false,
      },
    });
    // Compacts by itself, but cannot be asked to (crabagent today).
    crab = createFakeHarness({ id: "crab", name: "Crab", capabilities: { compaction: "self" } });
    t = await startEngine({ space: await db.space(), harnesses: [native, agy, crab] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  const by = () => ({ userId: t.ownerId });
  async function say(harness: FakeHarness, threadId: string, text: string, script?: FakeStep[]) {
    if (script) harness.script(script);
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
    await t.done(sent.runId);
    return { ...sent, req: harness.runs.find((r) => r.runId === sent.runId)! };
  }
  const compact = (threadId: string) =>
    t.engine.threads.command(t.space, threadId, { kind: "compact", by: by() });
  const segments = (threadId: string) => listThreadSegments(t.space, threadId);
  const messagesOf = (sessionId: string) => listSessionMessages(t.space, sessionId);
  const lastCall = (h: FakeHarness) => h.calls.at(-1)!;

  async function chat(harness: FakeHarness, name: string, withFolder = false) {
    const ws = withFolder ? await t.workspace() : null;
    const agent = await t.agent({ name, harness: harness.id, ...(ws ? { defaultWorkspaceId: ws.id } : {}) });
    const ref = await t.engine.threads.open(t.space, agent.id);
    return { agent, ref };
  }

  it("keeps the segment and the conversation, records the numbers, and loads the memory index again", async () => {
    const { agent, ref } = await chat(native, "Keeps");
    await say(native, ref.threadId, "hello", [context(120_000), ...fakeScripts.reply("hi")]);
    writeFileSync(path.join(t.memoryDir(agent), "MEMORY.md"), "# Memory\n- keep answers short\n");
    const [before] = await segments(ref.threadId);
    const thread = (await getThread(t.space, ref.threadId))!;

    native.script([compacted(120_000, 9_000), context(9_000), ...fakeScripts.reply("Compacted.")]);
    const result = await compact(ref.threadId);
    if (!result.ok) throw new Error(`refused: ${result.reason}`);

    // The harness was asked in the conversation, with the bare command and nothing else.
    expect(lastCall(native)).toMatchObject({
      mode: "resume",
      req: { purpose: "compact", prompt: "/compact", conversationId: before!.conversationId, mcp: null },
    });
    expect(lastCall(native).req.context).toBeUndefined();
    const after = await segments(ref.threadId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: before!.id, conversationId: before!.conversationId, summary: null });
    // One divider, a silent system record: no text, the numbers as the harness said them.
    const found = cards(await messagesOf(before!.id));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      text: "",
      card: { kind: "compaction", path: "native", trigger: "manual", tokensBefore: 120_000, tokensAfter: 9_000 },
    });
    expect(found[0]!.card).not.toHaveProperty("tokensAfterEstimated");
    // The chat list says nothing of it.
    expect(await getThread(t.space, ref.threadId)).toMatchObject({
      lastMessagePreview: thread.lastMessagePreview,
      unreadCount: thread.unreadCount,
    });

    // The next run resumes the same conversation and is told its memory again, once.
    const next = await say(native, ref.threadId, "go on", fakeScripts.reply("on"));
    expect(next.req.conversationId).toBe(before!.conversationId);
    expect(next.req.context).toContain("- keep answers short");
    const later = await say(native, ref.threadId, "and then", fakeScripts.reply("ok"));
    expect(later.req.context).not.toContain("MEMORY.md");
  });

  it("an estimate is marked, and a harness that says nothing leaves the size before from the last report", async () => {
    const { ref } = await chat(native, "Estimate");
    await say(native, ref.threadId, "hello", [context(70_000), ...fakeScripts.reply("hi")]);
    native.script([compacted(70_000, 8_000, true), ...fakeScripts.reply("Compacted.")]);
    expect((await compact(ref.threadId)).ok).toBe(true);
    const [s] = await segments(ref.threadId);
    expect(cards(await messagesOf(s!.id))[0]!.card).toMatchObject({ tokensAfter: 8_000, tokensAfterEstimated: true });
    // No preTokens in the event: the last report stands in.
    native.script([{ emit: { kind: "compacted", trigger: "manual" } }, ...fakeScripts.reply("Compacted.")]);
    expect((await compact(ref.threadId)).ok).toBe(true);
    const second = cards(await messagesOf(s!.id))[1]!;
    expect(second.card).toMatchObject({ tokensBefore: 70_000, tokensAfter: null });
  });

  it("a message sent while it compacts waits, then runs below the divider in the same segment", async () => {
    const { ref } = await chat(native, "Queue");
    await say(native, ref.threadId, "hello", [context(50_000), ...fakeScripts.reply("hi")]);
    const [s] = await segments(ref.threadId);
    native.script([{ sleepMs: 300 }, compacted(50_000, 6_000), ...fakeScripts.reply("Compacted.")]);
    native.script(fakeScripts.reply("carried on"));
    const pending = compact(ref.threadId);
    await until(() => t.engine.threads.isCompacting(ref.threadId), "compacting");
    const during = await t.engine.threads.send(t.space, ref.threadId, {
      text: "are you still there?",
      origin: owner(t.ownerId),
    });
    expect(during.kind).toBe("queued");
    expect((await pending).ok).toBe(true);
    await until(async () => {
      await t.engine.idle();
      return (await t.engine.threads.queued(t.space, ref.threadId)).length === 0;
    }, "the queued message to run");
    await t.engine.idle();
    expect(await segments(ref.threadId)).toHaveLength(1);
    const all = await messagesOf(s!.id);
    const divider = cards(all)[0]!;
    const waited = all.find((m) => m.text === "are you still there?")!;
    expect(waited.status).toBe("sent");
    expect(waited.seq).toBeGreaterThan(divider.seq);
    expect(native.runs.at(-1)!.prompt).toBe("are you still there?");
  });

  it("nothing said yet: nothing to compact, and the harness is not asked", async () => {
    const { ref } = await chat(native, "Early");
    const calls = native.calls.length;
    expect((await compact(ref.threadId)).ok).toBe(true);
    expect(native.calls.length).toBe(calls);
    expect(await segments(ref.threadId)).toHaveLength(1);
  });

  it("when the harness fails, the engine compacts into a new segment and says so", async () => {
    const { ref } = await chat(native, "Fails");
    await say(native, ref.threadId, "hello", [context(60_000), ...fakeScripts.reply("hi")]);
    native.script(fakeScripts.failedResult("the model refused"));
    native.script(fakeScripts.summary(NOTE));
    const result = await compact(ref.threadId);
    if (!result.ok) throw new Error(`refused: ${result.reason}`);
    const [s0, s1] = await segments(ref.threadId);
    expect(s1).toMatchObject({ segmentIndex: 1, startedReason: "compact" });
    expect(s1!.summary).toContain(NOTE);
    // The divider sits in the new segment, whole: the engine's path, why, and what it was before.
    const card = cards(await messagesOf(s1!.id))[0]!.card;
    expect(card).toMatchObject({
      kind: "compaction",
      path: "engine",
      trigger: "manual",
      tokensBefore: 60_000,
      tokensAfter: null,
      summarySource: "harness",
      fallbackNotice: "Native compaction failed (it did not finish); compacted by Polvo instead.",
    });
    expect(cards(await messagesOf(s0!.id))).toEqual([]);
    expect(native.calls.at(-2)!.req.purpose).toBe("compact");
    expect(native.calls.at(-1)!.req.purpose).toBe("summary");
  });

  it("a harness that cannot be asked is compacted by the engine, and the notice names it", async () => {
    const { ref } = await chat(crab, "Crab");
    await say(crab, ref.threadId, "hello", [context(60_000), ...fakeScripts.reply("hi")]);
    crab.script(fakeScripts.summary(NOTE));
    expect((await compact(ref.threadId)).ok).toBe(true);
    const [, s1] = await segments(ref.threadId);
    expect(crab.calls.map((c) => c.req.purpose)).not.toContain("compact");
    expect(cards(await messagesOf(s1!.id))[0]!.card).toMatchObject({
      path: "engine",
      fallbackNotice: "Compacted by Polvo (Crab does not support manual compaction yet).",
    });
  });

  describe("a harness that writes without asking (Antigravity)", () => {
    it("its compaction is guarded: a changed folder is put back and the engine compacts instead", async () => {
      const { ref } = await chat(agy, "Guarded", true);
      const first = await say(agy, ref.threadId, "hello", [
        { writeFile: { path: "wip.md", content: "half done\n" } },
        context(500_000),
        ...fakeScripts.reply("hi"),
      ]);
      const dir = first.req.workdir;
      // The compact run edits the agent's file and adds one.
      agy.script(() => {
        writeFileSync(path.join(dir, "wip.md"), "changed behind its back\n");
        writeFileSync(path.join(dir, "added.md"), "new\n");
        return fakeScripts.reply("Compacted.");
      });
      agy.script(fakeScripts.summary(NOTE));
      const result = await compact(ref.threadId);
      if (!result.ok) throw new Error(`refused: ${result.reason}`);
      expect(lastCall(agy).req.purpose).toBe("summary");
      expect(agy.calls.at(-2)!.req).toMatchObject({ purpose: "compact", permission: "edit", prompt: "/compact" });
      expect(readFileSync(path.join(dir, "wip.md"), "utf8")).toBe("half done\n");
      expect(existsSync(path.join(dir, "added.md"))).toBe(false);
      const [, s1] = await segments(ref.threadId);
      expect(cards(await messagesOf(s1!.id))[0]!.card).toMatchObject({
        path: "engine",
        tokensBefore: 500_000,
        fallbackNotice: "Native compaction failed (harness edited files during compaction); compacted by Polvo instead.",
      });
    });

    it("`Nothing to compact yet.` is a clean no-op: no divider, same segment", async () => {
      const { ref } = await chat(agy, "Nothing", true);
      await say(agy, ref.threadId, "hello", [context(20_000), ...fakeScripts.reply("hi")]);
      agy.script(fakeScripts.reply("Nothing to compact yet."));
      const calls = agy.calls.length;
      const result = await compact(ref.threadId);
      expect(result.ok).toBe(true);
      expect(agy.calls.length).toBe(calls + 1);
      const segs = await segments(ref.threadId);
      expect(segs).toHaveLength(1);
      expect(cards(await messagesOf(segs[0]!.id))).toEqual([]);
    });

    it("compacts without saying how far: the divider keeps what it knows and leaves the rest for the next report", async () => {
      const { ref } = await chat(agy, "Silent", true);
      await say(agy, ref.threadId, "hello", [context(510_000), ...fakeScripts.reply("hi")]);
      agy.script(fakeScripts.reply("Context compacted."));
      expect((await compact(ref.threadId)).ok).toBe(true);
      const [s] = await segments(ref.threadId);
      expect(cards(await messagesOf(s!.id))[0]!.card).toMatchObject({
        path: "native",
        tokensBefore: 510_000,
        tokensAfter: null,
      });
      // The compact run said nothing of the size after: it is not a guess of the engine's.
      const next = await say(agy, ref.threadId, "go on", [context(37_000), ...fakeScripts.reply("on")]);
      expect(next.req.conversationId).toBeTruthy();
    });

    it("a scratch folder has no guard: the engine compacts and says what it did", async () => {
      const { ref } = await chat(agy, "Scratch", false);
      await say(agy, ref.threadId, "hello", [context(20_000), ...fakeScripts.reply("hi")]);
      agy.script(fakeScripts.summary(NOTE));
      const calls = agy.calls.length;
      const result = await compact(ref.threadId);
      expect(result.ok).toBe(true);
      // Asked nothing in the conversation (neither /compact nor a summary): an empty folder instead.
      const asked = agy.calls.slice(calls);
      expect(asked.map((c) => [c.mode, c.req.purpose])).toEqual([["start", "summary"]]);
      const [, s1] = await segments(ref.threadId);
      expect(cards(await messagesOf(s1!.id))[0]!.card).toMatchObject({
        path: "engine",
        summarySource: "auxiliary",
        fallbackNotice: expect.stringContaining("a scratch folder cannot be guarded"),
      });
    });
  });
});

describe.skipIf(!reachable)("/compact by hand, when the harness hangs", () => {
  let db: TestDb;
  let t: TestEngine;
  let native: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    native = createFakeHarness({
      id: "native",
      name: "Native",
      capabilities: { compaction: "self", manualCompact: true },
    });
    t = await startEngine({
      space: await db.space(),
      harnesses: [native],
      config: { limits: { ...DEFAULT_RUN_LIMITS, idleTimeoutMs: 300, killGraceMs: 200 } },
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("a compaction that times out falls back to the engine, with the reason", async () => {
    const agent = await t.agent({ name: "Hangs", harness: native.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    native.script(fakeScripts.reply("hi"));
    const sent = await t.engine.threads.send(t.space, ref.threadId, { text: "hello", origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error("not started");
    await t.done(sent.runId);
    native.script(fakeScripts.hang());
    native.script(fakeScripts.summary(NOTE));
    const result = await t.engine.threads.command(t.space, ref.threadId, { kind: "compact", by: { userId: t.ownerId } });
    if (!result.ok) throw new Error(`refused: ${result.reason}`);
    const [, s1] = await listThreadSegments(t.space, ref.threadId);
    expect(s1).toMatchObject({ startedReason: "compact" });
    const card = cards(await listSessionMessages(t.space, s1!.id))[0]!.card;
    expect(card).toMatchObject({
      path: "engine",
      fallbackNotice: "Native compaction failed (it timed out); compacted by Polvo instead.",
    });
  });
});
