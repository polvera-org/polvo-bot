// The verbatim tail of an engine compaction and its card (#554): the new segment's first request
// carries the newest whole turns of the old one within a token budget; the card records why.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FAKE_MODELS, createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import { listSessionMessages, listThreadSegments } from "@polvo/db";

import {
  TAIL_MAX_TURNS,
  TAIL_OLDER_ITEM_MAX,
  TAIL_RECENT_ITEM_MAX,
  boundTailTurns,
  recordItems,
  tailMaxChars,
} from "../../src/runs/record.js";
import { fallbackNotice } from "../../src/threads/compaction.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

describe("tailMaxChars: a tenth of the window, 8k to 20k tokens", () => {
  it.each([
    [null, 51_200],
    [32_000, 32_000],
    [128_000, 51_200],
    [200_000, 80_000],
    [1_000_000, 80_000],
  ])("window %s → %i characters", (window, chars) => {
    expect(tailMaxChars(window)).toBe(chars);
  });
});

describe("boundTailTurns", () => {
  const turn = (i: number, size = 10) => [`Owner: q${i} ${"x".repeat(size)}`, `You: a${i} ${"y".repeat(size)}`];

  it("keeps at most TAIL_MAX_TURNS whole turns, oldest dropped", () => {
    const lines = Array.from({ length: 9 }, (_, i) => turn(i)).flat();
    const out = boundTailTurns(lines, 80_000);
    expect(TAIL_MAX_TURNS).toBe(6);
    expect(out.lines).toHaveLength(12);
    expect(out.lines[0]!.startsWith("Owner: q3")).toBe(true);
    expect(out.dropped).toBe(6);
  });

  it("never parts an owner message from its reply when a turn does not fit", () => {
    const lines = [...turn(0, 400), ...turn(1, 400), ...turn(2, 400)];
    const one = turn(2, 400).reduce((n, l) => n + l.length + 1, 0);
    const out = boundTailTurns(lines, one * 2 - 1);
    expect(out.lines).toEqual(turn(2, 400));
    expect(out.dropped).toBe(4);
  });

  it("clips the newest turn when it alone is over the bound", () => {
    const out = boundTailTurns(turn(0, 5_000), 1_000);
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]!.length).toBeLessThanOrEqual(1_000);
    expect(out.lines[0]!.startsWith("Owner: q0")).toBe(true);
  });

  it("gives the newest two turns 12k per item and older turns 3k", () => {
    const big = (i: number) => [`Owner: q${i}`, `You: a${i} ${"z".repeat(20_000)}`];
    const out = boundTailTurns([0, 1, 2, 3].flatMap(big), 200_000);
    const answers = out.lines.filter((l) => l.startsWith("You:"));
    expect(answers.map((l) => l.length)).toEqual([
      TAIL_OLDER_ITEM_MAX,
      TAIL_OLDER_ITEM_MAX,
      TAIL_RECENT_ITEM_MAX,
      TAIL_RECENT_ITEM_MAX,
    ]);
  });
});

describe("recordItems: a long answer is not cut at 1500", () => {
  const run = (report: unknown) => ({
    id: "r1",
    seq: 2,
    status: "succeeded" as const,
    endReason: null,
    turns: 1,
    report,
  });
  const msg = { seq: 1, authorKind: "owner" as const, text: "go", status: "sent" as const, runId: null };

  it("reads the whole answer, not the summary, up to itemMax", () => {
    const answer = "a".repeat(5_000);
    const [, line] = recordItems({
      messages: [msg],
      runs: [run({ answer, summary: "short" })],
      currentRunId: null,
      itemMax: TAIL_RECENT_ITEM_MAX,
    });
    expect(line!.length).toBe("You: ".length + 5_000);
  });

  it("still clips at 1500 by default", () => {
    const [, line] = recordItems({
      messages: [msg],
      runs: [run({ answer: "a".repeat(5_000) })],
      currentRunId: null,
    });
    expect(line!.length).toBeLessThanOrEqual(1_500);
  });
});

