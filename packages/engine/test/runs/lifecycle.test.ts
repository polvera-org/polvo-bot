import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_RUN_LIMITS, Runs } from "@polvo/kernel";
import type { RunEvent } from "@polvo/kernel";
import { assertRunLog, createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import { createAutomation, getRun, getSession, listAudit, listSessionMessages } from "@polvo/db";

import { isEngineError } from "../../src/index.js";
import type { RouterHook } from "../../src/index.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const status = (events: RunEvent[]) => {
  const last = events.at(-1);
  return last?.type === "run.status" ? last : null;
};

async function begin(t: TestEngine, agentId: string, text = "go") {
  const ref = await t.engine.threads.open(t.space, agentId);
  const sent = await t.engine.threads.send(t.space, ref.threadId, {
    text,
    origin: owner(t.ownerId),
  });
  if (sent.kind !== "started") throw new Error("expected the run to start");
  return { ...sent, threadId: ref.threadId };
}

describe.skipIf(!reachable)("runs", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    t = await startEngine({ space: await db.space(), harnesses: [fake] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("stops on the owner's Stop: cancelled / user, audited, the log well formed", async () => {
    const agent = await t.agent();
    fake.script(fakeScripts.hang());
    const sent = await begin(t, agent.id);
    await until(() => fake.runs.some((r) => r.runId === sent.runId), "the harness to start");
    await t.engine.runs.stop(t.space, sent.runId, { userId: t.ownerId });
    const outcome = await t.done(sent.runId);
    expect(outcome).toMatchObject({ state: "cancelled", endReason: "user" });
    const events = await t.events(sent.runId);
    assertRunLog(events);
    expect(status(events)).toMatchObject({ status: "cancelled", endReason: "user" });
    const audit = await listAudit(t.space, { target: sent.runId });
    expect(audit.map((a) => a.action)).toContain("run.stop");
    expect(fake.open).toBe(0);
    // A stopped thread is idle again and takes the next message in the same conversation.
    fake.script(fakeScripts.reply("back"));
    const again = await begin(t, agent.id, "continue");
    expect((await t.done(again.runId)).state).toBe("succeeded");
    expect(fake.calls.at(-1)?.mode).toBe("resume");
  });

  it("allows one active run per session", async () => {
    const agent = await t.agent();
    fake.script(fakeScripts.slow(300));
    const sent = await begin(t, agent.id);
    const runs = t.kernel.services.get(Runs);
    const again = runs.start(t.space, {
      agentId: agent.id,
      sessionId: sent.sessionId,
      prompt: "second",
      origin: owner(t.ownerId),
    });
    await expect(again).rejects.toSatisfy((e) => isEngineError(e, "busy"));
    const viaThread = runs.start(t.space, {
      agentId: agent.id,
      threadId: sent.threadId,
      prompt: "third",
      origin: owner(t.ownerId),
    });
    await expect(viaThread).rejects.toSatisfy((e) => isEngineError(e, "busy"));
    expect((await t.done(sent.runId)).state).toBe("succeeded");
  });

  it("queues a message sent during a run and starts it when the run ends", async () => {
    const agent = await t.agent();
    fake.script(fakeScripts.slow(250, 50, "first"));
    fake.script(fakeScripts.reply("second"));
    const sent = await begin(t, agent.id, "one");
    const queued = await t.engine.threads.send(t.space, sent.threadId, {
      text: "two",
      origin: owner(t.ownerId),
    });
    expect(queued.kind).toBe("queued");
    expect(await t.engine.threads.queued(t.space, sent.threadId)).toHaveLength(1);
    await t.done(sent.runId);
    const messages = await until(async () => {
      const all = await listSessionMessages(t.space, sent.sessionId);
      return all.length === 2 && all[1]!.status === "sent" && all[1]!.runId ? all : null;
    }, "the queued message to start");
    const second = await t.done(messages[1]!.runId!);
    expect(second).toMatchObject({ state: "succeeded", summary: "second" });
    expect(fake.calls.at(-1)).toMatchObject({ mode: "resume" });
    expect(fake.calls.at(-1)?.req.prompt).toBe("two");
  });

  it("ends a run capped / budget when its cost crosses the cap mid-run", async () => {
    const agent = await t.agent({ runCapMicrousd: 10_000 });
    fake.script([
      { emit: { kind: "text", messageId: "m1", text: "spending", delta: true } },
      { emit: { kind: "cost", microusd: 8_500, mode: "total", estimated: false } },
      { sleepMs: 40 },
      { emit: { kind: "cost", microusd: 12_500, mode: "total", estimated: false } },
      { hang: true },
    ]);
    const sent = await begin(t, agent.id);
    const outcome = await t.done(sent.runId);
    expect(outcome).toMatchObject({ state: "capped", endReason: "budget", costMicrousd: 12_500 });
    const events = await t.events(sent.runId);
    assertRunLog(events);
    expect(events.some((e) => e.type === "notice" && e.code === "budget_warning")).toBe(true);
    expect(status(events)?.error).toMatch(/budget/);
    const run = await getRun(t.space, sent.runId);
    expect(run).toMatchObject({ status: "capped", endReason: "budget", costMicrousd: 12_500 });
  });

  it("refuses to start a run when the agent's week is used up, as a run that ends capped", async () => {
    const agent = await t.agent({ weekCapMicrousd: 0 });
    const sent = await begin(t, agent.id);
    const outcome = await t.done(sent.runId);
    expect(outcome).toMatchObject({ state: "capped", endReason: "budget" });
    assertRunLog(await t.events(sent.runId));
    expect(fake.runs.some((r) => r.runId === sent.runId)).toBe(false);
  });

  it("fails a run whose harness dies without a result, with a redacted reason", async () => {
    const agent = await t.agent();
    fake.script(fakeScripts.crash("boom: it broke"));
    const sent = await begin(t, agent.id);
    const outcome = await t.done(sent.runId);
    expect(outcome).toMatchObject({ state: "failed", endReason: "error", summary: "Working" });
    const events = await t.events(sent.runId);
    assertRunLog(events);
    expect(events.some((e) => e.type === "error")).toBe(true);
  });

  it("redacts a harness's failure whole before it cuts it to the stored error", async () => {
    const agent = await t.agent();
    // An obviously fake key across the 1000-character cut: cut first, `sk-fake-` would be kept.
    const failure = `${"x".repeat(990)} sk-fake-not-a-real-key-0000 and more`;
    fake.script([
      { emit: { kind: "result", ok: false, text: failure, stopReason: "error", numTurns: 1, durationMs: 5 } },
    ]);
    const sent = await begin(t, agent.id);
    expect((await t.done(sent.runId)).state).toBe("failed");
    const run = await getRun(t.space, sent.runId);
    expect(run?.errorMessage?.length).toBeLessThanOrEqual(1000);
    expect(run?.errorMessage).not.toContain("sk-fake");
    expect(status(await t.events(sent.runId))?.error).not.toContain("sk-fake");
  });

  it("folds the agent's own commits back into uncommitted changes, under the lease", async () => {
    const workspace = await t.workspace();
    const agent = await t.agent({ defaultWorkspaceId: workspace.id });
    fake.script([
      { writeFile: { path: "src/new.ts", content: "export const a = 1;\n" } },
      { gitCommit: "agent commit" },
      ...fakeScripts.reply("committed it"),
    ]);
    const sent = await begin(t, agent.id);
    expect((await t.done(sent.runId)).state).toBe("succeeded");
    const events = await t.events(sent.runId);
    assertRunLog(events);
    expect(events.some((e) => e.type === "notice" && e.code === "commits_folded")).toBe(true);
    expect(events.find((e) => e.type === "notice" && e.code === "workspace")).toMatchObject({
      message: expect.stringMatching(/on branch agent\//) as unknown,
    });
    const report = events.find((e) => e.type === "report");
    expect(report?.type === "report" && report.report.files).toEqual([
      { path: "src/new.ts", status: "added", additions: 1, deletions: 0, hidden: false },
    ]);
    const st = await t.engine.sessions.status(t.space, sent.sessionId);
    expect(st).toMatchObject({ kind: "checkout", running: false });
    expect(st.status).toMatchObject({ clean: false, appCommits: 0 });
    const session = await getSession(t.space, sent.sessionId);
    expect(session).toMatchObject({ changes: "uncommitted" });
    expect(session?.branch).toMatch(/^agent\//);

    // The owner commits; the next run starts from a clean tree on the same branch.
    const committed = await t.engine.sessions.commit(t.space, sent.sessionId, {
      message: "Add new.ts",
      by: { userId: t.ownerId },
    });
    expect(committed.sha).toMatch(/^[0-9a-f]{40}$/);
    expect((await t.engine.sessions.status(t.space, sent.sessionId)).status).toMatchObject({
      clean: true,
      appCommits: 1,
    });
  });

  it("runs outside any thread for a caller that names no thread", async () => {
    const agent = await t.agent();
    fake.script(fakeScripts.reply("node result"));
    const automation = await createAutomation(t.space, { name: "Nightly" });
    const origin = {
      kind: "automation" as const,
      automationId: automation.id,
      automationRunId: "r1",
      nodeId: "n1",
    };
    const runs = t.kernel.services.get(Runs);
    const started = await runs.start(t.space, {
      agentId: agent.id,
      prompt: "summarise",
      origin,
      idempotencyKey: "node-1",
    });
    expect(started).toMatchObject({ threadId: null, segmentIndex: null });
    const outcome = await runs.wait(t.space, started.runId, { timeoutMs: 10_000 });
    expect(outcome).toMatchObject({ state: "succeeded", summary: "node result", threadId: null });
    // A repeat of the key is the first run, not a second one.
    const repeat = await runs.start(t.space, {
      agentId: agent.id,
      prompt: "summarise",
      origin,
      idempotencyKey: "node-1",
    });
    expect(repeat.runId).toBe(started.runId);
    await t.engine.idle();
  });
});

describe.skipIf(!reachable)("run limits", () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db?.cleanup();
  });

  it("ends a run timed_out / timeout at the wall-clock limit", async () => {
    const fake = createFakeHarness();
    const t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      config: { limits: { ...DEFAULT_RUN_LIMITS, timeoutMs: 250, killGraceMs: 200 } },
    });
    try {
      fake.script(fakeScripts.slow(5000, 40));
      const sent = await begin(t, (await t.agent()).id);
      const outcome = await t.done(sent.runId);
      expect(outcome).toMatchObject({ state: "timed_out", endReason: "timeout" });
      assertRunLog(await t.events(sent.runId));
    } finally {
      await t.dispose();
    }
  });

  it("ends a run timed_out / idle when the harness goes quiet, and capped / turns past the turn limit", async () => {
    const fake = createFakeHarness();
    const t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      config: {
        limits: { ...DEFAULT_RUN_LIMITS, idleTimeoutMs: 200, maxTurns: 2, killGraceMs: 200 },
      },
    });
    try {
      fake.script(fakeScripts.hang());
      const idle = await begin(t, (await t.agent()).id);
      expect(await t.done(idle.runId)).toMatchObject({ state: "timed_out", endReason: "idle" });

      fake.script([
        { emit: { kind: "turn", n: 1 } },
        { emit: { kind: "turn", n: 2 } },
        { emit: { kind: "turn", n: 3 } },
        { hang: true },
      ]);
      const turns = await begin(t, (await t.agent()).id);
      expect(await t.done(turns.runId)).toMatchObject({ state: "capped", endReason: "turns" });
      assertRunLog(await t.events(turns.runId));
    } finally {
      await t.dispose();
    }
  });

  it("does not end a run idle while a tool call runs: the wall clock ends it", async () => {
    const fake = createFakeHarness();
    const t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      config: {
        limits: { ...DEFAULT_RUN_LIMITS, timeoutMs: 900, idleTimeoutMs: 150, killGraceMs: 200 },
      },
    });
    try {
      fake.script([
        {
          emit: {
            kind: "tool",
            callId: "t1",
            name: "Bash",
            phase: "start",
            origin: "harness",
            summary: "pnpm check",
          },
        },
        { hang: true },
      ]);
      const sent = await begin(t, (await t.agent()).id);
      expect(await t.done(sent.runId)).toMatchObject({ state: "timed_out", endReason: "timeout" });
    } finally {
      await t.dispose();
    }
  });

  it("ends active runs with shutdown and refuses new ones", async () => {
    const fake = createFakeHarness();
    const t = await startEngine({ space: await db.space(), harnesses: [fake] });
    const agent = await t.agent();
    fake.script(fakeScripts.hang());
    const sent = await begin(t, agent.id);
    await until(() => fake.runs.length === 1, "the harness to start");
    await t.engine.shutdown();
    const run = await getRun(t.space, sent.runId);
    expect(run).toMatchObject({ status: "cancelled", endReason: "shutdown" });
    assertRunLog(await t.events(sent.runId));
    await expect(begin(t, agent.id)).rejects.toSatisfy((e) => isEngineError(e, "shutting_down"));
    await t.kernel.dispose();
  });
});

