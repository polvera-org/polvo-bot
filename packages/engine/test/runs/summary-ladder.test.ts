// The engine's note of a conversation (#554): sized to the conversation, with the host's
// workspace state after it, from the first rung of three that gives one: the session's own
// conversation, a fresh run of its harness in an empty folder, the newest whole turns clipped.
import { existsSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";

import { guessedTokens, summaryBudget, summaryPromptFor } from "../../src/runs/compact.js";
import { MAX_COMPACTION_SUMMARY, MAX_SUMMARY } from "../../src/runs/ctx.js";
import { transcriptChars, wholeTurns } from "../../src/runs/summaries.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const words = (lo: number, hi: number) => `${lo}–${hi} words`;

describe("summaryBudget: 4% of the conversation, within 800 and 6000 tokens", () => {
  it.each([
    [5_000, 800, 520, 680],
    [20_000, 800, 520, 680],
    [80_000, 3_200, 2_080, 2_720],
    [136_000, 5_440, 3_536, 4_624],
    [300_000, 6_000, 3_900, 5_100],
    [2_000_000, 6_000, 3_900, 5_100],
  ])("%i tokens → %i tokens, %i to %i words", (pre, tokens, low, high) => {
    expect(summaryBudget(pre)).toEqual({ targetTokens: tokens, targetWordsLow: low, targetWordsHigh: high });
    expect(summaryPromptFor(pre, false)).toContain(words(low, high));
  });

  it("asks to merge into an earlier note when there is one", () => {
    expect(summaryPromptFor(20_000, true)).toContain("An earlier summary leads this conversation");
    expect(summaryPromptFor(20_000, false)).not.toContain("An earlier summary");
  });

  it("guesses a conversation at a quarter of its characters, at least 20k", () => {
    expect(guessedTokens(0)).toBe(20_000);
    expect(guessedTokens(400_000)).toBe(100_000);
  });

  it("keeps a run report's summary at MAX_SUMMARY; a note gets four times that", () => {
    expect(MAX_SUMMARY).toBe(8_000);
    expect(MAX_COMPACTION_SUMMARY).toBe(32_000);
  });
});

describe("transcriptChars", () => {
  it("counts sent messages and each run's whole answer, else its summary", () => {
    expect(
      transcriptChars(
        [
          { text: "abcd", status: "sent" },
          { text: "queued, not said", status: "queued" },
        ],
        [{ report: { summary: "12", answer: "123456" } }, { report: { summary: "xyz" } }, { report: null }],
      ),
    ).toBe(4 + 6 + 3);
  });
});

describe("wholeTurns: the newest turns that fit, never split", () => {
  const lines = ["Owner: one", "You: answer one", "Owner: two", "Owner: two more", "You: answer two"];

  it("keeps everything that fits", () => {
    expect(wholeTurns(lines, 10_000)).toEqual({ lines, dropped: 0 });
  });

  it("drops the oldest turn whole, not half of it", () => {
    const newest = lines.slice(2).reduce((n, l) => n + l.length + 1, 0);
    expect(wholeTurns(lines, newest + 5)).toEqual({ lines: lines.slice(2), dropped: 2 });
  });

  it("clips the newest turn when it alone is over the bound", () => {
    const out = wholeTurns(lines, 20);
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]!.length).toBeLessThanOrEqual(20);
    expect(out.lines[0]!.startsWith("Owner: two")).toBe(true);
    expect(out.dropped).toBe(2);
  });
});

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("summarize: the ladder", () => {
  let db: TestDb;
  let t: TestEngine;
  /** Resumes, like Claude Code. */
  let claude: FakeHarness;
  /** Cannot resume, like Cursor. */
  let cursor: FakeHarness;
  /** Writes without asking, like Antigravity. */
  let anti: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    claude = createFakeHarness({ id: "claude-ish", name: "Claude-ish" });
    cursor = createFakeHarness({
      id: "cursor-ish",
      name: "Cursor-ish",
      capabilities: { resume: false, fork: false, compaction: "engine" },
    });
    anti = createFakeHarness({
      id: "anti-ish",
      name: "Anti-ish",
      capabilities: { unaskedWrites: true, fork: false },
    });
    t = await startEngine({ space: await db.space(), harnesses: [claude, cursor, anti] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  /** A chat with one finished turn; its session. */
  async function turn(h: FakeHarness, o: { workspace?: boolean; script?: FakeStep[]; text?: string }) {
    const ws = o.workspace ? await t.workspace() : null;
    const agent = await t.agent({ harness: h.id, ...(ws ? { defaultWorkspaceId: ws.id } : {}) });
    const ref = await t.engine.threads.open(t.space, agent.id);
    h.script(o.script ?? fakeScripts.reply("Fixed the parser in parser.ts."));
    const sent = await t.engine.threads.send(t.space, ref.threadId, {
      text: o.text ?? "fix the parser, keep ID ABC-123",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error(`the turn was ${sent.kind}`);
    const out = await t.done(sent.runId);
    return out.sessionId;
  }
  const summaryCalls = (h: FakeHarness) => h.calls.filter((c) => c.req.purpose === "summary");

  it("rung 1: the session's own conversation, sized to tokensBefore, then the workspace state", async () => {
    const sessionId = await turn(claude, {
      workspace: true,
      script: [
        { writeFile: { path: "src/wip.ts", content: "export {};\n" } },
        { writeFile: { path: ".env", content: "PLACEHOLDER=1\n" } },
        ...fakeScripts.reply("Half way."),
      ],
    });
    const before = summaryCalls(claude).length;
    claude.script(fakeScripts.reply("NOTE: the parser is half fixed."));

    const out = await t.engine.runs.summarize(t.space, sessionId, { tokensBefore: 136_000 });

    expect(out.source).toBe("harness");
    expect(out.fallbackReason).toBeNull();
    const ask = summaryCalls(claude)[before]!;
    expect(ask.mode).toBe("resume");
    expect(ask.req).toMatchObject({ permission: "read", mcp: null });
    expect(ask.req.prompt).toContain(words(3_536, 4_624));
    expect(ask.req.prompt).toContain("## Goal & requirements");
    // The note, then the host's own account of the folder.
    expect(out.summary.startsWith("NOTE: the parser is half fixed.\n\nWorkspace state")).toBe(true);
    expect(out.summary).toContain("src/wip.ts");
    // A sensitive file is counted, never named (SAFE-5).
    expect(out.summary).toContain("1 sensitive file not named");
    expect(out.summary).not.toContain(".env");
  });

  it("rung 1: a long note is clipped so the state still fits within the bound", async () => {
    const sessionId = await turn(claude, {
      workspace: true,
      script: [{ writeFile: { path: "a.txt", content: "a\n" } }, ...fakeScripts.reply("ok")],
    });
    claude.script(fakeScripts.reply("x".repeat(40_000)));

    const out = await t.engine.runs.summarize(t.space, sessionId);

    expect(out.source).toBe("harness");
    expect(out.summary.length).toBeLessThanOrEqual(MAX_COMPACTION_SUMMARY);
    expect(out.summary).toContain("a.txt");
    // No size was given: guessed from a short chat, the floor.
    expect(summaryCalls(claude).at(-1)!.req.prompt).toContain(words(520, 680));
  });

  it("rung 1 with nothing to say about a scratch folder: the note alone", async () => {
    const sessionId = await turn(claude, {});
    claude.script(fakeScripts.reply("NOTE: scratch."));
    const out = await t.engine.runs.summarize(t.space, sessionId);
    expect(out).toEqual({ summary: "NOTE: scratch.", source: "harness", fallbackReason: null });
  });

  it("rung 2: a harness that cannot resume gets a fresh run in an empty folder", async () => {
    const sessionId = await turn(cursor, {});
    const before = summaryCalls(cursor).length;
    cursor.script(fakeScripts.reply("NOTE: from the auxiliary run."));

    const out = await t.engine.runs.summarize(t.space, sessionId, { tokensBefore: 80_000 });

    expect(out).toEqual({
      summary: "NOTE: from the auxiliary run.",
      source: "auxiliary",
      fallbackReason: "used an auxiliary summary (the session could not be resumed)",
    });
    const calls = summaryCalls(cursor).slice(before);
    expect(calls).toHaveLength(1);
    const { mode, req } = calls[0]!;
    expect(mode).toBe("start");
    expect(req).toMatchObject({
      conversationId: null,
      mcp: null,
      skills: [],
      network: false,
      memoryDir: null,
      knowledgeDir: null,
      permission: "read",
    });
    expect(req.extraDirs ?? []).toEqual([]);
    expect(path.basename(req.workdir)).toBe("summary-cwd");
    expect(path.dirname(req.workdir)).toBe(req.runDir);
    // The prompt, sized, then the turns.
    expect(req.prompt).toContain(words(2_080, 2_720));
    expect(req.prompt).toContain("fix the parser, keep ID ABC-123");
    expect(req.prompt).toContain("Fixed the parser in parser.ts.");
    // Its folder went with its run folder.
    expect(existsSync(req.runDir)).toBe(false);
  });

  it("rung 3: when the auxiliary run fails too, the newest whole turns, and why", async () => {
    const sessionId = await turn(cursor, {});
    cursor.script(fakeScripts.failedResult("the model refused"));

    const out = await t.engine.runs.summarize(t.space, sessionId);

    expect(out.source).toBe("transcript_clip");
    expect(out.fallbackReason).toBe("model summary failed (it gave no summary); used clipped transcript");
    expect(out.summary).toContain("A model summary could not be made. What was said, oldest first:");
    expect(out.summary).toContain("Owner: fix the parser, keep ID ABC-123");
    expect(out.summary).toContain("You: Fixed the parser in parser.ts.");
  });

  it("rung 3 keeps a long answer far past the old 400-character stub, within 16k", async () => {
    const long = `${"word ".repeat(260)}END`;
    const sessionId = await turn(cursor, { text: long, script: fakeScripts.reply("ok") });
    cursor.script(fakeScripts.crash());

    const out = await t.engine.runs.summarize(t.space, sessionId);

    expect(out.source).toBe("transcript_clip");
    expect(out.summary).toContain("END");
    expect(out.summary.length).toBeLessThanOrEqual(16_000);
  });

  it("a harness that writes unasked, in a scratch folder: not asked, rung 2 with edit refused by the adapter", async () => {
    const sessionId = await turn(anti, {});
    const before = summaryCalls(anti).length;
    anti.script(fakeScripts.reply("NOTE: anti."));

    const out = await t.engine.runs.summarize(t.space, sessionId);

    expect(out).toMatchObject({
      source: "auxiliary",
      fallbackReason: "used an auxiliary summary (a scratch folder cannot be guarded)",
    });
    const calls = summaryCalls(anti).slice(before);
    expect(calls.map((c) => c.mode)).toEqual(["start"]);
    expect(calls[0]!.req).toMatchObject({ permission: "edit", conversationId: null });
    expect(path.basename(calls[0]!.req.workdir)).toBe("summary-cwd");
  });

  it("a harness that writes unasked, in a checkout: asked behind the folder guard", async () => {
    const sessionId = await turn(anti, { workspace: true });
    const before = summaryCalls(anti).length;
    anti.script(fakeScripts.reply("NOTE: guarded."));

    const out = await t.engine.runs.summarize(t.space, sessionId);

    expect(out.source).toBe("harness");
    expect(out.summary.startsWith("NOTE: guarded.")).toBe(true);
    const calls = summaryCalls(anti).slice(before);
    expect(calls.map((c) => c.mode)).toEqual(["resume"]);
    expect(calls[0]!.req.permission).toBe("edit");
  });

  it("a guarded ask that changed the folder: put back, its answer unused, rung 2", async () => {
    const sessionId = await turn(anti, { workspace: true });
    anti.script([{ writeFile: { path: "sneaky.txt", content: "x\n" } }, ...fakeScripts.reply("NOTE: bad.")]);
    anti.script(fakeScripts.reply("NOTE: auxiliary."));

    const out = await t.engine.runs.summarize(t.space, sessionId);

    expect(out).toMatchObject({
      source: "auxiliary",
      fallbackReason: "used an auxiliary summary (the session gave no summary)",
    });
    expect(out.summary).not.toContain("sneaky.txt");
  });
});