describe("fallbackNotice", () => {
  it("joins why the engine compacted and why the note is not the harness's own", () => {
    expect(fallbackNotice("Cursor cannot compact on request", "used an auxiliary summary (x)")).toBe(
      "Compacted by Polvo instead of the harness (Cursor cannot compact on request). Used an auxiliary summary (x).",
    );
    expect(fallbackNotice(null, null)).toBeNull();
    expect(fallbackNotice(null, "model summary failed (y); used clipped transcript")).toBe(
      "Model summary failed (y); used clipped transcript.",
    );
  });
});

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("engine compaction: the tail and the card", () => {
  let db: TestDb;
  let t: TestEngine;
  let cursor: FakeHarness;
  /** Lists its models without a window: only its own reports say how big the window is. */
  let small: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    cursor = createFakeHarness({
      id: "cursor-ish",
      name: "Cursor-ish",
      capabilities: { resume: false, fork: false, compaction: "engine" },
    });
    small = createFakeHarness({
      id: "small-window",
      name: "Small window",
      capabilities: { resume: false, fork: false, compaction: "engine" },
      models: FAKE_MODELS.map(({ contextWindowTokens: _w, ...m }) => m),
    });
    t = await startEngine({ space: await db.space(), harnesses: [cursor, small] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  async function say(threadId: string, text: string, reply: string) {
    cursor.script(fakeScripts.reply(reply));
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`was ${sent.kind}`);
    await t.done(sent.runId);
  }

  it("a manual /compact: the card says why, and the next run carries the recent turns verbatim", async () => {
    const agent = await t.agent({ harness: cursor.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    for (let i = 1; i <= 8; i++) await say(ref.threadId, `question ${i}`, `answer ${i} ${"detail ".repeat(400)}END${i}`);

    cursor.script(fakeScripts.summary("NOTE: the summary."));
    const result = await t.engine.threads.command(t.space, ref.threadId, {
      kind: "compact",
      by: { userId: t.ownerId },
    });
    expect(result).toMatchObject({ ok: true });

    const segments = await listThreadSegments(t.space, ref.threadId);
    expect(segments).toHaveLength(2);
    const cards = (await listSessionMessages(t.space, segments[1]!.id)).filter(
      (m) => (m.card as { kind?: unknown } | null)?.kind === "compaction",
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]!.card).toMatchObject({
      kind: "compaction",
      path: "engine",
      trigger: "manual",
      tokensAfter: null,
      summarySource: "auxiliary",
    });
    expect((cards[0]!.card as { fallbackNotice: string }).fallbackNotice).toContain(
      "Compacted by Polvo instead of the harness",
    );

    await say(ref.threadId, "and now?", "ok");
    const req = cursor.calls.at(-1)!.req;
    const carried = `${req.instructions ?? ""}\n${req.context ?? ""}`;
    expect(carried).toContain("NOTE: the summary.");
    // The newest six turns, whole; the oldest two are left to the summary.
    for (const i of [3, 4, 5, 6, 7, 8]) {
      expect(carried).toContain(`Owner: question ${i}`);
      expect(carried).toContain(`END${i}`);
    }
    expect(carried).not.toContain("Owner: question 2 ");
    expect(carried).toContain("verbatim");
  });
  it("a model list without a window: the tail is sized to the window the segment before reported", async () => {
    const agent = await t.agent({ harness: small.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    for (let i = 1; i <= 8; i++) {
      small.script([
        { emit: { kind: "context", usedTokens: 4_000 + i, limitTokens: 32_000 } },
        ...fakeScripts.reply(`answer ${i} ${"detail ".repeat(1500)}END${i}`),
      ]);
      const sent = await t.engine.threads.send(t.space, ref.threadId, { text: `question ${i}`, origin: owner(t.ownerId) });
      if (sent.kind !== "started") throw new Error(`was ${sent.kind}`);
      await t.done(sent.runId);
    }
    small.script(fakeScripts.summary("NOTE: small."));
    expect(
      await t.engine.threads.command(t.space, ref.threadId, { kind: "compact", by: { userId: t.ownerId } }),
    ).toMatchObject({ ok: true });
    small.script(fakeScripts.reply("ok"));
    const sent = await t.engine.threads.send(t.space, ref.threadId, { text: "and now?", origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`was ${sent.kind}`);
    await t.done(sent.runId);
    const req = small.calls.at(-1)!.req;
    const carried = `${req.instructions ?? ""}\n${req.context ?? ""}`;
    // A 32k window gives the 8k-token floor (32k characters): five turns, where the 128k default
    // (51k characters) would have kept six.
    for (const i of [4, 5, 6, 7, 8]) expect(carried).toContain(`Owner: question ${i}`);
    expect(carried).not.toContain("Owner: question 3");
  });
});
