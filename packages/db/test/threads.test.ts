import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Agent, ThreadItem } from "../src/index.js";
import type { TenantContext } from "./helpers.js";
import { sql } from "../src/sql.js";
import {
  openTestDb,
  postgresReachable,
  SKIP_MESSAGE,
  withSpaceDb,
  withSpaceTx,
  SQLITE,
} from "./helpers.js";
import type { TestSpaces } from "./helpers.js";
import { createAgent } from "../src/repos/agents.js";
import { createAutomation } from "../src/repos/automations.js";
import { appendMessage } from "../src/repos/messages.js";
import { createRun, finishRun } from "../src/repos/runs.js";
import { listThreadSegments } from "../src/repos/sessions.js";
import {
  clearThread,
  createThread,
  ensureCurrentSegment,
  getCurrentSegment,
  getOrCreateAgentThread,
  getOrCreateRoutineThread,
  getThread,
  getThreadByOriginKey,
  listThreads,
  markThreadRead,
  newSegment,
  pageThread,
  recordThreadActivity,
  releaseThreadOriginKey,
  setThreadState,
  startSegment,
} from "../src/repos/threads.js";
import { createWorkspace } from "../src/repos/workspaces.js";
import { lastClearTimes } from "../src/usecases/api.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

const textOf = (i: ThreadItem): string =>
  i.kind === "message" ? i.message.text : `run:${i.run.harness}`;

