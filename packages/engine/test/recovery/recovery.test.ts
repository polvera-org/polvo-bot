import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_RUN_LIMITS, defineTool } from "@polvo/kernel";
import type { Origin } from "@polvo/kernel";
import { assertRunLog, createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import {
  appendRunEvents,
  createAutomation,
  createRun,
  fireAutomation,
  getRun,
  getSession,
  getThread,
  setThreadState,
} from "@polvo/db";
import { z } from "zod";

import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const posted: string[] = [];
const tools = [
  defineTool({
    name: "test_post",
    title: "Post",
    description: "Posts text somewhere outside.",
    input: z.object({ text: z.string() }),
    output: z.object({ posted: z.string() }),
    effect: "outward",
    confirm: (i) => Promise.resolve({ action: "Post", summary: `Post "${i.text}"`, binding: i }),
    execute(i) {
      posted.push(i.text);
      return Promise.resolve({ output: { posted: i.text } });
    },
  }),
];

describe.skipIf(!reachable)("recovery at startup", () => {
  let db: TestDb;
  const crashed: TestEngine[] = [];
  const live: TestEngine[] = [];

  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    for (const e of live) await e.dispose();
    // Only now: a crashed engine still holds its runs, and disposing it would end them.
    for (const e of crashed) await e.dispose().catch(() => undefined);
    await db?.cleanup();
  });

  /** A first process, to be crashed. */
  async function boot(config: Parameters<typeof startEngine>[0]["config"] = {}) {
    const fake = createFakeHarness();
    const t = await startEngine({ space: await db.space(), harnesses: [fake], tools, config });
    crashed.push(t);
    return { t, fake };
  }
  /** The process after the restart: same database, same files, empty memory. */
  async function restart(old: TestEngine) {
    old.crash();
    const fake = createFakeHarness();
    const t = await startEngine({
      space: old.space,
      harnesses: [fake],
      tools,
      dataDir: old.dataDir,
    });
    live.push(t);
    return { t, fake };
  }

  it("ends a run that was running, with its open tool call and its pending approval, and keeps the work", async () => {
    posted.length = 0;
    const a = await boot();
    const ws = await a.t.workspace();
    const agent = await a.t.agent({ allowedTools: ["test_post"], defaultWorkspaceId: ws.id });
    const ref = await a.t.engine.threads.open(a.t.space, agent.id);
    a.fake.script([
      { writeFile: { path: "draft.md", content: "half written\n" } },
      ...fakeScripts.approval("test_post", { text: "hello" }),
    ]);
    const sent = await a.t.engine.threads.send(a.t.space, ref.threadId, {
      text: "post it",
      origin: owner(a.t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("not started");
    const approval = await until(
      async () =>
        (await a.t.engine.approvals.list(a.t.space, { status: "pending", runId: sent.runId }))[0],
      "the approval",
    );
    await until(async () => (await getThreadState(a.t, ref.threadId)) === "waiting", "waiting");
    const waiting = await a.t.engine.threads.send(a.t.space, ref.threadId, {
      text: "and then this",
      origin: owner(a.t.ownerId),
    });
    expect(waiting.kind).toBe("queued");
    const workdir = a.fake.runs[0]!.workdir;
    const before = await a.t.events(sent.runId);
    const conversation = (await getSession(a.t.space, ref.sessionId))?.conversationId;
    expect(conversation).toBeTruthy();

    const b = await restart(a.t);
    expect(b.t.recovered).toEqual({ runs: [sent.runId], approvals: [approval.id], expired: [] });

    const events = await b.t.events(sent.runId);
    assertRunLog(events);
    // What was stored before the crash is untouched; the ending continues the numbering.
    expect(events.slice(0, before.length)).toEqual(before);
    const tail = events.slice(before.length);
    expect(tail.map((e) => e.type)).toEqual([
      "notice",
      "approval.resolved",
      "tool.finished",
      "report",
      "run.status",
    ]);
    expect(tail[0]).toMatchObject({ code: "restart" });
    expect(tail[1]).toMatchObject({ approvalId: approval.id, status: "cancelled" });
    expect(tail[2]).toMatchObject({ name: "test_post", ok: false });
    expect(tail[3]).toMatchObject({
      report: {
        state: "failed",
        endReason: "restart",
        files: [{ path: "draft.md", status: "added" }],
        additions: 1,
      },
    });
    expect(tail[4]).toMatchObject({ status: "failed", endReason: "restart" });
    expect(await getRun(b.t.space, sent.runId)).toMatchObject({
      status: "failed",
      endReason: "restart",
      lastSeq: events.length,
    });
    // The approval cannot be used any more, and nothing was posted.
    expect((await b.t.engine.approvals.get(b.t.space, approval.id)).status).toBe("cancelled");
    const late = await b.t.engine.approvals.decide(b.t.space, approval.id, "approve", {
      userId: b.t.ownerId,
      via: "app",
    });
    expect(late.status).toBe("cancelled");
    expect(posted).toEqual([]);
    // The outcome is readable like any other run's.
    expect(await b.t.engine.runs.outcome(b.t.space, sent.runId)).toMatchObject({
      state: "failed",
      endReason: "restart",
    });

    // The thread shows the failure; the waiting message did not start by itself.
    expect(await getThread(b.t.space, ref.threadId)).toMatchObject({ state: "error" });
    await new Promise((r) => setTimeout(r, 100));
    expect(b.fake.runs).toHaveLength(0);
    expect((await b.t.engine.threads.queued(b.t.space, ref.threadId)).map((m) => m.text)).toEqual([
      "and then this",
    ]);
    // The files are where they were.
    expect(readFileSync(path.join(workdir, "draft.md"), "utf8")).toBe("half written\n");

    // The owner sends it: same conversation, same folder.
    b.fake.script(fakeScripts.reply("back again"));
    const next = await b.t.engine.threads.sendQueued(b.t.space, ref.threadId);
    if (next?.kind !== "started") throw new Error("the queued message did not start");
    expect((await b.t.done(next.runId)).state).toBe("succeeded");
    expect(b.fake.calls[0]).toMatchObject({
      mode: "resume",
      req: { prompt: "and then this", conversationId: conversation, workdir },
    });
    expect(existsSync(path.join(workdir, "draft.md"))).toBe(true);
    assertRunLog(await b.t.events(next.runId));
    expect(await getThread(b.t.space, ref.threadId)).toMatchObject({
      state: "idle",
      lastMessagePreview: "back again",
    });
    // Starting again finds nothing left over.
    expect(await b.t.engine.openSpace(b.t.space)).toEqual({ runs: [], approvals: [], expired: [] });
  });

  it("a graceful stop ends the run with the restart notice, its approval cancelled and its tool call closed, and the next start adds nothing", async () => {
    posted.length = 0;
    const a = await boot();
    const ws = await a.t.workspace();
    const agent = await a.t.agent({ allowedTools: ["test_post"], defaultWorkspaceId: ws.id });
    const ref = await a.t.engine.threads.open(a.t.space, agent.id);
    a.fake.script([
      { writeFile: { path: "draft.md", content: "half written\n" } },
      ...fakeScripts.approval("test_post", { text: "hello" }),
    ]);
    const sent = await a.t.engine.threads.send(a.t.space, ref.threadId, {
      text: "post it",
      origin: owner(a.t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("not started");
    const approval = await until(
      async () =>
        (await a.t.engine.approvals.list(a.t.space, { status: "pending", runId: sent.runId }))[0],
      "the approval",
    );
    const branch = (await getSession(a.t.space, ref.sessionId))?.branch;
    expect(branch).toBeTruthy();
    const before = await a.t.events(sent.runId);

    // What every deploy does: the process is asked to stop while the run waits on the owner.
    const started = Date.now();
    await a.t.engine.shutdown();
    // Within the stop's wait (3 s in these tests), with room for closing the proxies.
    expect(Date.now() - started).toBeLessThan(3000 + 2000);

    const events = await a.t.events(sent.runId);
    assertRunLog(events);
    const tail = events.slice(before.length);
    const notices = tail.filter((e) => e.type === "notice");
    expect(notices).toEqual([
      expect.objectContaining({
        code: "restart",
        message: `The app restarted while this run was active. Your work is kept on branch ${branch}.`,
      }),
    ]);
    // Written before the end, so it is stored even when the stop's wait runs out.
    const at = (type: string) => tail.findIndex((e) => e.type === type);
    expect(at("notice")).toBeLessThan(at("approval.resolved"));
    expect(tail).toContainEqual(
      expect.objectContaining({
        type: "approval.resolved",
        approvalId: approval.id,
        status: "cancelled",
      }),
    );
    expect(tail).toContainEqual(
      expect.objectContaining({ type: "tool.finished", name: "test_post", ok: false }),
    );
    expect(tail.at(-1)).toMatchObject({
      type: "run.status",
      status: "cancelled",
      endReason: "shutdown",
    });
    expect(await getRun(a.t.space, sent.runId)).toMatchObject({
      status: "cancelled",
      endReason: "shutdown",
    });
    expect((await a.t.engine.approvals.get(a.t.space, approval.id)).status).toBe("cancelled");
    expect(posted).toEqual([]);

    // The next start finds nothing to end and writes nothing more.
    const b = await restart(a.t);
    expect(b.t.recovered).toEqual({ runs: [], approvals: [], expired: [] });
    expect(await b.t.events(sent.runId)).toEqual(events);

    // The owner's next message resumes the same conversation in the same folder.
    b.fake.script(fakeScripts.reply("back again"));
    const next = await b.t.engine.threads.send(b.t.space, ref.threadId, {
      text: "carry on",
      origin: owner(b.t.ownerId),
    });
    if (next.kind !== "started") throw new Error("not started");
    expect((await b.t.done(next.runId)).state).toBe("succeeded");
    expect(b.fake.calls[0]).toMatchObject({ mode: "resume" });
  });

  it("does not write the restart notice twice when a graceful stop wrote it and ran out of time", async () => {
    const a = await boot();
    const agent = await a.t.agent();
    const ref = await a.t.engine.threads.open(a.t.space, agent.id);
    const run = await createRun(a.t.space, {
      sessionId: ref.sessionId,
      agentId: agent.id,
      harness: "fake",
      model: null,
      parentRunId: null,
      rootRunId: null,
      depth: 0,
      grants: { tools: [], credentials: [] },
      limits: { ...DEFAULT_RUN_LIMITS, maxCostMicrousd: 1_000_000 },
      permission: "edit",
      idempotencyKey: null,
    });
    if (!run.ok) throw new Error("could not insert the run");
    const at = new Date().toISOString();
    // What a stop that ran out of time leaves: the notice, and no end.
    await appendRunEvents(a.t.space, run.run.id, [
      { seq: 1, type: "run.status", data: { at, status: "queued" } },
      {
        seq: 2,
        type: "notice",
        data: {
          at,
          code: "restart",
          message: "The app restarted while this run was active. Files in the working folder are kept.",
        },
      },
    ]);

    const b = await restart(a.t);
    expect(b.t.recovered.runs).toEqual([run.run.id]);
    const events = await b.t.events(run.run.id);
    assertRunLog(events);
    expect(events.map((e) => e.type)).toEqual(["run.status", "notice", "report", "run.status"]);
    expect(events.at(-1)).toMatchObject({ status: "failed", endReason: "restart" });
  });

  it("ends runs that were still queued, and one that died before its first event was stored", async () => {
    const a = await boot({ maxRuns: 1 });
    const one = await a.t.agent();
    const two = await a.t.agent();
    const three = await a.t.agent();
    const r1 = await a.t.engine.threads.open(a.t.space, one.id);
    const r2 = await a.t.engine.threads.open(a.t.space, two.id);
    const r3 = await a.t.engine.threads.open(a.t.space, three.id);
    a.fake.script(fakeScripts.hang());
    const first = await a.t.engine.threads.send(a.t.space, r1.threadId, {
      text: "a",
      origin: owner(a.t.ownerId),
    });
    const second = await a.t.engine.threads.send(a.t.space, r2.threadId, {
      text: "b",
      origin: owner(a.t.ownerId),
    });
    if (first.kind !== "started" || second.kind !== "started") throw new Error("not started");
    await until(() => a.fake.runs.length === 1, "the first run to start");
    await until(async () => (await a.t.events(second.runId)).length === 3, "the queued events");
    expect(await getRun(a.t.space, second.runId)).toMatchObject({ status: "queued" });
    // The row exists and the process died before any event was written.
    const bare = await createRun(a.t.space, {
      sessionId: r3.sessionId,
      agentId: three.id,
      harness: "fake",
      model: null,
      parentRunId: null,
      rootRunId: null,
      depth: 0,
      grants: { tools: [], credentials: [] },
      limits: { ...DEFAULT_RUN_LIMITS, maxCostMicrousd: 1_000_000 },
      permission: "edit",
      idempotencyKey: null,
    });
    if (!bare.ok) throw new Error("could not insert the run");
    // A thread the crash left showing as busy, with nothing behind it.
    const four = await a.t.agent();
    const r4 = await a.t.engine.threads.open(a.t.space, four.id);
    await setThreadState(a.t.space, r4.threadId, "working");

    const b = await restart(a.t);
    expect([...b.t.recovered.runs].sort()).toEqual([first.runId, second.runId, bare.run.id].sort());

    const queued = await b.t.events(second.runId);
    assertRunLog(queued);
    expect(queued.map((e) => e.type)).toEqual([
      "run.status",
      "router.picked",
      "run.queue",
      "notice",
      "report",
      "run.status",
    ]);
    const empty = await b.t.events(bare.run.id);
    assertRunLog(empty);
    expect(empty.map((e) => e.type)).toEqual(["run.status", "notice", "report", "run.status"]);
    expect(empty[0]).toMatchObject({ seq: 1, status: "queued" });
    const running = await b.t.events(first.runId);
    assertRunLog(running);
    expect(running.at(-1)).toMatchObject({
      type: "run.status",
      status: "failed",
      endReason: "restart",
    });
    for (const id of [first.runId, second.runId, bare.run.id])
      expect(await getRun(b.t.space, id)).toMatchObject({
        status: "failed",
        endReason: "restart",
      });
    for (const ref of [r1, r2, r3])
      expect((await getThread(b.t.space, ref.threadId))?.state).toBe("error");
    expect((await getThread(b.t.space, r4.threadId))?.state).toBe("idle");

    // Each thread takes a new message straight away: the session is free again.
    b.fake.script(fakeScripts.reply("ok"));
    const again = await b.t.engine.threads.send(b.t.space, r2.threadId, {
      text: "retry",
      origin: owner(b.t.ownerId),
    });
    if (again.kind !== "started") throw new Error("not started");
    expect((await b.t.done(again.runId)).state).toBe("succeeded");

    // A run this process is executing is never taken for an orphan.
    b.fake.script(fakeScripts.hang());
    const alive = await b.t.engine.threads.send(b.t.space, r1.threadId, {
      text: "live",
      origin: owner(b.t.ownerId),
    });
    if (alive.kind !== "started") throw new Error("not started");
    await until(() => b.fake.runs.some((r) => r.runId === alive.runId), "the live run");
    expect(await b.t.engine.openSpace(b.t.space)).toEqual({ runs: [], approvals: [], expired: [] });
    expect(await getRun(b.t.space, alive.runId)).toMatchObject({ status: "running" });
    await b.t.engine.runs.stop(b.t.space, alive.runId, { userId: b.t.ownerId });
    await b.t.done(alive.runId);
  });

  it("keeps an automation's approval answerable across the restart, and expires what ran out meanwhile", async () => {
    posted.length = 0;
    const a = await boot();
    const automation = await createAutomation(a.t.space, { name: "Auto" });
    const fired = await fireAutomation(a.t.space, {
      automationId: automation.id,
      triggerType: "manual",
      triggerKey: "k",
    });
    const origin: Origin = {
      kind: "automation",
      automationId: automation.id,
      automationRunId: fired!.run.id,
      nodeId: "n1",
    };
    const grants = { tools: ["test_post"], credentials: [] };
    const asked = await a.t.engine.tools.invoke(a.t.space, {
      tool: "test_post",
      input: { text: "weekly" },
      origin,
      grants,
    });
    if (asked.status !== "needs_approval") throw new Error("expected needs_approval");
    const short = await a.t.engine.approvals.request(a.t.space, {
      origin: { ...origin, nodeId: "n2" },
      tool: "test_post",
      action: "Post",
      summary: "soon gone",
      binding: { text: "late" },
      expiresInMs: 40,
    });
    await new Promise((r) => setTimeout(r, 80));

    const b = await restart(a.t);
    expect(b.t.recovered).toEqual({ runs: [], approvals: [], expired: [short.approvalId] });
    const pending = await b.t.engine.approvals.list(b.t.space, {
      status: "pending",
      automationRunId: fired!.run.id,
    });
    expect(pending.map((p) => p.id)).toEqual([asked.approvalId]);
    expect(pending[0]).toMatchObject({ tool: "test_post", origin, binding: { text: "weekly" } });

    await b.t.engine.approvals.decide(b.t.space, asked.approvalId, "approve", {
      userId: b.t.ownerId,
      via: "app",
    });
    // The automation's node asks again with the approval, as `advance()` does after a restart.
    const done = await b.t.engine.tools.invoke(b.t.space, {
      tool: "test_post",
      input: { text: "weekly" },
      origin,
      grants,
      approvalId: asked.approvalId,
    });
    expect(done).toMatchObject({ status: "ok", output: { posted: "weekly" } });
    expect(posted).toEqual(["weekly"]);
    expect(
      await b.t.engine.tools.invoke(b.t.space, {
        tool: "test_post",
        input: { text: "late" },
        origin: { ...origin, nodeId: "n2" },
        grants,
        approvalId: short.approvalId,
      }),
    ).toMatchObject({ status: "refused", reason: "expired" });
  });
});

async function getThreadState(t: TestEngine, threadId: string): Promise<string | undefined> {
  return (await getThread(t.space, threadId))?.state;
}
