import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Session } from "../src/index.js";
import type { TenantContext, TestSpaces } from "./helpers.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE, SQLITE, withSpaceDb } from "./helpers.js";
import { recordNativeCompaction } from "../src/usecases/engine.js";
import { createAgent } from "../src/repos/agents.js";
import { appendMessage, listSessionMessages } from "../src/repos/messages.js";
import {
  appendRunEvents,
  createRun,
  firstContextTokens,
  firstContextTokensAfter,
  finishRun,
  lastContextLimitTokens,
  lastContextTokens,
  lastRunCompacted,
} from "../src/repos/runs.js";
import {
  ensureCurrentSegment,
  getOrCreateAgentThread,
  getThread,
  startSegment,
} from "../src/repos/threads.js";

const reachable = SQLITE || (await postgresReachable());
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

const CARD = { kind: "compaction", path: "native", trigger: "manual", tokensBefore: 9000 };

describe.skipIf(!reachable)("compaction records and context tokens", () => {
  let t: TestSpaces;
  let S: TenantContext;

  beforeAll(async () => {
    t = await openTestDb({ max: 6 });
    S = (await t.space("compaction-records")).ctx;
  });
  afterAll(async () => {
    await t.cleanup();
  });

  const ref = () => ({ id: S.spaceId, schemaName: S.schemaName });
  const card = (session: Session) =>
    withSpaceDb(S, (db) =>
      appendMessage(db, { sessionId: session.id, author: { kind: "system", ref: null }, text: "", card: CARD, silent: true }),
    );
  const chat = async (slug: string): Promise<{ thread: string; session: Session }> =>
    withSpaceDb(S, async (db) => {
      const a = await createAgent(db, { name: slug, slug });
      const thread = await getOrCreateAgentThread(db, a.id);
      return { thread: thread.id, session: await ensureCurrentSegment(db, thread.id) };
    });

  /** A finished run of the session whose events are `usage` reports of these context sizes. */
  const run = async (
    session: Session,
    events: { type: string; data: Record<string, unknown> }[],
  ): Promise<{ id: string; seq: number }> => {
    const r = await withSpaceDb(S, (db) =>
      createRun(db, { sessionId: session.id, agentId: session.agentId!, harness: "claude" }),
    );
    if (!r.ok) throw new Error("run");
    await withSpaceDb(S, (db) =>
      appendRunEvents(
        db,
        r.run.id,
        events.map((e, i) => ({ seq: i + 1, type: e.type, data: e.data })),
      ),
    );
    await withSpaceDb(S, (db) => finishRun(db, r.run.id, { status: "succeeded" }));
    // Runs order by created_at: keep them apart.
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { id: r.run.id, seq: r.run.seq };
  };
  const usage = (contextTokens?: number) => ({
    type: "usage",
    data: contextTokens === undefined ? { inputTokens: 1 } : { contextTokens },
  });

  it("firstContextTokens reads the oldest report, lastContextTokens the newest", async () => {
    const { session } = await chat("first-last");
    const q = () => withSpaceDb(S, (db) => firstContextTokens(db, session.id));
    expect(await q()).toBeNull();
    await run(session, [usage(), usage(1200), usage(1500)]);
    await run(session, [usage(9000)]);
    expect(await q()).toBe(1200);
    expect(await withSpaceDb(S, (db) => lastContextTokens(db, session.id))).toBe(9000);
  });

  it("lastContextLimitTokens reads the newest report that names the window", async () => {
    const { session } = await chat("limit");
    const q = () => withSpaceDb(S, (db) => lastContextLimitTokens(db, session.id));
    expect(await q()).toBeNull();
    await run(session, [{ type: "usage", data: { contextTokens: 1000, contextLimitTokens: 32_000 } }]);
    await run(session, [usage(2000)]);
    expect(await q()).toBe(32_000);
  });

  it("firstContextTokensAfter reads the first report of a run after the seq", async () => {
    const { session } = await chat("first-after");
    const a = await run(session, [usage(100_000)]);
    const b = await run(session, [usage(), usage(30_000), usage(31_000)]);
    await run(session, [usage(40_000)]);
    const after = (seq: number) => withSpaceDb(S, (db) => firstContextTokensAfter(db, session.id, seq));
    expect(await after(a.seq)).toBe(30_000);
    expect(await after(0)).toBe(100_000);
    expect(await after(b.seq)).toBe(40_000);
    expect(await after(2 ** 40)).toBeNull();
    // Another session's runs never answer.
    const other = await chat("first-after-other");
    expect(await withSpaceDb(S, (db) => firstContextTokensAfter(db, other.session.id, 0))).toBeNull();
  });

  it("appendMessage silent leaves the chat list as it was but still stamps the session", async () => {
    const { thread, session } = await chat("silent");
    await withSpaceDb(S, (db) =>
      appendMessage(db, { sessionId: session.id, author: { kind: "agent" }, text: "Hello there" }),
    );
    const before = (await withSpaceDb(S, (db) => getThread(db, thread)))!;
    expect(before).toMatchObject({ lastMessagePreview: "Hello there", unreadCount: 1 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const { message } = await withSpaceDb(S, (db) =>
      appendMessage(db, {
        sessionId: session.id,
        author: { kind: "system", ref: null },
        text: "",
        card: CARD,
        silent: true,
      }),
    );
    expect(message).toMatchObject({ authorKind: "system", text: "", card: CARD });
    const after = (await withSpaceDb(S, (db) => getThread(db, thread)))!;
    expect(after.lastMessagePreview).toBe("Hello there");
    expect(after.unreadCount).toBe(1);
    expect(after.lastMessageAt).toEqual(before.lastMessageAt);
    const touched = (await withSpaceDb(S, (db) => listSessionMessages(db, session.id))).length;
    expect(touched).toBe(2);
  });

  it("lastRunCompacted sees a native compaction card between the runs, and only there", async () => {
    const { session } = await chat("card");
    const compacted = (except: string) => withSpaceDb(S, (db) => lastRunCompacted(db, session.id, except));
    const first = await run(session, [usage(50_000)]);
    // The card comes after `first`, before the run asking.
    await card(session);
    const second = await run(session, [usage(8_000)]);
    expect(await compacted(second.id)).toBe(true);
    // The next run no longer sees it: `second` ran after the card.
    const third = await run(session, [usage(9_000)]);
    expect(await compacted(third.id)).toBe(false);
    // The first run never sees it: the card is after it.
    expect(await compacted(first.id)).toBe(false);
    // An unrelated system message is not a compaction.
    await withSpaceDb(S, (db) =>
      appendMessage(db, { sessionId: session.id, author: { kind: "system" }, text: "", card: { kind: "other" } }),
    );
    const fourth = await run(session, [usage(9_500)]);
    expect(await compacted(fourth.id)).toBe(false);
    // A card from a non-system author does not count either.
    await withSpaceDb(S, (db) =>
      appendMessage(db, { sessionId: session.id, author: { kind: "agent" }, text: "", card: CARD }),
    );
    const fifth = await run(session, [usage(9_600)]);
    expect(await compacted(fifth.id)).toBe(false);
  });

  it("lastRunCompacted: a card newer than the run asking is not its news", async () => {
    const { session } = await chat("card-later");
    await run(session, [usage(50_000)]);
    const asking = await run(session, [usage(8_000)]);
    await card(session);
    expect(await withSpaceDb(S, (db) => lastRunCompacted(db, session.id, asking.id))).toBe(false);
  });

  it("recordNativeCompaction puts the divider above the messages queued while it ran", async () => {
    const { thread, session } = await chat("native-queue");
    await withSpaceDb(S, (db) =>
      appendMessage(db, { sessionId: session.id, author: { kind: "agent" }, text: "earlier" }),
    );
    const queued = await withSpaceDb(S, async (db) => [
      (await appendMessage(db, { sessionId: session.id, author: { kind: "owner" }, text: "q1", status: "queued" })).message,
      (await appendMessage(db, { sessionId: session.id, author: { kind: "owner" }, text: "q2", status: "queued" })).message,
    ]);
    const before = (await withSpaceDb(S, (db) => getThread(db, thread)))!;
    const card = await recordNativeCompaction(ref(), session.id, CARD);
    expect(card).toMatchObject({ authorKind: "system", text: "", card: CARD, sessionId: session.id });
    const all = await withSpaceDb(S, (db) => listSessionMessages(db, session.id));
    expect(all.map((m) => m.text)).toEqual(["earlier", "", "q1", "q2"]);
    const [q1, q2] = queued.map((m) => m.id);
    const byId = new Map(all.map((m) => [m.id, m.seq]));
    expect(byId.get(q1!)!).toBeGreaterThan(card.seq);
    expect(byId.get(q2!)!).toBeGreaterThan(byId.get(q1!)!);
    expect(all.filter((m) => m.status === "queued")).toHaveLength(2);
    const after = (await withSpaceDb(S, (db) => getThread(db, thread)))!;
    expect(after.lastMessagePreview).toBe(before.lastMessagePreview);
    expect(after.unreadCount).toBe(before.unreadCount);
  });

  it("SegmentStart.compactionCard lands in the new segment strictly above the moved queue", async () => {
    const { thread, session } = await chat("segment-card");
    await withSpaceDb(S, async (db) => {
      await appendMessage(db, { sessionId: session.id, author: { kind: "owner" }, text: "q1", status: "queued" });
      await appendMessage(db, { sessionId: session.id, author: { kind: "owner" }, text: "q2", status: "queued" });
    });
    const card = { kind: "compaction", path: "engine", trigger: "manual", tokensBefore: 5, fallbackNotice: "n" };
    const next = (await withSpaceDb(S, (db) =>
      startSegment(db, thread, { reason: "compact", summary: "s", compactionCard: card }),
    ))!;
    const all = await withSpaceDb(S, (db) => listSessionMessages(db, next.id));
    expect(all.map((m) => m.text)).toEqual(["", "q1", "q2"]);
    expect(all[0]).toMatchObject({ authorKind: "system", card });
    expect(all[1]!.seq).toBeGreaterThan(all[0]!.seq);
    expect(all[2]!.seq).toBeGreaterThan(all[1]!.seq);
    expect(await withSpaceDb(S, (db) => listSessionMessages(db, session.id))).toEqual([]);
    // Silent: the chat list shows nothing of the divider.
    expect(await withSpaceDb(S, (db) => getThread(db, thread))).toMatchObject({ unreadCount: 0 });
    // Without a card no message is written.
    const plain = (await withSpaceDb(S, (db) => startSegment(db, thread, { reason: "new" })))!;
    const moved = await withSpaceDb(S, (db) => listSessionMessages(db, plain.id));
    expect(moved.map((m) => m.text)).toEqual(["q1", "q2"]);
  });
});
