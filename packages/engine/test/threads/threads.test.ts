import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Sessions } from "@polvo/kernel";
import type { RunEvent } from "@polvo/kernel";
import { assertRunLog, createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import {
  createAutomation,
  getSession,
  getThread,
  listSessionMessages,
  listThreadSegments,
  pageThread,
  spaceSpendSince,
} from "@polvo/db";

import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const gitOut = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
const writes = (file: string, content: string, reply = "written"): FakeStep[] => [
  { writeFile: { path: file, content } },
  ...fakeScripts.reply(reply),
];

describe.skipIf(!reachable)("threads and segments", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  let plain: FakeHarness;
  const changed: string[] = [];

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    // A harness that cannot compact by itself: the engine does it.
    plain = createFakeHarness({
      id: "plain",
      name: "Plain",
      capabilities: { compaction: "engine" },
    });
    t = await startEngine({ space: await db.space(), harnesses: [fake, plain] });
    t.kernel.events.on("thread.changed", (e) => void changed.push(e.threadId));
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  const by = () => ({ userId: t.ownerId });
  async function say(threadId: string, text: string, script?: FakeStep[], harness = fake) {
    if (script) harness.script(script);
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
    const outcome = await t.done(sent.runId);
    const events = await t.events(sent.runId);
    assertRunLog(events);
    return { ...sent, outcome, events, req: harness.runs.find((r) => r.runId === sent.runId)! };
  }
  const thread = (id: string) => getThread(t.space, id);
  const segments = (id: string) => listThreadSegments(t.space, id);
  const texts = async (id: string, includeCleared = false) =>
    (await pageThread(t.space, id, { includeCleared })).items
      // A compaction card is a silent system message the transcript shows as a divider (#554).
      .filter(
        (i) =>
          i.kind === "message" && (i.message.card as { kind?: unknown } | null)?.kind !== "compaction",
      )
      .map((i) => (i.kind === "message" ? i.message.text : ""));
  const typesOf = (events: RunEvent[]) => events.map((e) => e.type).filter((x) => x !== "usage");

  it("the first message creates the thread and its first segment; the next resumes the conversation", async () => {
    const agent = await t.agent({ name: "First" });
    // One thread per agent with one first segment, whoever asks and however many at once.
    const refs = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        i % 2
          ? t.engine.threads.open(t.space, agent.id)
          : t.kernel.services.get(Sessions).agentThread(t.space, agent.id),
      ),
    );
    const a = refs[0]!;
    for (const r of refs) expect(r).toEqual(a);
    expect(a.segmentIndex).toBe(0);
    expect(await segments(a.threadId)).toHaveLength(1);
    // The same for a routine's thread.
    const automation = await createAutomation(t.space, { name: "Nightly" });
    const routine = await Promise.all(
      Array.from({ length: 6 }, () =>
        t.kernel.services.get(Sessions).routineThread(t.space, automation.id),
      ),
    );
    for (const r of routine) expect(r).toEqual(routine[0]);
    expect(await segments(routine[0]!.threadId)).toHaveLength(1);
    expect(await thread(a.threadId)).toMatchObject({
      kind: "agent",
      agentId: agent.id,
      state: "idle",
    });

    changed.length = 0;
    fake.script(fakeScripts.slow(150, 30, "first answer"));
    const sent = await t.engine.threads.send(t.space, a.threadId, {
      text: "hello there",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("not started");
    expect(sent).toMatchObject({ threadId: a.threadId, sessionId: a.sessionId, segmentIndex: 0 });
    await until(async () => (await thread(a.threadId))?.state === "working", "working");
    await t.done(sent.runId);
    const after = await thread(a.threadId);
    expect(after).toMatchObject({
      state: "idle",
      lastMessagePreview: "first answer",
      unreadCount: 1,
    });
    expect(changed).toContain(a.threadId);
    const first = await t.events(sent.runId);
    assertRunLog(first);
    // The first segment has no divider.
    expect(first.some((e) => e.type === "segment.started")).toBe(false);
    expect(fake.calls.at(-1)).toMatchObject({ mode: "start" });
    const req1 = fake.runs.find((r) => r.runId === sent.runId)!;
    expect(req1.conversationId ?? null).toBeNull();

    await t.engine.threads.markRead(t.space, a.threadId);
    expect((await thread(a.threadId))?.unreadCount).toBe(0);

    const second = await say(a.threadId, "and another thing", fakeScripts.reply("second answer"));
    expect(second.sessionId).toBe(a.sessionId);
    expect(fake.calls.at(-1)).toMatchObject({ mode: "resume" });
    // Same conversation, same folder.
    expect(second.req.conversationId).toBe(
      (await getSession(t.space, a.sessionId))?.conversationId,
    );
    expect(second.req.conversationId).toBeTruthy();
    expect(second.req.workdir).toBe(req1.workdir);
    expect(second.events.some((e) => e.type === "segment.started")).toBe(false);
    expect(await texts(a.threadId)).toEqual(["hello there", "and another thing"]);
    expect(await segments(a.threadId)).toHaveLength(1);
  });

  it("queues a message sent while a run is active and starts it afterwards, in order", async () => {
    const agent = await t.agent({ name: "Queue" });
    const ref = await t.engine.threads.open(t.space, agent.id);
    fake.script(fakeScripts.slow(200, 40, "one"));
    const first = await t.engine.threads.send(t.space, ref.threadId, {
      text: "1",
      origin: owner(t.ownerId),
    });
    if (first.kind !== "started") throw new Error("not started");
    fake.script(fakeScripts.reply("two"));
    fake.script(fakeScripts.reply("three"));
    const second = await t.engine.threads.send(t.space, ref.threadId, {
      text: "2",
      origin: owner(t.ownerId),
    });
    const third = await t.engine.threads.send(t.space, ref.threadId, {
      text: "3",
      origin: owner(t.ownerId),
    });
    expect([second.kind, third.kind]).toEqual(["queued", "queued"]);
    expect((await t.engine.threads.queued(t.space, ref.threadId)).map((m) => m.text)).toEqual([
      "2",
      "3",
    ]);
    // A command waits its turn too: it is refused while the run is active.
    expect(
      await t.engine.threads.command(t.space, ref.threadId, { kind: "clear", by: by() }),
    ).toMatchObject({
      ok: false,
      reason: "busy",
    });
    await t.done(first.runId);
    await until(
      async () => (await t.engine.threads.queued(t.space, ref.threadId)).length === 0,
      "the queue to drain",
    );
    await until(async () => {
      await t.engine.idle();
      return (await thread(ref.threadId))?.state === "idle" && !t.engine.runs.activeRunIds().length;
    }, "idle");
    const prompts = fake.runs.filter(
      (r) => r.workdir === fake.runs.find((x) => x.runId === first.runId)!.workdir,
    );
    expect(prompts.map((r) => r.prompt)).toEqual(["1", "2", "3"]);
    expect((await thread(ref.threadId))?.lastMessagePreview).toBe("three");
  });

  it("a new segment (the kernel's startSegment) with a clean folder keeps the folder and starts a fresh conversation", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ name: "Clean", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(ref.threadId, "look around", fakeScripts.reply("looked"));
    expect(existsSync(path.join(first.req.workdir, "README.md"))).toBe(true);

    const sessions = t.kernel.services.get(Sessions);
    const next = await sessions.startSegment(t.space, ref.threadId, { reason: "new" });
    const result = { ref: next };
    expect(next).toMatchObject({ threadId: ref.threadId, segmentIndex: 1 });
    expect(next.sessionId).not.toBe(ref.sessionId);
    // Twice in a row does not pile up empty segments.
    expect(await sessions.startSegment(t.space, ref.threadId, { reason: "new" })).toEqual(next);

    const second = await say(ref.threadId, "start over", fakeScripts.reply("fresh"));
    expect(second).toMatchObject({ sessionId: result.ref.sessionId, segmentIndex: 1 });
    expect(typesOf(second.events).slice(0, 2)).toEqual(["run.status", "segment.started"]);
    expect(second.events[1]).toMatchObject({
      type: "segment.started",
      threadId: ref.threadId,
      segmentIndex: 1,
      reason: "new",
      previousSessionId: ref.sessionId,
    });
    // A new conversation in the same folder.
    expect(fake.calls.at(-1)).toMatchObject({ mode: "start" });
    expect(second.req.conversationId ?? null).toBeNull();
    expect(second.req.workdir).toBe(first.req.workdir);
    const [s0, s1] = await segments(ref.threadId);
    expect(s0).toMatchObject({ segmentIndex: 0, checkoutPath: null });
    expect(s1).toMatchObject({
      segmentIndex: 1,
      checkoutPath: first.req.workdir,
      startedReason: "new",
    });
    // Only the first run of a segment carries the divider.
    const third = await say(ref.threadId, "more", fakeScripts.reply("more"));
    expect(third.events.some((e) => e.type === "segment.started")).toBe(false);
    // Earlier messages stay visible after /new.
    expect(await texts(ref.threadId)).toEqual(["look around", "start over", "more"]);
  });

  it("/clear with unsaved work refuses until the owner commits or discards", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ name: "Dirty", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(ref.threadId, "write", writes("notes.md", "one\ntwo\n"));
    const dir = first.req.workdir;

    const refused = await t.engine.threads.command(t.space, ref.threadId, {
      kind: "clear",
      by: by(),
    });
    expect(refused).toMatchObject({
      ok: false,
      reason: "unsaved_work",
      files: 1,
      additions: 2,
      options: ["commit", "discard"],
    });
    // Nothing happened: same segment, the file is still there, and the kernel entry point says the same.
    expect((await thread(ref.threadId))?.currentSessionId).toBe(ref.sessionId);
    expect(readFileSync(path.join(dir, "notes.md"), "utf8")).toBe("one\ntwo\n");
    await expect(
      t.kernel.services.get(Sessions).startSegment(t.space, ref.threadId, { reason: "new" }),
    ).rejects.toMatchObject({ code: "unsaved_work" });
    // "Carry" is not an answer to unsaved work.
    expect(
      await t.engine.threads.command(t.space, ref.threadId, {
        kind: "clear",
        decision: "carry",
        by: by(),
      }),
    ).toMatchObject({ ok: false, reason: "unsaved_work" });

    const committed = await t.engine.threads.command(t.space, ref.threadId, {
      kind: "clear",
      decision: "commit",
      commitMessage: "Add notes",
      by: by(),
    });
    if (!committed.ok) throw new Error(`refused: ${committed.reason}`);
    expect(committed).toMatchObject({ carried: true, ref: { segmentIndex: 1 } });
    expect(gitOut(dir, "log", "-1", "--format=%s")).toBe("Add notes");
    expect(gitOut(dir, "status", "--porcelain")).toBe("");

    // Dirty again in the new segment, then discard.
    const second = await say(ref.threadId, "write more", writes("scratch.md", "x\n"));
    expect(second.req.workdir).toBe(dir);
    expect(
      await t.engine.threads.command(t.space, ref.threadId, { kind: "clear", by: by() }),
    ).toMatchObject({
      ok: false,
      reason: "unsaved_work",
    });
    const discarded = await t.engine.threads.command(t.space, ref.threadId, {
      kind: "clear",
      decision: "discard",
      by: by(),
    });
    if (!discarded.ok) throw new Error(`refused: ${discarded.reason}`);
    expect(discarded).toMatchObject({ carried: false, ref: { segmentIndex: 2 } });
    expect(existsSync(dir)).toBe(false);
    // The next run gets a folder of its own, without the discarded work.
    const third = await say(ref.threadId, "again", fakeScripts.reply("ok"));
    expect(third.req.workdir).not.toBe(dir);
    expect(existsSync(path.join(third.req.workdir, "README.md"))).toBe(true);
    expect(existsSync(path.join(third.req.workdir, "scratch.md"))).toBe(false);
    expect(existsSync(path.join(third.req.workdir, "notes.md"))).toBe(false);
  });

  it("/clear hides the earlier messages and keeps them", async () => {
    const agent = await t.agent({ name: "Clear" });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await say(ref.threadId, "old one", fakeScripts.reply("a"));
    await say(ref.threadId, "old two", fakeScripts.reply("b"));
    const cleared = await t.engine.threads.command(t.space, ref.threadId, {
      kind: "clear",
      by: by(),
    });
    if (!cleared.ok) throw new Error(`refused: ${cleared.reason}`);
    expect(cleared.ref.segmentIndex).toBe(1);
    expect(await texts(ref.threadId)).toEqual([]);
    const next = await say(ref.threadId, "new one", fakeScripts.reply("c"));
    expect(next.events[1]).toMatchObject({
      type: "segment.started",
      reason: "clear",
      segmentIndex: 1,
    });
    expect(fake.calls.at(-1)).toMatchObject({ mode: "start" });
    expect(await texts(ref.threadId)).toEqual(["new one"]);
    expect(await texts(ref.threadId, true)).toEqual(["old one", "old two", "new one"]);
    expect((await segments(ref.threadId)).map((s) => s.startedReason)).toEqual(["first", "clear"]);
  });

  it("a workspace change starts a segment in the other folder", async () => {
    const one = await t.workspace();
    const two = await t.workspace();
    const agent = await t.agent({ name: "Mover", defaultWorkspaceId: one.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    // Before anything ran, the segment simply moves.
    const moved = await t.engine.threads.changeWorkspace(t.space, ref.threadId, two.id, {
      by: by(),
    });
    expect(moved).toMatchObject({ ok: true, ref: { segmentIndex: 0 } });
    await t.engine.threads.changeWorkspace(t.space, ref.threadId, one.id, { by: by() });

    const first = await say(ref.threadId, "work here", writes("a.md", "a\n"));
    expect(
      await t.engine.threads.changeWorkspace(t.space, ref.threadId, two.id, { by: by() }),
    ).toMatchObject({
      ok: false,
      reason: "unsaved_work",
      files: 1,
    });
    const changedWs = await t.engine.threads.changeWorkspace(t.space, ref.threadId, two.id, {
      decision: "commit",
      commitMessage: "Add a",
      by: by(),
    });
    if (!changedWs.ok) throw new Error(`refused: ${changedWs.reason}`);
    expect(changedWs).toMatchObject({ carried: false, ref: { segmentIndex: 1 } });
    const second = await say(ref.threadId, "work there", fakeScripts.reply("there"));
    expect(second.events[1]).toMatchObject({
      type: "segment.started",
      reason: "workspace-changed",
    });
    expect(second.req.workdir).not.toBe(first.req.workdir);
    expect(fake.calls.at(-1)).toMatchObject({ mode: "start" });
    const [s0, s1] = await segments(ref.threadId);
    expect(s0).toMatchObject({ workspaceId: one.id });
    expect(s1).toMatchObject({ workspaceId: two.id, startedReason: "workspace_changed" });
    // The first folder still holds the committed work, on its branch.
    expect(gitOut(first.req.workdir, "log", "-1", "--format=%s")).toBe("Add a");
    // Same workspace again: nothing to do.
    expect(
      await t.engine.threads.changeWorkspace(t.space, ref.threadId, two.id, { by: by() }),
    ).toMatchObject({
      ok: true,
      ref: { segmentIndex: 1 },
    });
    await expect(
      t.engine.threads.changeWorkspace(
        t.space,
        ref.threadId,
        "00000000-0000-4000-8000-000000000000",
        {
          by: by(),
        },
      ),
    ).rejects.toMatchObject({ code: "workspace_unavailable" });
  });

  it("a harness that compacts by itself leaves a divider and stays in its segment", async () => {
    const agent = await t.agent({ name: "Self" });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const run = await say(ref.threadId, "long talk", fakeScripts.compaction());
    expect(run.events.find((e) => e.type === "context.compacted")).toMatchObject({
      trigger: "auto",
    });
    expect(run.outcome.state).toBe("succeeded");
    expect(t.engine.threads.isCompacting(ref.threadId)).toBe(false);
    const next = await say(ref.threadId, "go on", fakeScripts.reply("on"));
    expect(next.segmentIndex).toBe(0);
    expect(fake.calls.at(-1)).toMatchObject({ mode: "resume" });
    expect(await segments(ref.threadId)).toHaveLength(1);
  });

  it("the engine compacts a full context into a new segment, and a message sent meanwhile is not lost", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ name: "Engine", harness: "plain", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const NOTE = "The owner asked for a landing page. The hero is done; the footer is not.";
    const spentBefore = await spaceSpendSince(t.space, new Date(0));

    // Below the threshold nothing happens.
    plain.script([
      ...fakeScripts.reply("small").slice(0, -1),
      { emit: { kind: "context", usedTokens: 100_000, limitTokens: 200_000 } },
      ...fakeScripts.reply("small").slice(-1),
    ]);
    const small = await say(ref.threadId, "small", undefined, plain);
    expect(await segments(ref.threadId)).toHaveLength(1);

    // The turn that fills the context, with unsaved work in the folder.
    plain.script([
      { writeFile: { path: "wip.md", content: "half done\n" } },
      ...fakeScripts.contextNearlyFull({ reply: "full" }),
    ]);
    // The summary takes a moment: that is the window a message can arrive in.
    plain.script([{ sleepMs: 300 }, ...fakeScripts.summary(NOTE)]);
    plain.script(fakeScripts.reply("carried on"));
    const full = await t.engine.threads.send(t.space, ref.threadId, {
      text: "fill it",
      origin: owner(t.ownerId),
    });
    if (full.kind !== "started") throw new Error("not started");
    await t.engine.runs.wait(t.space, full.runId, { timeoutMs: 10_000 });
    // The run is over, the summary is not: the thread shows as compacting, and nothing can cut in.
    expect(t.engine.threads.isCompacting(ref.threadId)).toBe(true);
    expect((await thread(ref.threadId))?.state).toBe("compacting");
    const during = await t.engine.threads.send(t.space, ref.threadId, {
      text: "are you still there?",
      origin: owner(t.ownerId),
    });
    expect(during.kind).toBe("queued");
    expect(
      await t.engine.threads.command(t.space, ref.threadId, { kind: "clear", by: by() }),
    ).toMatchObject({
      ok: false,
      reason: "busy",
    });

    await until(async () => (await segments(ref.threadId)).length === 2, "the new segment");
    await until(async () => {
      await t.engine.idle();
      return (
        (await t.engine.threads.queued(t.space, ref.threadId)).length === 0 &&
        t.engine.runs.activeRunIds().length === 0
      );
    }, "the queued message to run");
    await t.engine.idle();

    const [s0, s1] = await segments(ref.threadId);
    expect(s1).toMatchObject({
      segmentIndex: 1,
      startedReason: "compact",
      // The note, then the host's own account of the folder (#554).
      summary: expect.stringContaining(`${NOTE}\n\nWorkspace state, read by Polvo`),
      harness: "plain",
      workspaceId: ws.id,
    });
    expect(s1!.summary).toContain("wip.md");
    // The card says the engine compacted, automatically, and why: never silent (#498).
    const card = (await listSessionMessages(t.space, s1!.id)).find(
      (m) => (m.card as { kind?: unknown } | null)?.kind === "compaction",
    );
    expect(card?.card).toMatchObject({
      path: "engine",
      trigger: "auto",
      summarySource: "harness",
      fallbackNotice: "Compacted by Polvo instead of the harness (Plain does not support native compaction).",
    });
    // The summary run asked the old conversation, read-only, with no tools.
    const summaryCall = plain.calls.find((c) => c.req.purpose === "summary")!;
    expect(summaryCall).toMatchObject({ mode: "resume", req: { permission: "read", mcp: null } });
    expect(summaryCall.req.conversationId).toBe(s0!.conversationId);

    // The message that arrived mid-summary ran in the new segment, as a fresh conversation
    // seeded with the summary, in the same folder with the unsaved work intact.
    const carried = plain.runs.find((r) => r.prompt === "are you still there?")!;
    expect(carried).toBeDefined();
    expect(plain.calls.find((c) => c.req.runId === carried.runId)).toMatchObject({ mode: "start" });
    expect(carried.conversationId ?? null).toBeNull();
    expect(carried.context).toContain(NOTE);
    expect(carried.workdir).toBe(small.req.workdir);
    expect(readFileSync(path.join(carried.workdir, "wip.md"), "utf8")).toBe("half done\n");
    const events = await t.events(carried.runId);
    assertRunLog(events);
    expect(events[1]).toMatchObject({
      type: "segment.started",
      segmentIndex: 1,
      reason: "compact",
      previousSessionId: s0!.id,
      summary: s1!.summary,
    });
    // No message lost, none hidden, in the order they were sent.
    expect(await texts(ref.threadId)).toEqual(["small", "fill it", "are you still there?"]);
    expect(await thread(ref.threadId)).toMatchObject({
      state: "idle",
      lastMessagePreview: "carried on",
    });
    expect(t.engine.threads.isCompacting(ref.threadId)).toBe(false);
    // The summary is not a run of the thread; its cost is on the space's books all the same.
    const page = await pageThread(t.space, ref.threadId);
    expect(page.items.filter((i) => i.kind === "run")).toHaveLength(3);
    const runsCost = page.items.reduce(
      (n, i) => n + (i.kind === "run" ? i.run.costMicrousd : 0),
      0,
    );
    const spent = (await spaceSpendSince(t.space, new Date(0))) - spentBefore;
    expect(spent - runsCost).toBeGreaterThan(0);
    // One folder, one owner: it moved to the new segment.
    expect(s0!.checkoutPath).toBeNull();
    expect(s1!.checkoutPath).toBe(carried.workdir);
  });

  it("/compact by hand sums up, keeps unsaved work and the folder, and carries on", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ name: "ByHand", harness: "plain", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    // Nothing said yet: nothing to compact, the segment stays.
    const early = await t.engine.threads.command(t.space, ref.threadId, { kind: "compact", by: by() });
    expect(early).toMatchObject({ ok: true });
    expect(await segments(ref.threadId)).toHaveLength(1);

    plain.script([{ writeFile: { path: "wip.md", content: "half\n" } }, ...fakeScripts.reply("ok")]);
    const first = await say(ref.threadId, "start", undefined, plain);
    const NOTE = "Working on wip.md; half done.";
    plain.script(fakeScripts.summary(NOTE));
    const result = await t.engine.threads.command(t.space, ref.threadId, { kind: "compact", by: by() });
    if (!result.ok) throw new Error(`refused: ${result.reason}`);
    expect(result.carried).toBe(true);
    const [, s1] = await segments(ref.threadId);
    expect(s1).toMatchObject({
      startedReason: "compact",
      summary: expect.stringContaining(`${NOTE}\n\nWorkspace state, read by Polvo`),
      harness: "plain",
    });
    expect(existsSync(path.join(first.req.workdir, "wip.md"))).toBe(true);

    plain.script(fakeScripts.reply("carried on"));
    const next = await say(ref.threadId, "go on", undefined, plain);
    expect(next.req.workdir).toBe(first.req.workdir);
    expect(next.req.context).toContain(NOTE);
  });

  it("serialises commands on one thread", async () => {
    const agent = await t.agent({ name: "Serial" });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await say(ref.threadId, "hi", fakeScripts.reply("hi"));
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        t.engine.threads.command(t.space, ref.threadId, {
          kind: i % 2 ? "clear" : "compact",
          by: by(),
        }),
      ),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    const segs = await segments(ref.threadId);
    // No two segments share an index, and the thread points at the last one.
    expect(segs.map((s) => s.segmentIndex)).toEqual(segs.map((_, i) => i));
    expect((await thread(ref.threadId))?.currentSessionId).toBe(segs.at(-1)!.id);
    const sent = await say(ref.threadId, "after", fakeScripts.reply("after"));
    expect(sent.sessionId).toBe(segs.at(-1)!.id);
  });

  it("refuses to write to a thread that does not exist", async () => {
    await expect(
      t.engine.threads.send(t.space, "00000000-0000-4000-8000-000000000000", {
        text: "x",
        origin: owner(t.ownerId),
      }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});