describe.skipIf(!reachable)("the router hook", () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db?.cleanup();
  });

  it("records the pick, falls back when the router fails, and is skipped for a pick by hand", async () => {
    const fake = createFakeHarness();
    const other = createFakeHarness({ id: "other", name: "Other" });
    let mode: "pick" | "throw" = "pick";
    const seen: string[] = [];
    const router: RouterHook = {
      pick(_space, req) {
        seen.push(req.prompt);
        if (mode === "throw") return Promise.reject(new Error("router down"));
        return Promise.resolve({
          harness: "other",
          model: "fake-deep",
          source: "router",
          reason: "A hard task.",
          costMicrousd: 300,
        });
      },
    };
    const t = await startEngine({ space: await db.space(), harnesses: [fake, other], router });
    try {
      const picked = await begin(t, (await t.agent()).id, "refactor everything");
      await t.done(picked.runId);
      const first = await t.events(picked.runId);
      expect(first.find((e) => e.type === "router.picked")).toMatchObject({
        harness: "other",
        model: "fake-deep",
        source: "router",
        reason: "A hard task.",
      });
      expect(other.runs).toHaveLength(1);
      expect(await getSession(t.space, picked.sessionId)).toMatchObject({
        harness: "other",
        model: "fake-deep",
        pickedBy: "router",
      });
      // Pinned: the follow-up does not route again.
      const pinned = await getSession(t.space, picked.sessionId);
      const follow = await begin(t, pinned!.agentId!, "more");
      await t.done(follow.runId);
      expect(seen).toHaveLength(1);
      expect((await t.events(follow.runId)).some((e) => e.type === "router.picked")).toBe(false);

      mode = "throw";
      const fallback = await begin(t, (await t.agent()).id, "hello");
      await t.done(fallback.runId);
      const second = await t.events(fallback.runId);
      assertRunLog(second);
      expect(second.find((e) => e.type === "notice" && e.code === "router_skipped")).toBeTruthy();
      expect(second.find((e) => e.type === "router.picked")).toMatchObject({
        harness: "fake",
        source: "agent_default",
      });

      const before = seen.length;
      const agent = await t.agent();
      const ref = await t.engine.threads.open(t.space, agent.id);
      const manual = await t.engine.threads.send(t.space, ref.threadId, {
        text: "by hand",
        origin: owner(t.ownerId),
        harness: "other",
        model: "fake-fast",
      });
      if (manual.kind !== "started") throw new Error("not started");
      await t.done(manual.runId);
      expect(seen).toHaveLength(before);
      expect((await t.events(manual.runId)).find((e) => e.type === "router.picked")).toMatchObject({
        harness: "other",
        model: "fake-fast",
        source: "owner",
      });
    } finally {
      await t.dispose();
    }
  });
});