describe.skipIf(!reachable)("threads: one persistent thread per agent", () => {
  let t: TestSpaces;
  let S: TenantContext;
  let ada: Agent;
  let bob: Agent;

  beforeAll(async () => {
    t = await openTestDb({ max: 6 });
    S = (await t.space("threads")).ctx;
    [ada, bob] = await withSpaceDb(S, async (db) => [
      await createAgent(db, { name: "Ada", slug: "ada" }),
      await createAgent(db, { name: "Bob", slug: "bob" }),
    ]);
  });
  afterAll(async () => {
    await t.cleanup();
  });

  it("get-or-create returns one thread per agent, even under concurrency", async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, () => withSpaceDb(S, (db) => getOrCreateAgentThread(db, ada.id))),
    );
    const ids = new Set(results.map((r) => r.id));
    expect(ids.size).toBe(1);
    const thread = results[0]!;
    expect(thread).toMatchObject({
      kind: "agent",
      agentId: ada.id,
      title: "Ada",
      segmentCount: 0,
      unreadCount: 0,
    });
    expect(await withSpaceDb(S, (db) => getCurrentSegment(db, thread.id))).toBeNull();
  });

  it("segments: first, then /new keeps history, /clear hides it", async () => {
    const thread = await withSpaceDb(S, (db) => getOrCreateAgentThread(db, ada.id));
    const first = await withSpaceDb(S, (db) => ensureCurrentSegment(db, thread.id));
    expect(first).toMatchObject({
      threadId: thread.id,
      segmentIndex: 0,
      startedReason: "first",
      kind: "chat",
      agentId: ada.id,
    });
    // ensure is idempotent while a segment is open
    expect((await withSpaceDb(S, (db) => ensureCurrentSegment(db, thread.id))).id).toBe(first.id);

    await withSpaceDb(S, async (db) => {
      await appendMessage(db, {
        sessionId: first.id,
        author: { kind: "owner", ref: "u1" },
        text: "hello",
      });
      const run = await createRun(db, { sessionId: first.id, agentId: ada.id, harness: "claude" });
      if (!run.ok) throw new Error("run not created");
      await finishRun(db, run.run.id, { status: "succeeded" });
    });

    const second = await withSpaceDb(S, (db) => newSegment(db, thread.id));
    expect(second).toMatchObject({ segmentIndex: 1, startedReason: "new" });
    await withSpaceDb(S, (db) =>
      appendMessage(db, {
        sessionId: second!.id,
        author: { kind: "owner", ref: "u1" },
        text: "after new",
      }),
    );
    let page = await withSpaceDb(S, (db) => pageThread(db, thread.id));
    expect(page.items.map(textOf)).toEqual(["hello", "run:claude", "after new"]);
    expect(page.segments.map((s) => [s.segmentIndex, s.startedReason])).toEqual([
      [0, "first"],
      [1, "new"],
    ]);
    // The old segment is closed, the thread points at the new one.
    const segs = await withSpaceDb(S, (db) => listThreadSegments(db, thread.id));
    expect(segs[0]!.endedAt).not.toBeNull();
    expect(segs[1]!.endedAt).toBeNull();
    expect((await withSpaceDb(S, (db) => getCurrentSegment(db, thread.id)))!.id).toBe(second!.id);

    const third = await withSpaceDb(S, (db) => clearThread(db, thread.id));
    expect(third).toMatchObject({ segmentIndex: 2, startedReason: "clear" });
    await withSpaceDb(S, (db) =>
      appendMessage(db, {
        sessionId: third!.id,
        author: { kind: "owner", ref: "u1" },
        text: "after clear",
      }),
    );
    page = await withSpaceDb(S, (db) => pageThread(db, thread.id));
    expect(page.items.map(textOf)).toEqual(["after clear"]);
    expect(page.nextBefore).toBeNull();
    // Hidden, not deleted.
    const all = await withSpaceDb(S, (db) => pageThread(db, thread.id, { includeCleared: true }));
    expect(all.items.map(textOf)).toEqual(["hello", "run:claude", "after new", "after clear"]);
  });

  it("compaction carries a summary; a workspace change starts a segment on that workspace", async () => {
    const thread = await withSpaceDb(S, (db) => getOrCreateAgentThread(db, bob.id));
    const ws = await withSpaceDb(S, (db) =>
      createWorkspace(db, { name: "site", sourceKind: "path", sourcePath: "/tmp/site" }),
    );
    const s0 = await withSpaceDb(S, (db) => ensureCurrentSegment(db, thread.id));
    expect(s0.workspaceId).toBeNull();
    const s1 = await withSpaceDb(S, (db) =>
      startSegment(db, thread.id, { reason: "workspace_changed", workspaceId: ws.id }),
    );
    expect(s1).toMatchObject({
      segmentIndex: 1,
      startedReason: "workspace_changed",
      workspaceId: ws.id,
    });
    const s2 = await withSpaceDb(S, (db) =>
      startSegment(db, thread.id, { reason: "compact", summary: "We built the landing page." }),
    );
    // Inherits the previous segment's workspace when none is given.
    expect(s2).toMatchObject({
      segmentIndex: 2,
      startedReason: "compact",
      summary: "We built the landing page.",
      workspaceId: ws.id,
    });
  });

  it("first segment uses the agent's default workspace", async () => {
    const ws = await withSpaceDb(S, (db) =>
      createWorkspace(db, {
        name: "default-ws",
        sourceKind: "clone",
        cloneUrl: "git@example.invalid:x/y.git",
      }),
    );
    const carol = await withSpaceDb(S, (db) =>
      createAgent(db, { name: "Carol", slug: "carol", defaultWorkspaceId: ws.id }),
    );
    const thread = await withSpaceDb(S, (db) => getOrCreateAgentThread(db, carol.id));
    const s0 = await withSpaceDb(S, (db) => ensureCurrentSegment(db, thread.id));
    expect(s0.workspaceId).toBe(ws.id);
  });

  it("concurrent segment starts allocate distinct indexes", async () => {
    const dave = await withSpaceDb(S, (db) => createAgent(db, { name: "Dave", slug: "dave" }));
    const thread = await withSpaceDb(S, (db) => getOrCreateAgentThread(db, dave.id));
    const made = await Promise.all(
      Array.from({ length: 6 }, () => withSpaceDb(S, (db) => newSegment(db, thread.id))),
    );
    expect(made.map((s) => s!.segmentIndex).sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect((await withSpaceDb(S, (db) => getThread(db, thread.id)))!.segmentCount).toBe(6);
  });

  it("an 'infinite' thread pages backwards across segments with a stable cursor", async () => {
    const eve = await withSpaceDb(S, (db) => createAgent(db, { name: "Eve", slug: "eve" }));
    const thread = await withSpaceDb(S, (db) => getOrCreateAgentThread(db, eve.id));
    const N = 1200;
    await withSpaceTx(S, async (db) => {
      for (let seg = 0; seg < 4; seg++) {
        const s =
          seg === 0 ? await ensureCurrentSegment(db, thread.id) : await newSegment(db, thread.id);
        for (let i = 0; i < N / 4; i++) {
          await appendMessage(db, {
            sessionId: s!.id,
            author: { kind: i % 2 ? "system" : "owner", ref: "u" },
            text: `m${seg * (N / 4) + i}`,
          });
        }
      }
    });
    const seen: string[] = [];
    let before: number | undefined;
    let pages = 0;
    const started = performance.now();
    for (;;) {
      const page = await withSpaceDb(S, (db) => pageThread(db, thread.id, { before, limit: 100 }));
      pages++;
      seen.unshift(...page.items.map(textOf));
      if (page.nextBefore === null) break;
      before = page.nextBefore;
    }
    const elapsed = performance.now() - started;
    expect(pages).toBe(12);
    expect(seen).toEqual(Array.from({ length: N }, (_, i) => `m${i}`));
    // Generous bound: the point is that paging does not scan the thread.
    expect(elapsed / pages).toBeLessThan(250);

    // The planner uses the (thread_id, seq) indexes for the window (Postgres EXPLAIN).
    if (SQLITE) return;
    const plan = await withSpaceDb(S, async (db) => {
      const rows = await db.all<{ "QUERY PLAN": string }>(
        sql`explain (format text) select id from messages where thread_id = ${thread.id} and seq < 9000000000 and seq >= 0 order by seq desc limit 101`,
      );
      return rows.map((x) => x["QUERY PLAN"]).join("\n");
    });
    expect(plan).toMatch(/messages_thread_seq_idx/);
  });

  it("unread counts, preview, read state and the chat list order", async () => {
    const [threadAda, threadBob] = await withSpaceDb(S, async (db) => [
      await getOrCreateAgentThread(db, ada.id),
      await getOrCreateAgentThread(db, bob.id),
    ]);
    await withSpaceDb(S, (db) => markThreadRead(db, threadBob.id));
    const seg = await withSpaceDb(S, (db) => ensureCurrentSegment(db, threadBob.id));
    await withSpaceDb(S, async (db) => {
      await appendMessage(db, {
        sessionId: seg.id,
        author: { kind: "owner", ref: "u" },
        text: "do the thing",
      });
      await appendMessage(db, {
        sessionId: seg.id,
        author: { kind: "system" },
        text: "Workspace   changed\nto site",
      });
      await recordThreadActivity(db, threadBob.id, {
        preview: "Done. The page is ready.",
        unread: true,
      });
      await setThreadState(db, threadBob.id, "waiting");
    });
    const bobNow = (await withSpaceDb(S, (db) => getThread(db, threadBob.id)))!;
    expect(bobNow).toMatchObject({
      unreadCount: 2,
      lastMessagePreview: "Done. The page is ready.",
      state: "waiting",
    });

    const list = await withSpaceDb(S, (db) => listThreads(db));
    expect(list[0]!.thread.id).toBe(threadBob.id);
    expect(list[0]!.agent).toMatchObject({ slug: "bob", name: "Bob" });
    expect(list.find((x) => x.thread.id === threadAda.id)).toBeDefined();
    // Keyset paging over the list.
    const firstTwo = await withSpaceDb(S, (db) => listThreads(db, { limit: 2 }));
    const rest = await withSpaceDb(S, (db) =>
      listThreads(db, {
        after: { lastActivityAt: firstTwo[1]!.thread.lastActivityAt, id: firstTwo[1]!.thread.id },
      }),
    );
    expect([...firstTwo, ...rest].map((x) => x.thread.id)).toEqual(list.map((x) => x.thread.id));

    const read = await withSpaceDb(S, (db) => markThreadRead(db, threadBob.id));
    expect(read).toMatchObject({ unreadCount: 0 });
    expect(read!.lastReadAt).not.toBeNull();
  });

  it("a routine has its own thread; its segments are routine sessions", async () => {
    const auto = await withSpaceDb(S, (db) => createAutomation(db, { name: "Daily research" }));
    const [a, b] = await Promise.all([
      withSpaceDb(S, (db) => getOrCreateRoutineThread(db, auto.id)),
      withSpaceDb(S, (db) => getOrCreateRoutineThread(db, auto.id)),
    ]);
    expect(a.id).toBe(b.id);
    expect(a).toMatchObject({
      kind: "routine",
      automationId: auto.id,
      agentId: null,
      title: "Daily research",
    });
    const seg = await withSpaceDb(S, (db) => ensureCurrentSegment(db, a.id));
    expect(seg).toMatchObject({
      kind: "routine",
      agentId: null,
      automationId: auto.id,
      originKind: "automation",
    });
    await withSpaceDb(S, (db) =>
      appendMessage(db, {
        sessionId: seg.id,
        author: { kind: "automation", ref: auto.id },
        text: "",
        card: { kind: "automation_run", automationId: auto.id, automationRunId: "x" },
      }),
    );
    const now = (await withSpaceDb(S, (db) => getThread(db, a.id)))!;
    expect(now).toMatchObject({ unreadCount: 1, lastMessagePreview: "[automation_run]" });
    const list = await withSpaceDb(S, (db) => listThreads(db));
    expect(list[0]).toMatchObject({
      thread: { id: a.id },
      agent: null,
      automation: { name: "Daily research" },
    });
  });

  it("lastClearTimes: when each chat was last cleared, unmoved by later activity (#157)", async () => {
    const space = { id: S.spaceId, schemaName: S.schemaName };
    const cleo = await withSpaceDb(S, (db) => createAgent(db, { name: "Cleo", slug: "cleo" }));
    const thread = await withSpaceDb(S, (db) => getOrCreateAgentThread(db, cleo.id));
    await withSpaceDb(S, (db) => ensureCurrentSegment(db, thread.id));
    expect(await lastClearTimes(space, [thread.id])).toEqual(new Map());

    const cleared = await withSpaceDb(S, (db) => clearThread(db, thread.id));
    const first = (await lastClearTimes(space, [thread.id])).get(thread.id);
    expect(first).toEqual(cleared!.createdAt);

    // Later activity moves the thread's updated_at, not the clear time; /new is not a clear.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await withSpaceDb(S, async (db) => {
      await appendMessage(db, { sessionId: cleared!.id, author: { kind: "owner", ref: "u1" }, text: "after" });
      await markThreadRead(db, thread.id);
      await newSegment(db, thread.id);
    });
    const after = await withSpaceDb(S, (db) => getThread(db, thread.id));
    expect(after!.updatedAt.getTime()).toBeGreaterThan(first!.getTime());
    expect((await lastClearTimes(space, [thread.id])).get(thread.id)).toEqual(first);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const again = await withSpaceDb(S, (db) => clearThread(db, thread.id));
    const second = (await lastClearTimes(space, [thread.id, "00000000-0000-4000-8000-000000000000"]));
    expect([...second.keys()]).toEqual([thread.id]);
    expect(second.get(thread.id)).toEqual(again!.createdAt);
    expect(second.get(thread.id)!.getTime()).toBeGreaterThan(first!.getTime());
    expect(await lastClearTimes(space, [])).toEqual(new Map());
  });

  it("the sidebar picks each agent's 5 other chats by the owner's last message (N-10)", async () => {
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
    const dee = await withSpaceDb(S, (db) => createAgent(db, { name: "Dee", slug: "dee" }));
    const main = await withSpaceDb(S, (db) => getOrCreateAgentThread(db, dee.id));
    const chat = (title: string) =>
      withSpaceDb(S, (db) => createThread(db, { agentId: dee.id, title, origin: "owner" }));
    const say = async (threadId: string, kind: "owner" | "agent") => {
      await tick();
      await withSpaceDb(S, async (db) => {
        const seg = await ensureCurrentSegment(db, threadId);
        await appendMessage(db, {
          sessionId: seg.id,
          author: kind === "owner" ? { kind: "owner", ref: "u1" } : { kind: "agent", ref: dee.id },
          text: kind,
        });
      });
    };
    const a = await chat("a");
    const b = await chat("b");
    const c = await chat("c");
    const d = await chat("d");
    const e = await chat("e");
    const f = await chat("f");
    const archived = await chat("archived");
    // a: the owner wrote first; b: later. Then a's agent answers last, so a is the newer chat by
    // activity but the older by the owner's last message.
    await say(a.id, "owner");
    await say(b.id, "owner");
    await say(a.id, "agent");
    // c only ever got an agent message, the newest of all: by activity it would be in the five.
    await say(c.id, "agent");
    await say(main.id, "owner");
    await say(archived.id, "owner");
    await withSpaceDb(S, (db) =>
      db.run(sql`UPDATE threads SET archived_at = ${new Date().toISOString()} WHERE id = ${archived.id}`),
    );

    const list = await withSpaceDb(S, (db) => listThreads(db));
    const mine = list.filter((x) => x.thread.agentId === dee.id);
    const others = mine.filter((x) => !x.thread.isDefault).map((x) => x.thread.title);
    // Seven other chats, one archived: six candidates, five shown. The two the owner wrote in
    // come first (b before a, though a has the newer agent message); then the ones the owner never
    // wrote in, newest created first (f, e, d). c has the newest activity but no owner message,
    // and is the oldest created of those, so it is left out.
    expect(others).toHaveLength(5);
    expect(new Set(others)).toEqual(new Set(["a", "b", "f", "e", "d"]));
    expect(others).not.toContain("c");
    expect(others).not.toContain("archived");
    expect(mine.some((x) => x.thread.id === main.id)).toBe(true);
    // The rows are in activity order: a (the newest message) is before b.
    expect(others.indexOf("a")).toBeLessThan(others.indexOf("b"));
    void [d, e, f];
  });

  it("the main chat is always listed, even when other chats fill the five", async () => {
    const eve = await withSpaceDb(S, (db) => createAgent(db, { name: "Fay", slug: "fay" }));
    const main = await withSpaceDb(S, (db) => getOrCreateAgentThread(db, eve.id));
    for (let i = 0; i < 7; i++)
      await withSpaceDb(S, (db) => createThread(db, { agentId: eve.id, title: `x${i}`, origin: "owner" }));
    const list = await withSpaceDb(S, (db) => listThreads(db));
    const mine = list.filter((x) => x.thread.agentId === eve.id);
    expect(mine).toHaveLength(6);
    expect(mine.some((x) => x.thread.id === main.id)).toBe(true);
  });

  it("a busy other chat is listed even when the owner's chats fill the five (#486)", async () => {
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
    const ori = await withSpaceDb(S, (db) => createAgent(db, { name: "Ori486", slug: "ori-486" }));
    const main = await withSpaceDb(S, (db) => getOrCreateAgentThread(db, ori.id));
    const chat = (title: string, more: { origin?: "owner" | "child"; parentThreadId?: string } = {}) =>
      withSpaceDb(S, (db) => createThread(db, { agentId: ori.id, title, origin: "owner", ...more }));
    // Chats the owner never wrote in, made first: they rank after the owner's five.
    const working = await chat("work loop");
    const compacting = await chat("compacting");
    const waiting = await chat("waiting");
    const failed = await chat("failed");
    const archived = await chat("archived");
    const child = await chat("child", { origin: "child", parentThreadId: main.id });
    for (let i = 0; i < 5; i++) {
      const t = await chat(`owner ${i}`);
      await tick();
      await withSpaceDb(S, async (db) => {
        const seg = await ensureCurrentSegment(db, t.id);
        await appendMessage(db, { sessionId: seg.id, author: { kind: "owner", ref: "u1" }, text: "hi" });
      });
    }
    await withSpaceDb(S, async (db) => {
      await setThreadState(db, working.id, "working");
      await setThreadState(db, compacting.id, "compacting");
      await setThreadState(db, waiting.id, "waiting");
      await setThreadState(db, failed.id, "error");
      await setThreadState(db, archived.id, "working");
      await setThreadState(db, child.id, "working");
      await db.run(sql`UPDATE threads SET archived_at = ${new Date().toISOString()} WHERE id = ${archived.id}`);
    });

    const titles = (await withSpaceDb(S, (db) => listThreads(db)))
      .filter((x) => x.thread.agentId === ori.id && !x.thread.isDefault)
      .map((x) => x.thread.title);
    // The owner's five, then every busy chat beyond them; never an archived chat or a child, and
    // a chat that ended (here in error) keeps its rank.
    expect(new Set(titles)).toEqual(
      new Set(["owner 0", "owner 1", "owner 2", "owner 3", "owner 4", "work loop", "compacting", "waiting"]),
    );
  });

  it("a missing thread yields null / empty, not an error", async () => {
    const missing = "00000000-0000-4000-8000-000000000000";
    expect(await withSpaceDb(S, (db) => startSegment(db, missing, { reason: "new" }))).toBeNull();
    expect(await withSpaceDb(S, (db) => pageThread(db, missing))).toEqual({
      items: [],
      nextBefore: null,
      segments: [],
    });
  });

  it("releasing a channel chat's key keeps the chat and lets a new chat take the key", async () => {
    const key = "slack:dm:D102";
    await withSpaceDb(S, async (db) => {
      const old = await createThread(db, { agentId: ada.id, origin: "channel", originKey: key });
      expect(await releaseThreadOriginKey(db, old.id, key)).toBe(true);
      // Already released: nothing more to do.
      expect(await releaseThreadOriginKey(db, old.id, key)).toBe(false);
      expect(await getThreadByOriginKey(db, key)).toBeNull();
      expect(await getThread(db, old.id)).toMatchObject({
        agentId: ada.id,
        origin: "channel",
        originKey: `${key}#released:${old.id}`,
      });
      const next = await createThread(db, { agentId: bob.id, origin: "channel", originKey: key });
      expect((await getThreadByOriginKey(db, key))?.id).toBe(next.id);
      // Only the chat holding the key releases it.
      expect(await releaseThreadOriginKey(db, old.id, key)).toBe(false);
      expect((await getThreadByOriginKey(db, key))?.id).toBe(next.id);
    });
  });
});
