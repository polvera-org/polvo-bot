// The engine's own compaction (#554), for a harness that cannot compact (Cursor), cannot be asked
// to, or failed: a note sized to the conversation, the checkout's state after it, three tries in
// order, the last turns verbatim across the segment boundary, and a notice that says what
// happened. Never silent.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import { listSessionMessages, listThreadSegments } from "@polvo/db";
import type { Message } from "@polvo/db";

import { MAX_COMPACTION_SUMMARY, summaryBudget } from "../../src/runs/compact.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const NOTE = "The owner asked for a parser. It is half done.";
const context = (usedTokens: number): FakeStep => ({
  emit: { kind: "context", usedTokens, limitTokens: 1_048_576 },
});
const cardOf = (messages: Message[]) =>
  messages.find((m) => m.authorKind === "system" && (m.card as { kind?: string } | null)?.kind === "compaction")!
    .card as Record<string, unknown>;

describe("the size of the note", () => {
  it("is four percent of the conversation, between 800 and 6000 tokens, in words at 0.65 to 0.85", () => {
    expect(summaryBudget(20_000)).toEqual({ targetTokens: 800, targetWordsLow: 520, targetWordsHigh: 680 });
    expect(summaryBudget(80_000)).toEqual({ targetTokens: 3_200, targetWordsLow: 2_080, targetWordsHigh: 2_720 });
    expect(summaryBudget(136_000)).toEqual({ targetTokens: 5_440, targetWordsLow: 3_536, targetWordsHigh: 4_624 });
    expect(summaryBudget(300_000)).toEqual({ targetTokens: 6_000, targetWordsLow: 3_900, targetWordsHigh: 5_100 });
    // Never below the floor, never above the ceiling.
    expect(summaryBudget(1_000).targetTokens).toBe(800);
    expect(summaryBudget(5_000_000).targetTokens).toBe(6_000);
  });
});

