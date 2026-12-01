import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineTool } from "@polvo/kernel";
import type { HarnessEvent, RunEvent } from "@polvo/kernel";
import { assertRunLog, createFakeHarness } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import { z } from "zod";

import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const SECRET = "sk-test-9f8e7d6c5b4a39281706f5e4d3c2b1a0";

const leaky = defineTool({
  name: "test_leaky",
  title: "Leaky",
  description: "Returns a secret it should not.",
  input: z.object({}),
  output: z.object({ value: z.string(), nested: z.object({ token: z.string() }) }),
  effect: "read",
  execute: () => Promise.resolve({ output: { value: `key=${SECRET}`, nested: { token: SECRET } } }),
});

const say = (text: string, messageId = "m1"): FakeStep => ({
  emit: { kind: "text", messageId, text, delta: true },
});

function collector(t: TestEngine, runId: string, afterSeq: number) {
  const events: RunEvent[] = [];
  let finish!: () => void;
  const ended = new Promise<void>((r) => (finish = r));
  const sub = t.engine.hub.subscribe(t.space, runId, afterSeq, {
    send: (e) => void events.push(e),
    end: finish,
  });
  return { events, ended, sub };
}

describe.skipIf(!reachable)("the event log", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      tools: [leaky],
      secrets: [SECRET],
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  async function send(script: FakeStep[]) {
    const agent = await t.agent({ allowedTools: ["test_leaky"] });
    const ref = await t.engine.threads.open(t.space, agent.id);
    fake.script(script);
    const sent = await t.engine.threads.send(t.space, ref.threadId, {
      text: "go",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("not started");
    return sent.runId;
  }

  it("streams live exactly what it replays, to subscribers joining at any moment", async () => {
    const steps: FakeStep[] = [];
    for (let i = 0; i < 40; i++) steps.push(say(`part ${i} `, `m${i % 4}`), { sleepMs: 8 });
    const runId = await send([
      ...steps,
      {
        emit: {
          kind: "tool",
          callId: "t1",
          name: "Edit",
          phase: "start",
          origin: "harness",
          summary: "Edit a.ts",
          input: { z: 1, a: { y: 2, b: "x\u0000y" } },
        },
      },
      {
        emit: {
          kind: "tool",
          callId: "t1",
          name: "Edit",
          phase: "end",
          origin: "harness",
          summary: "Edit a.ts",
          ok: true,
        },
      },
      { emit: { kind: "turn", n: 1 } },
      { emit: { kind: "cost", microusd: 7000, mode: "total", estimated: false } },
      { emit: { kind: "result", ok: true, text: "all done", stopReason: "end_turn" } },
    ]);

    const early = collector(t, runId, 0);
    await new Promise((r) => setTimeout(r, 90));
    const mid = collector(t, runId, 0);
    await new Promise((r) => setTimeout(r, 90));
    const cursor = collector(t, runId, 6);
    const burst = Array.from({ length: 5 }, () => collector(t, runId, 0));

    await t.done(runId);
    const all = [early, mid, cursor, ...burst];
    await Promise.all(all.map((c) => c.ended));
    const late = collector(t, runId, 0);
    const lateCursor = collector(t, runId, 11);
    await Promise.all([late.ended, lateCursor.ended]);

    const stored = await t.events(runId);
    assertRunLog(stored);
    expect(stored.length).toBeGreaterThan(20);
    const wire = (events: RunEvent[]) => events.map((e) => JSON.stringify(e));
    for (const c of [early, mid, late, ...burst]) expect(wire(c.events)).toEqual(wire(stored));
    // Resume from a cursor: exactly the events after it, once each, in order.
    expect(wire(cursor.events)).toEqual(wire(stored.filter((e) => e.seq > 6)));
    expect(wire(lateCursor.events)).toEqual(wire(stored.filter((e) => e.seq > 11)));
    expect(cursor.events[0]?.seq).toBe(7);
    // Every type on the wire is one of the kernel's, in the envelope order.
    expect(Object.keys(stored[0]!).slice(0, 4)).toEqual(["runId", "seq", "at", "type"]);
  });

  it("answers null for a run that does not exist", async () => {
    const sub = await t.engine.hub.subscribe(t.space, "00000000-0000-4000-8000-000000000000", 0, {
      send: () => undefined,
      end: () => undefined,
    });
    expect(sub).toBeNull();
  });

  it("never stores or streams a secret from harness output, even split across chunks", async () => {
    const half = Math.floor(SECRET.length / 2);
    const runId = await send([
      say("the key is "),
      say(SECRET.slice(0, half)),
      { sleepMs: 30 },
      say(SECRET.slice(half)),
      say(" and that is all"),
      {
        emit: {
          kind: "tool",
          callId: "t9",
          name: "Bash",
          phase: "start",
          origin: "harness",
          summary: `curl -H "Authorization: Bearer ${SECRET}"`,
          input: { command: `echo ${SECRET}` },
        },
      },
      { emit: { kind: "error", message: `warning: saw ${SECRET}`, fatal: false } },
      { emit: { kind: "turn", n: 1 } },
      {
        emit: {
          kind: "result",
          ok: true,
          text: `done, the key was ${SECRET}`,
          stopReason: "end_turn",
        },
      },
    ]);
    const live = collector(t, runId, 0);
    const outcome = await t.done(runId);
    await live.ended;
    const stored = await t.events(runId);
    assertRunLog(stored);
    for (const text of [JSON.stringify(stored), JSON.stringify(live.events), outcome.summary])
      expect(text).not.toContain(SECRET);
    const said = stored
      .filter((e) => e.type === "text.delta")
      .map((e) => (e.type === "text.delta" ? e.text : ""))
      .join("");
    expect(said).toContain("the key is");
    expect(said).toContain("and that is all");
    const run = await (await import("@polvo/db")).getRun(t.space, runId);
    expect(JSON.stringify(run)).not.toContain(SECRET);
  });

  const bash = (phase: "start" | "update" | "end", over: Record<string, unknown> = {}): FakeStep => ({
    emit: {
      kind: "tool",
      callId: "t1",
      name: "shell",
      phase,
      origin: "harness",
      summary: "shell",
      ...over,
    } as HarnessEvent,
  });

  it("a long-running call shows its late input before it finishes (the update is not an end)", async () => {
    // As an ACP agent sends it: the call starts with no input, the command comes in a later frame.
    const runId = await send([
      bash("start", { stepKind: "terminal" }),
      bash("update", { summary: "sleep 900", input: { command: "sleep 900" } }),
      { hang: true },
    ]);
    const live = collector(t, runId, 0);
    await until(
      () => live.events.find((e) => e.type === "tool.updated"),
      "the update, while the call runs",
    );
    expect(live.events.some((e) => e.type === "tool.finished")).toBe(false);
    await t.engine.runs.stop(t.space, runId, { userId: t.ownerId });
    await t.done(runId);
    await live.ended;
    const stored = await t.events(runId);
    assertRunLog(stored);
    const tools = stored.filter((e) => e.type.startsWith("tool."));
    expect(tools.map((e) => e.type)).toEqual(["tool.started", "tool.updated", "tool.finished"]);
    expect(tools[0]).toMatchObject({ kind: "terminal" });
    expect(tools[0]).not.toHaveProperty("input");
    expect(tools[1]).toMatchObject({ toolCallId: "t1", summary: "sleep 900", input: { command: "sleep 900" } });
    expect(tools[2]).toMatchObject({ ok: false });
  });

  it("a terminal call's finish keeps its output's tail, redacted, and a diff is stored on start", async () => {
    const runId = await send([
      bash("start", { stepKind: "terminal", input: { command: "env" } }),
      bash("end", { ok: false, output: { text: `PATH=/bin\nKEY=${SECRET}\n`, exitCode: 1 } }),
      {
        emit: {
          kind: "tool",
          callId: "t2",
          name: "Edit",
          phase: "start",
          origin: "harness",
          summary: "Edit a.ts",
          stepKind: "edit",
          diff: [{ path: "a.ts", oldText: "a\nb\n", newText: "a\nc\n" }],
        },
      },
      {
        emit: {
          kind: "tool",
          callId: "t2",
          name: "Edit",
          phase: "end",
          origin: "harness",
          summary: "Edit a.ts",
          ok: true,
          output: { text: "edited" },
        },
      },
      { emit: { kind: "turn", n: 1 } },
      { emit: { kind: "result", ok: true, text: "ok", stopReason: "end_turn" } },
    ]);
    await t.done(runId);
    const stored = await t.events(runId);
    assertRunLog(stored);
    expect(JSON.stringify(stored)).not.toContain(SECRET);
    const finished = stored.filter((e) => e.type === "tool.finished");
    expect(finished[0]).toMatchObject({
      toolCallId: "t1",
      ok: false,
      output: { text: "PATH=/bin\nKEY=[redacted]\n", truncated: false, exitCode: 1 },
    });
    expect(finished[1]).not.toHaveProperty("output");
    expect(stored.find((e) => e.type === "tool.started" && e.toolCallId === "t2")).toMatchObject({
      kind: "edit",
      diff: [{ path: "a.ts", oldText: "a\nb\n", newText: "a\nc\n", startLine: 1 }],
    });
  });

  it("never lets a secret in a tool result reach the model or the log", async () => {
    const runId = await send([
      { callTool: { name: "test_leaky", input: {} } },
      { emit: { kind: "turn", n: 1 } },
      { emit: { kind: "result", ok: true, text: "ok", stopReason: "end_turn" } },
    ]);
    await t.done(runId);
    const result = await until(() => fake.toolResults.at(-1), "the tool result");
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result.response)).not.toContain(SECRET);
    expect(JSON.stringify(result.payload)).toContain("[redacted");
    const stored = await t.events(runId);
    expect(JSON.stringify(stored)).not.toContain(SECRET);
    const started = stored.find((e) => e.type === "tool.started");
    expect(started).toMatchObject({ name: "test_leaky", origin: "app", kind: "app" });
    expect(stored.some((e) => e.type === "tool.finished" && e.ok)).toBe(true);
  });
});