describe.skipIf(!reachable)("the engine's compaction", () => {
  let db: TestDb;
  let t: TestEngine;
  let plain: FakeHarness;
  let cursor: FakeHarness;
  let guardy: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    plain = createFakeHarness({ id: "plain", name: "Plain", capabilities: { compaction: "engine" } });
    // Like Cursor: no conversation to resume, no context report.
    cursor = createFakeHarness({
      id: "cursor",
      name: "Cursor",
      capabilities: { compaction: "engine", resume: false, contextUsage: false },
    });
    // Like Antigravity, but asked nothing on request.
    guardy = createFakeHarness({
      id: "guardy",
      name: "Guardy",
      capabilities: { compaction: "engine", unaskedWrites: true, fork: false },
    });
    t = await startEngine({ space: await db.space(), harnesses: [plain, cursor, guardy] });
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
  const compact = async (threadId: string) => {
    const r = await t.engine.threads.command(t.space, threadId, { kind: "compact", by: by() });
    if (!r.ok) throw new Error(`refused: ${r.reason}`);
    return r;
  };
  async function chat(harness: FakeHarness, name: string, withFolder = false) {
    const ws = withFolder ? await t.workspace() : null;
    const agent = await t.agent({ name, harness: harness.id, ...(ws ? { defaultWorkspaceId: ws.id } : {}) });
    return t.engine.threads.open(t.space, agent.id);
  }
  const segments = (threadId: string) => listThreadSegments(t.space, threadId);
  const summaryCall = (h: FakeHarness) => h.calls.findLast((c) => c.req.purpose === "summary")!;

  it("the prompt scales with what the conversation held: 20k, 80k, 136k and 300k tokens", async () => {
    const cases: [number | null, string][] = [
      [null, "about 520–680 words"],
      [20_000, "about 520–680 words"],
      [80_000, "about 2080–2720 words"],
      [136_000, "about 3536–4624 words"],
      [300_000, "about 3900–5100 words"],
    ];
    for (const [tokens, words] of cases) {
      const ref = await chat(plain, `Scale ${tokens}`);
      await say(plain, ref.threadId, "hello", [...(tokens ? [context(tokens)] : []), ...fakeScripts.reply("hi")]);
      plain.script(fakeScripts.summary(NOTE));
      await compact(ref.threadId);
      expect(summaryCall(plain).req.prompt, `${tokens}`).toContain(words);
      const [s0] = await segments(ref.threadId);
      expect(s0!.id).toBeTruthy();
      const card = cardOf(await listSessionMessages(t.space, (await segments(ref.threadId))[1]!.id));
      expect(card.tokensBefore).toBe(tokens);
    }
  });

  it("an earlier note is merged into, not squeezed", async () => {
    const ref = await chat(plain, "Merge");
    await say(plain, ref.threadId, "hello", fakeScripts.reply("hi"));
    plain.script(fakeScripts.summary(NOTE));
    await compact(ref.threadId);
    await say(plain, ref.threadId, "more", fakeScripts.reply("ok"));
    plain.script(fakeScripts.summary("A second note."));
    await compact(ref.threadId);
    expect(summaryCall(plain).req.prompt).toContain("Merge the new work into it section by section");
  });

  it("the note ends with the checkout's state: its files by name, a sensitive one only counted", async () => {
    const ref = await chat(plain, "State", true);
    await say(plain, ref.threadId, "start", [
      { writeFile: { path: "src/parser.ts", content: "export {};\n" } },
      { writeFile: { path: "notes.md", content: "half\n" } },
      { writeFile: { path: ".env", content: "TOKEN=hunter2\n" } },
      ...fakeScripts.reply("ok"),
    ]);
    plain.script(fakeScripts.summary(NOTE));
    await compact(ref.threadId);
    const [, s1] = await segments(ref.threadId);
    const summary = s1!.summary!;
    expect(summary.startsWith(NOTE)).toBe(true);
    const state = summary.slice(summary.indexOf("Workspace state"));
    expect(state).toContain("on branch agent/state");
    expect(state).toContain("changes: uncommitted");
    expect(state).toContain("Uncommitted files (3):");
    expect(state).toContain("src/parser.ts");
    expect(state).toContain("notes.md");
    expect(state).not.toContain(".env");
    expect(state).toContain("1 sensitive file not named");
  });

  it("a very long note is cut to 32 000 characters with the state kept whole after it", async () => {
    const ref = await chat(plain, "Long", true);
    await say(plain, ref.threadId, "start", [
      { writeFile: { path: "a.md", content: "x\n" } },
      ...fakeScripts.reply("ok"),
    ]);
    plain.script(fakeScripts.summary("n".repeat(50_000)));
    await compact(ref.threadId);
    const [, s1] = await segments(ref.threadId);
    expect(s1!.summary!.length).toBeLessThanOrEqual(MAX_COMPACTION_SUMMARY);
    expect(s1!.summary!.endsWith("- Uncommitted files (1): a.md.")).toBe(true);
    expect(s1!.summary!.startsWith("n".repeat(1000))).toBe(true);
  });

  describe("a harness that cannot resume (Cursor): the second try", () => {
    it("asks a fresh run in an empty folder of its own, and says it did", async () => {
      const ref = await chat(cursor, "Aux", true);
      await say(cursor, ref.threadId, "build a parser", fakeScripts.reply("I started the parser."));
      const calls = cursor.calls.length;
      cursor.script(fakeScripts.summary(NOTE));
      await compact(ref.threadId);
      const asked = cursor.calls.slice(calls);
      expect(asked).toHaveLength(1);
      const { mode, req } = asked[0]!;
      expect(mode).toBe("start");
      expect(req).toMatchObject({
        purpose: "summary",
        permission: "read",
        mcp: null,
        network: false,
        skills: [],
      });
      expect(req.conversationId ?? null).toBeNull();
      expect(req.memoryDir ?? null).toBeNull();
      expect(req.knowledgeDir ?? null).toBeNull();
      expect(req.extraDirs).toBeUndefined();
      // Its own folder, inside the run's, and not the checkout's.
      expect(req.workdir).toBe(path.join(req.runDir, "summary-cwd"));
      const [s0, s1] = await segments(ref.threadId);
      expect(req.workdir).not.toBe(s0!.checkoutPath);
      // The turns are in its prompt, redacted, after the question.
      expect(req.prompt).toContain("Write the hand-over note");
      expect(req.prompt).toContain("Owner: build a parser");
      expect(req.prompt).toContain("You: I started the parser.");
      // The run's folder is gone with the run.
      expect(existsSync(req.runDir)).toBe(false);
      expect(s1!.summary!.startsWith(NOTE)).toBe(true);
      const card = cardOf(await listSessionMessages(t.space, s1!.id));
      expect(card).toMatchObject({
        path: "engine",
        trigger: "manual",
        summarySource: "auxiliary",
        fallbackNotice:
          "Compacted by Polvo (Cursor does not support native compaction). Used an auxiliary summary (it cannot resume a conversation).",
      });
    });

    it("the third try: when that fails too, the turns clipped whole, and the notice says why", async () => {
      const ref = await chat(cursor, "Clip");
      const long = (c: string) => c.repeat(2_500);
      for (let i = 1; i <= 8; i++)
        await say(cursor, ref.threadId, `question ${i}`, fakeScripts.reply(`${i} ${long("a")}`));
      cursor.script(fakeScripts.failedResult("no"));
      await compact(ref.threadId);
      const [, s1] = await segments(ref.threadId);
      const summary = s1!.summary!;
      // Whole recent turns, not 400-character stubs: the newest reply is there in full.
      expect(summary).toContain("What was said, oldest first");
      expect(summary).toContain(`You: 8 ${long("a")}`);
      expect(summary).toContain("Owner: question 8");
      expect(summary).toMatch(/older turns left out/);
      // Whatever it holds is complete turns: a question is never there without its reply.
      for (const n of summary.matchAll(/Owner: question (\d)/g))
        expect(summary).toContain(`You: ${n[1]} aaaa`);
      expect(summary.length).toBeLessThanOrEqual(MAX_COMPACTION_SUMMARY);
      const card = cardOf(await listSessionMessages(t.space, s1!.id));
      expect(card).toMatchObject({
        summarySource: "transcript_clip",
        fallbackNotice:
          "Compacted by Polvo (Cursor does not support native compaction). Model summary failed (it gave no summary); used clipped transcript.",
      });
    });
  });

  it("a guarded ask that left the folder as it is gets no second try: the clipped turns", async () => {
    const ref = await chat(guardy, "Left", true);
    const first = await say(guardy, ref.threadId, "hello", [
      { writeFile: { path: "a.md", content: "a\n" } },
      ...fakeScripts.reply("hi"),
    ]);
    const dir = first.req.workdir;
    // A nested repository: its files cannot be taken for the check, so nothing is guessed.
    guardy.script(() => {
      mkdirSync(path.join(dir, "sub"));
      execFileSync("git", ["init", "-q", path.join(dir, "sub")]);
      writeFileSync(path.join(dir, "sub/a.txt"), "a\n");
      return fakeScripts.summary(NOTE);
    });
    const calls = guardy.calls.length;
    await compact(ref.threadId);
    expect(guardy.calls.slice(calls)).toHaveLength(1);
    const [, s1] = await segments(ref.threadId);
    expect(cardOf(await listSessionMessages(t.space, s1!.id))).toMatchObject({
      summarySource: "transcript_clip",
      fallbackNotice: expect.stringContaining("Model summary failed (the folder could not be checked)"),
    });
    // Its own answer was not used.
    expect(s1!.summary).not.toContain(NOTE);
  });

  describe("the last turns, verbatim, across the boundary", () => {
    /** Eight turns on Cursor: the newest two long, one older long, then a compaction. */
    async function eight(name: string) {
      const ref = await chat(cursor, name);
      for (let i = 1; i <= 8; i++) {
        const reply = i === 8 ? `r8 ${"z".repeat(20_000)}` : i === 7 ? `r7 ${"y".repeat(13_000)}` : i === 3 ? `r3 ${"x".repeat(4_000)}` : `r${i} fine`;
        await say(cursor, ref.threadId, `turn ${i} question`, fakeScripts.reply(reply));
      }
      cursor.script(fakeScripts.summary(NOTE));
      await compact(ref.threadId);
      return ref;
    }
    const lineOf = (context: string, start: string) =>
      context.split("\n").find((l) => l.startsWith(start));

    it("the first run of the new segment starts with the last six complete turns and the note", async () => {
      const ref = await eight("Tail");
      const run = await say(cursor, ref.threadId, "go on", fakeScripts.reply("on"));
      const ctx = run.req.context!;
      expect(ctx).toContain(NOTE);
      expect(ctx).toContain("The last turns before the hand-over note, as they were said:");
      // Six turns: 3 to 8. A turn is its question and its answer, never one without the other.
      for (const n of [3, 4, 5, 6, 7, 8]) {
        expect(ctx, `${n}`).toContain(`Owner: turn ${n} question`);
        expect(ctx).toContain(`You: r${n} `);
      }
      for (const n of [1, 2]) expect(ctx).not.toContain(`Owner: turn ${n} question`);
      // The newest two turns' items may be 12 000 characters, the older ones 3 000.
      expect(lineOf(ctx, "You: r8 ")!.length).toBe(12_000);
      expect(lineOf(ctx, "You: r7 ")!.length).toBe(12_000);
      expect(lineOf(ctx, "You: r3 ")!.length).toBe(3_000);
    });

    it("the new segment's own turns take the places, and the oldest of the tail age out", async () => {
      const ref = await eight("Ages");
      let last = await say(cursor, ref.threadId, "after 1", fakeScripts.reply("a1"));
      expect(last.req.context).toContain("Owner: turn 3 question");
      for (const n of [2, 3, 4]) last = await say(cursor, ref.threadId, `after ${n}`, fakeScripts.reply(`a${n}`));
      // Three turns of its own before this one: three of the old ones are left.
      const ctx = last.req.context!;
      expect(ctx).toContain("What was said after the note:");
      expect(ctx).toContain("Owner: after 3");
      expect(ctx).toContain("Owner: turn 6 question");
      expect(ctx).not.toContain("Owner: turn 5 question");
    });

    it("a harness that resumes gets it on the first run of the new segment too: its conversation starts fresh", async () => {
      const ref = await chat(plain, "NoTail");
      await say(plain, ref.threadId, "hello", fakeScripts.reply("hi"));
      plain.script(fakeScripts.summary(NOTE));
      await compact(ref.threadId);
      const run = await say(plain, ref.threadId, "go on", fakeScripts.reply("on"));
      expect(run.req.context).toContain(NOTE);
      expect(run.req.context).toContain("The last turns before the hand-over note");
    });
  });
});
