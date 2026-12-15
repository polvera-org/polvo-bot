import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  Runs,
  Sessions,
  definePlugin,
  harnessEventSchema,
  type Harness,
  type HarnessEvent,
  type RunRequest,
} from "../src/index.js";
import {
  ConformanceError,
  channelConformance,
  collectRun,
  createFakeHarness,
  createFakeLauncher,
  createFakeServices,
  createMemoryLogger,
  fakeScripts,
  harnessConformance,
  pluginConformance,
  registerConformance,
  removeRunDirs,
  runConformance,
  runHarnessConformance,
  tempRunRequest,
  testSpace,
  toolConformance,
  type FakeScript,
  type FakeStep,
  type HarnessFixtures,
  type HarnessScenario,
} from "../src/testing/index.js";
import {
  createPostTool,
  createSampleChannel,
  createSamplePlugin,
  echoTool,
} from "./support/samples.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));
const request = (over: Partial<RunRequest> = {}) => {
  const req = tempRunRequest(over);
  made.push(req);
  return req;
};
const kinds = (events: HarnessEvent[]) => events.map((e) => e.kind);

/**
 * The scenario travels in the request's env, as it does for a real adapter and its fake binary,
 * and the fake's default script reads it there.
 */
const scenarioScripts: Record<HarnessScenario, FakeStep[]> = {
  reply: fakeScripts.reply("hello"),
  resume: fakeScripts.reply("hello again"),
  tool: fakeScripts.harnessTool(),
  error: fakeScripts.failedResult(),
  crash: fakeScripts.crash(),
  hang: fakeScripts.hang(),
};
const byScenario =
  (scripts: Partial<Record<HarnessScenario, FakeStep[]>> = {}): FakeScript =>
  (req) =>
    ({ ...scenarioScripts, ...scripts })[req.env.FAKE_SCENARIO as HarnessScenario] ??
    fakeScripts.reply();
const fakeFixtures = {
  // The fake plays its script in this process: it starts no child for the launcher to see.
  inProcess: true,
  request(scenario: HarnessScenario) {
    const req = request(scenario === "resume" ? { conversationId: "conv-earlier" } : {});
    req.env.FAKE_SCENARIO = scenario;
    return req;
  },
};

describe("fake harness", () => {
  describe("passes the harness conformance suite", () => {
    const fake = createFakeHarness({ defaultScript: byScenario() });
    registerConformance(
      harnessConformance(() => fake, fakeFixtures),
      it,
    );
    it("and cleaned up after every run", () => expect(fake.open).toBe(0));
  });

  describe("passes it without resume, cost, usage or deltas too", () => {
    const plain: FakeStep[] = [
      { emit: { kind: "text", messageId: "m1", text: "hi", delta: false } },
      { emit: { kind: "result", ok: true, text: "hi", stopReason: "end_turn" } },
    ];
    const fake = createFakeHarness({
      id: "bare",
      conversationId: null,
      capabilities: {
        resume: false,
        cost: "none",
        usage: false,
        textDeltas: false,
        contextUsage: false,
        compaction: "engine",
      },
      defaultScript: byScenario({ reply: plain, resume: plain }),
    });
    registerConformance(
      harnessConformance(() => fake, { ...fakeFixtures, skip: ["tool", "error"] }),
      it,
    );
  });

  it("lets a tool call send updates between its start and end, and catches a stray update", async () => {
    // The default tool script, with an update put before the call's end (or a stray one after).
    const [start, end, ...rest] = fakeScripts.harnessTool("Bash", "Run a command");
    const update = (callId: string): FakeStep => ({
      emit: {
        kind: "tool",
        callId,
        name: "Bash",
        phase: "update",
        origin: "harness",
        summary: "Run sleep 900",
        input: { command: "sleep 900" },
        stepKind: "terminal",
      },
    });
    const pairs = (tool: FakeStep[]) =>
      harnessConformance(
        () => createFakeHarness({ defaultScript: byScenario({ tool }) }),
        fakeFixtures,
      ).find((c) => c.name === "harness: tool calls come in pairs")!;
    await expect(pairs([start!, update("t1"), end!, ...rest]).run()).resolves.toBeUndefined();
    await expect(pairs([start!, end!, update("t1"), ...rest]).run()).rejects.toThrow(
      /tool update t1 is not of an open call/,
    );
    await expect(pairs([update("t9"), start!, end!, ...rest]).run()).rejects.toThrow(
      /tool update t9 is not of an open call/,
    );
  });

  it("plays queued scripts in order, then the default, and records what it was asked", async () => {
    const fake = createFakeHarness();
    fake.script(fakeScripts.reply("first"));
    fake.script((req, mode) => fakeScripts.reply(`${mode}:${req.prompt}`));
    const a = await collectRun(await fake.start(request()));
    const b = await collectRun(
      await fake.resume(request({ conversationId: "conv-9", prompt: "again" })),
    );
    const c = await collectRun(await fake.start(request()));

    expect(a.events[0]).toEqual({ kind: "conversation", id: "fake-conv-1" });
    expect(a.events.at(-1)).toMatchObject({ kind: "result", ok: true, text: "first" });
    expect(b.events[0]).toEqual({ kind: "conversation", id: "conv-9" });
    expect(b.events.at(-1)).toMatchObject({ text: "resume:again" });
    expect(c.events[0]).toEqual({ kind: "conversation", id: "fake-conv-2" });
    expect(c.events.at(-1)).toMatchObject({ text: "done" });
    expect(fake.calls.map((x) => x.mode)).toEqual(["start", "resume", "start"]);
    expect(fake.runs).toHaveLength(3);
    expect(a.exit).toEqual({ code: 0, signal: null, stderrTail: "" });
  });

  it("scripts failure, crash, compaction and a full context", async () => {
    const fake = createFakeHarness();
    fake.script(fakeScripts.failedResult("the model refused", "refusal"));
    expect((await collectRun(await fake.start(request()))).events.at(-1)).toEqual({
      kind: "result",
      ok: false,
      text: "the model refused",
      stopReason: "refusal",
      numTurns: 1,
      durationMs: 5,
    });

    fake.script(fakeScripts.crash("segfault", 139));
    const crash = await collectRun(await fake.start(request()));
    expect(crash.events.at(-1)).toMatchObject({ kind: "error", fatal: true });
    expect(crash.exit).toEqual({ code: 139, signal: null, stderrTail: "segfault" });

    fake.script(fakeScripts.compaction({ limitTokens: 100_000 }));
    const compacted = (await collectRun(await fake.start(request()))).events;
    expect(compacted.slice(1, 4)).toEqual([
      { kind: "context", usedTokens: 96_000, limitTokens: 100_000 },
      { kind: "compacted", trigger: "auto", preTokens: 96_000, postTokens: 20_000 },
      { kind: "context", usedTokens: 20_000, limitTokens: 100_000 },
    ]);

    fake.script(fakeScripts.compaction({ limitTokens: 100_000, trigger: "manual", postTokensEstimated: true }));
    const manual = (await collectRun(await fake.start(request()))).events;
    expect(manual[2]).toEqual({
      kind: "compacted",
      trigger: "manual",
      preTokens: 96_000,
      postTokens: 20_000,
      postTokensEstimated: true,
    });
    for (const e of manual) expect(harnessEventSchema.parse(e)).toEqual(e);

    fake.script(fakeScripts.contextNearlyFull());
    const full = (await collectRun(await fake.start(request()))).events;
    expect(full.at(-2)).toEqual({ kind: "context", usedTokens: 190_000, limitTokens: 200_000 });
    expect(full.at(-1)?.kind).toBe("result");

    fake.script(fakeScripts.summary("The hero is done."));
    expect(
      (
        await collectRun(await fake.resume(request({ conversationId: "c", purpose: "summary" })))
      ).events.at(-1),
    ).toMatchObject({ kind: "result", ok: true, text: "The hero is done." });
  });

  it("times out: a slow run is cut by cancel, with the SIGTERM exit a real process gives", async () => {
    const fake = createFakeHarness();
    fake.script(fakeScripts.slow(5_000));
    const handle = await fake.start(request());
    setTimeout(() => void handle.cancel(), 80);
    const { events, exit } = await collectRun(handle);
    expect(kinds(events)).not.toContain("result");
    expect(exit).toEqual({ code: null, signal: "SIGTERM", stderrTail: "" });
  });

  it("writes files and commits in the workdir like an agent would", async () => {
    const fake = createFakeHarness();
    const req = request();
    execFileSync("git", ["init", "-q", req.workdir]);
    fake.script([
      { writeFile: { path: "src/a.txt", content: "one" } },
      { gitCommit: "agent: add a" },
      { writeFile: { path: "../escape.txt", content: "no" } },
      ...fakeScripts.reply("committed"),
    ]);
    const { events } = await collectRun(await fake.start(req));
    expect(readFileSync(join(req.workdir, "src/a.txt"), "utf8")).toBe("one");
    expect(execFileSync("git", ["-C", req.workdir, "log", "--format=%s"]).toString().trim()).toBe(
      "agent: add a",
    );
    expect(events.filter((e) => e.kind === "error")).toEqual([
      {
        kind: "error",
        message: expect.stringContaining("outside the workdir") as string,
        fatal: false,
      },
    ]);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
  });

  describe("callTool goes through a real MCP endpoint", () => {
    const seen: {
      auth: string | undefined;
      body: { method: string; params: { name: string; arguments: unknown } };
    }[] = [];
    let waits = 0;
    let server: Server;
    const listen = () =>
      new Promise<string>((resolve) => {
        server = createServer((req, res) => {
          let raw = "";
          req.on("data", (c) => (raw += c));
          req.on("end", () => {
            const body = JSON.parse(raw) as (typeof seen)[number]["body"] & { id: number };
            seen.push({ auth: req.headers.authorization, body });
            const reply = (payload: unknown, isError = false) => {
              res.setHeader("content-type", "application/json");
              res.end(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: body.id,
                  result: { content: [{ type: "text", text: JSON.stringify(payload) }], isError },
                }),
              );
            };
            if (req.headers.authorization !== "Bearer run-token") {
              res.statusCode = 401;
              res.end(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: body.id,
                  error: { code: -32001, message: "unauthorized" },
                }),
              );
            } else if (body.params.name === "page_publish")
              reply({ status: "pending", handle: "h1", note: "Still waiting." });
            else if (body.params.name === "wait")
              reply(
                (waits += 1) < 2
                  ? { status: "pending", handle: "h1" }
                  : { status: "ok", output: { version: 3 } },
              );
            else if (body.params.name === "broken") reply({ message: "nope" }, true);
            else reply({ status: "ok", output: body.params.arguments });
          });
        }).listen(0, "127.0.0.1", () =>
          resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`),
        );
      });
    afterAll(() => void server?.close());

    it("sends the run's token, follows a pending handle with wait, and brackets the call with app tool events", async () => {
      const url = await listen();
      const fake = createFakeHarness();
      const mcp = { name: "polvo" as const, url, token: "run-token", tools: ["page_publish"] };

      fake.script(fakeScripts.approval("page_publish", { page: "launch" }, "Published."));
      const { events } = await collectRun(await fake.start(request({ mcp })));
      expect(seen.map((s) => s.body.params.name)).toEqual(["page_publish", "wait", "wait"]);
      expect(
        seen.every((s) => s.auth === "Bearer run-token" && s.body.method === "tools/call"),
      ).toBe(true);
      expect(seen[1]!.body.params.arguments).toEqual({ handle: "h1" });
      expect(fake.toolResults[0]).toMatchObject({
        name: "page_publish",
        httpStatus: 200,
        ok: true,
        waits: 2,
        payload: { status: "ok", output: { version: 3 } },
      });
      const tools = events.filter((e) => e.kind === "tool");
      expect(tools).toMatchObject([
        {
          phase: "start",
          origin: "app",
          name: "mcp__polvo__page_publish",
          input: { page: "launch" },
        },
        { phase: "end", origin: "app", name: "mcp__polvo__page_publish", ok: true },
      ]);
      expect(events.at(-1)).toMatchObject({ kind: "result", text: "Published." });

      // Without follow, the script sees the pending answer itself.
      fake.script([
        { callTool: { name: "page_publish", input: {}, follow: false } },
        ...fakeScripts.reply(),
      ]);
      await collectRun(await fake.start(request({ mcp })));
      expect(fake.toolResults[1]).toMatchObject({
        waits: 0,
        payload: { status: "pending", handle: "h1" },
      });

      // Any host tool is the same door.
      fake.script(fakeScripts.appTool("spawn", { agent: "agent-2", task: "Check the links" }));
      await collectRun(await fake.start(request({ mcp })));
      expect(seen.at(-1)!.body.params).toEqual({
        name: "spawn",
        arguments: { agent: "agent-2", task: "Check the links" },
      });
    });

    it("records a refused call, a tool error and a run without a proxy as failed tool calls", async () => {
      const url = await listen();
      const fake = createFakeHarness();
      fake.script([{ callTool: { name: "anything", input: {} } }, ...fakeScripts.reply()]);
      await collectRun(
        await fake.start(request({ mcp: { name: "polvo", url, token: "wrong", tools: [] } })),
      );
      fake.script([{ callTool: { name: "broken", input: {} } }, ...fakeScripts.reply()]);
      await collectRun(
        await fake.start(request({ mcp: { name: "polvo", url, token: "run-token", tools: [] } })),
      );
      fake.script([{ callTool: { name: "anything", input: {} } }, ...fakeScripts.reply()]);
      const { events } = await collectRun(await fake.start(request({ mcp: null })));
      expect(fake.toolResults.map((r) => [r.httpStatus, r.ok])).toEqual([
        [401, false],
        [200, false],
        [0, false],
      ]);
      expect(events.find((e) => e.kind === "tool" && e.phase === "end")).toMatchObject({
        ok: false,
      });
    });
  });
});

describe("harness conformance catches adapters that break the contract", () => {
  const failures = async (h: Harness, fixtures: HarnessFixtures = fakeFixtures) => {
    try {
      await runHarnessConformance(h, fixtures);
      return "";
    } catch (err) {
      return (err as ConformanceError).message;
    }
  };

  it("passes the fake outside a test runner", async () => {
    const { passed } = await runHarnessConformance(
      createFakeHarness({ defaultScript: byScenario() }),
      fakeFixtures,
    );
    expect(passed).toHaveLength(13);
  });

  it("a secret on argv, a leaked host env and files left behind", async () => {
    const fake = createFakeHarness({ defaultScript: byScenario() });
    const mcp = {
      name: "polvo" as const,
      url: "http://127.0.0.1:1",
      token: "t".repeat(64),
      tools: [],
    };
    const withMcp: HarnessFixtures = { inProcess: true, request: (s) => ({ ...fakeFixtures.request(s), mcp }) };
    const patched = (prepare: Harness["prepare"]): Harness =>
      Object.assign(Object.create(fake) as Harness, { prepare });

    const onArgv = patched(async (req) => {
      const p = await fake.prepare(req);
      return { ...p, argv: [...p.argv, "--token", req.mcp!.token] };
    });
    expect(await failures(onArgv, withMcp)).toMatch(/a secret appears in argv/);

    const inherits = patched(async (req) => {
      const p = await fake.prepare(req);
      return { ...p, env: { ...(process.env as Record<string, string>), ...p.env } };
    });
    expect(await failures(inherits, withMcp)).toMatch(/leaked the host's process.env/);

    const litters = patched(async (req) => {
      writeFileSync(join(req.runDir, "left-behind.json"), "{}");
      return fake.prepare(req);
    });
    expect(await failures(litters, withMcp)).toMatch(/cleanup left files in the run directory/);
  });

  it("cost events from a harness that declares none, and a probe that throws", async () => {
    const fake = createFakeHarness({ defaultScript: byScenario(), capabilities: { cost: "none" } });
    fake.probe = () => Promise.reject(new Error("spawn ENOENT"));
    const found = await failures(fake);
    expect(found).toMatch(/capabilities.cost is 'none' but cost events were emitted/);
    expect(found).toMatch(/probe answers without throwing.*spawn ENOENT/);
  });

  it("a result that is not last, a tool call that never ends, and a harness that ignores cancel", async () => {
    const fake = createFakeHarness({
      defaultScript: byScenario({
        reply: [
          ...fakeScripts.reply(),
          { emit: { kind: "text", messageId: "m2", text: "one more thing", delta: false } },
        ],
        tool: [
          {
            emit: {
              kind: "tool",
              callId: "t1",
              name: "Edit",
              phase: "start",
              origin: "harness",
              summary: "Edit",
            },
          },
          ...fakeScripts.reply(),
        ],
        hang: fakeScripts.reply(),
      }),
    });
    const found = await failures(fake);
    expect(found).toMatch(/result must be the last event/);
    expect(found).toMatch(/the tool scenario produced no tool call/);
    expect(found).toMatch(/the run ended before the idle timeout could fire/);
  });
});

describe("fake services", () => {
  const space = testSpace();
  const by = { userId: "owner-1", via: "app" as const };

  it("runs: threads resolve to their current segment, idempotency returns the first result, wait and cancel work", async () => {
    const fakes = createFakeServices();
    const runs = fakes.services.get(Runs);
    const sessions = fakes.services.get(Sessions);
    const origin = { kind: "owner" as const, userId: "owner-1" };

    const thread = await sessions.agentThread(space, "agent-1");
    expect(thread.segmentIndex).toBe(0);
    expect(await sessions.agentThread(space, "agent-1")).toEqual(thread); // one thread per agent
    expect((await sessions.agentThread(space, "agent-2")).threadId).not.toBe(thread.threadId);
    expect((await sessions.routineThread(space, "auto-1")).threadId).not.toBe(thread.threadId);
    expect(await sessions.thread(space, thread.threadId)).toEqual({
      threadId: thread.threadId,
      kind: "agent",
      agentId: "agent-1",
      archived: false,
      child: false,
    });
    const routine = await sessions.routineThread(space, "auto-1");
    expect(await sessions.thread(space, routine.threadId)).toMatchObject({
      kind: "routine",
      agentId: null,
    });
    const extra = fakes.sessions.addChat(space, { agentId: "agent-1", archived: true });
    expect(await sessions.thread(space, extra.threadId)).toMatchObject({
      archived: true,
      child: false,
    });
    expect(await sessions.thread(testSpace(), extra.threadId)).toBeNull(); // another space
    expect(await sessions.thread(space, "gone")).toBeNull();
    // The main agent: none until the test sets one, per space, and cleared again with null.
    expect(await sessions.mainAgent(space)).toBeNull();
    fakes.sessions.setMainAgent(space, "agent-1");
    expect(await sessions.mainAgent(space)).toEqual({ id: "agent-1" });
    expect(await sessions.mainAgent(testSpace())).toBeNull();
    fakes.sessions.setMainAgent(space, null);
    expect(await sessions.mainAgent(space)).toBeNull();

    const first = await runs.start(space, {
      agentId: "agent-1",
      prompt: "hi",
      origin,
      threadId: thread.threadId,
      idempotencyKey: "k1",
    });
    expect(first).toMatchObject({
      threadId: thread.threadId,
      sessionId: thread.sessionId,
      segmentIndex: 0,
    });
    expect(
      await runs.start(space, {
        agentId: "agent-1",
        prompt: "hi",
        origin,
        threadId: thread.threadId,
        idempotencyKey: "k1",
      }),
    ).toEqual(first);
    expect(fakes.runs.started).toHaveLength(1);
    expect(await runs.wait(space, first.runId, { timeoutMs: 10 })).toMatchObject({
      state: "succeeded",
      summary: "ok",
      threadId: thread.threadId,
    });

    // /new: the thread moves to a fresh segment and the next run lands there.
    const next = await sessions.startSegment(space, thread.threadId, { reason: "new" });
    expect(next).toMatchObject({ threadId: thread.threadId, segmentIndex: 1 });
    expect(next.sessionId).not.toBe(thread.sessionId);
    expect(
      await runs.start(space, {
        agentId: "agent-1",
        prompt: "again",
        origin,
        threadId: thread.threadId,
      }),
    ).toMatchObject({ sessionId: next.sessionId, segmentIndex: 1 });
    expect(
      fakes.sessions.segments.filter((s) => s.threadId === thread.threadId).map((s) => s.reason),
    ).toEqual([null, "new"]);
    const compacted = await sessions.startSegment(space, thread.threadId, {
      reason: "compact",
      summary: "So far.",
    });
    expect(fakes.sessions.current(thread.threadId)).toMatchObject({
      segmentIndex: 2,
      reason: "compact",
      summary: "So far.",
      sessionId: compacted.sessionId,
    });

    // A run outside any thread (a node's or a child's session).
    expect(await runs.start(space, { agentId: "agent-1", prompt: "x", origin })).toMatchObject({
      threadId: null,
      segmentIndex: null,
    });
    await expect(
      runs.start(space, { agentId: "a", prompt: "x", origin, threadId: "t", sessionId: "s" }),
    ).rejects.toThrow(/not both/);

    // Left running until the test finishes or cancels it.
    fakes.runs.respond(() => null);
    const slow = await runs.start(space, { agentId: "agent-1", prompt: "slow", origin });
    expect(await runs.wait(space, slow.runId, { timeoutMs: 20 })).toBeNull();
    const waiting = runs.wait(space, slow.runId, { timeoutMs: 2000 });
    fakes.runs.finish(slow.runId, { state: "failed", endReason: "error", summary: "broke" });
    expect(await waiting).toMatchObject({ state: "failed", endReason: "error" });
    const other = await runs.start(space, { agentId: "agent-1", prompt: "slow", origin });
    await runs.cancel(space, other.runId, "user");
    expect(fakes.runs.outcome(other.runId)).toMatchObject({
      state: "cancelled",
      endReason: "user",
    });
    const aborted = new AbortController();
    const third = await runs.start(space, { agentId: "agent-1", prompt: "slow", origin });
    const abortedWait = runs.wait(space, third.runId, { timeoutMs: 5000, signal: aborted.signal });
    aborted.abort();
    expect(await abortedWait).toBeNull();
  });

  it("approvals: the first decision wins, waiters wake, and an approval is consumed once", async () => {
    const fakes = createFakeServices();
    const { approvalId } = await fakes.approvals.request(space, {
      origin: { kind: "owner", userId: "o" },
      action: "Publish",
      summary: "v3",
      binding: { v: 3 },
      expiresInMs: 60_000,
    });
    expect(await fakes.approvals.wait(space, approvalId, { timeoutMs: 10 })).toBeNull();
    const waiting = fakes.approvals.wait(space, approvalId, { timeoutMs: 2000 });
    const [a, b] = await Promise.all([
      fakes.approvals.decide(space, approvalId, "approve", by),
      fakes.approvals.decide(space, approvalId, "deny", { userId: "owner-1", via: "channel" }),
    ]);
    expect(a.status).toBe("approved");
    expect(b).toMatchObject({ status: "approved", decidedVia: "app" }); // the late call gets the earlier result
    expect((await waiting)?.status).toBe("approved");
    expect(fakes.approvals.consume(approvalId)).toBe(true);
    expect(fakes.approvals.consume(approvalId)).toBe(false);
    expect((await fakes.approvals.get(space, approvalId)).consumedAt).toBeDefined();
    expect(fakes.approvals.settle(approvalId, "expired").status).toBe("approved"); // settled rows do not move
    await expect(fakes.approvals.get(space, "missing")).rejects.toThrow(/unknown approval/);
  });

  it("tools: walks grants, validation, budget, approval, execute and redaction", async () => {
    const fakes = createFakeServices();
    const { tool, posted } = createPostTool();
    fakes.tools.add(tool);
    fakes.tools.add(echoTool);
    fakes.redact.addSecret("hunter2-secret");
    const origin = { kind: "owner" as const, userId: "o" };
    const grants = { tools: ["sample_post", "sample_echo"], credentials: [] };
    const invoke = (
      call: Partial<Parameters<typeof fakes.tools.invoke>[1]> & { tool: string; input: unknown },
    ) => fakes.tools.invoke(space, { origin, grants, ...call });

    expect(await invoke({ tool: "nope", input: {} })).toMatchObject({
      status: "refused",
      reason: "unavailable",
    });
    expect(
      await invoke({
        tool: "sample_echo",
        input: { text: "x" },
        grants: { tools: [], credentials: [] },
      }),
    ).toMatchObject({ status: "refused", reason: "grant" });
    expect(await invoke({ tool: "sample_echo", input: { text: 5 } })).toMatchObject({
      status: "error",
    });
    expect(await invoke({ tool: "sample_echo", input: { text: "say hunter2-secret" } })).toEqual({
      status: "ok",
      output: { text: "SAY HUNTER2-SECRET" },
      text: '{"text":"SAY HUNTER2-SECRET"}',
      costMicrousd: 100,
    });
    fakes.redact.addSecret("SAY HUNTER2-SECRET");
    expect(
      await invoke({ tool: "sample_echo", input: { text: "say hunter2-secret" } }),
    ).toMatchObject({ output: { text: "[redacted]" } });

    fakes.tools.perCallCapMicrousd = 50; // echo estimates 100: over the per-call cap, so it asks
    const pricey = await invoke({ tool: "sample_echo", input: { text: "x" } });
    if (pricey.status !== "needs_approval") throw new Error("expected needs_approval");
    await fakes.approvals.decide(space, pricey.approvalId, "approve", by);
    // Without a confirm of its own, the tool runs on the approved input, not on a changed one.
    expect(
      await invoke({
        tool: "sample_echo",
        input: { text: "changed" },
        approvalId: pricey.approvalId,
      }),
    ).toMatchObject({ status: "ok", output: { text: "X" } });
    fakes.tools.perCallCapMicrousd = Number.POSITIVE_INFINITY;

    expect(
      await invoke({ tool: "sample_post", input: { place: "forbidden", text: "x" } }),
    ).toMatchObject({ status: "refused", reason: "blocked" });
    const asked = await invoke({ tool: "sample_post", input: { place: "#a", text: "hi" } });
    if (asked.status !== "needs_approval") throw new Error("expected needs_approval");
    expect(
      await invoke({
        tool: "sample_post",
        input: { place: "#a", text: "hi" },
        approvalId: asked.approvalId,
      }),
    ).toMatchObject({ status: "needs_approval" }); // still pending
    await fakes.approvals.decide(space, asked.approvalId, "approve", by);
    // Execute acts on the binding, not on the (changed) input.
    expect(
      await invoke({
        tool: "sample_post",
        input: { place: "#other", text: "changed" },
        approvalId: asked.approvalId,
      }),
    ).toMatchObject({ status: "ok", output: { id: "post-1" } });
    expect(posted).toEqual([{ place: "#a", text: "hi" }]);
    expect(
      await invoke({
        tool: "sample_post",
        input: { place: "#a", text: "hi" },
        approvalId: asked.approvalId,
      }),
    ).toMatchObject({
      status: "refused",
      reason: "denied",
      message: "That approval was already used.",
    });
    expect(fakes.tools.calls.length).toBe(12);
  });

  it("sessions, budget, audit, redaction and intake record what they were given", async () => {
    const fakes = createFakeServices({ events: undefined });
    const { messageId } = await fakes.sessions.post(space, "s1", {
      author: { kind: "system" },
      text: "hello",
      card: { kind: "automation_run", automationId: "a", automationRunId: "r" },
      idempotencyKey: "m1",
    });
    expect(
      await fakes.sessions.post(space, "s1", {
        author: { kind: "system" },
        text: "hello",
        idempotencyKey: "m1",
      }),
    ).toEqual({ messageId });
    expect(fakes.sessions.messages).toHaveLength(1);

    // A call session: made, ended once; an unknown call is refused.
    const call = await fakes.sessions.createCall(space, { agentId: "a1", userId: "o" });
    await fakes.sessions.endCall(space, call.sessionId);
    const ended = fakes.sessions.calls[0]!.endedAt;
    expect(ended).not.toBeNull();
    await fakes.sessions.endCall(space, call.sessionId);
    expect(fakes.sessions.calls).toEqual([
      { spaceId: space.id, sessionId: call.sessionId, agentId: "a1", userId: "o", endedAt: ended },
    ]);
    await expect(fakes.sessions.endCall(space, "nope")).rejects.toThrow(/unknown call/);

    expect(await fakes.budget.check(space, { estimateMicrousd: 10 })).toEqual({ ok: true });
    fakes.budget.refuse("agent_week", "2026-11-16T00:00:00Z");
    expect(await fakes.budget.check(space, { agentId: "a", estimateMicrousd: 10 })).toEqual({
      ok: false,
      cap: "agent_week",
      resetsAt: "2026-11-16T00:00:00Z",
    });
    await fakes.budget.record(space, { kind: "router", microusd: 300, estimated: false });
    expect(fakes.budget.recorded).toEqual([
      { spaceId: space.id, kind: "router", microusd: 300, estimated: false },
    ]);

    await fakes.audit.write(space, {
      actor: { kind: "owner", userId: "o" },
      action: "page.publish",
      target: "launch",
    });
    expect(fakes.audit.rows[0]).toMatchObject({ spaceId: space.id, action: "page.publish" });

    fakes.redact.addSecret("sk-live-abcdef");
    expect(fakes.redact.redact("token sk-live-abcdef here")).toBe("token [redacted] here");
    expect(
      fakes.redact.redactJson({
        "sk-live-abcdef": ["sk-live-abcdef", 1, null, { deep: "x sk-live-abcdef" }],
      }),
    ).toEqual({ "[redacted]": ["[redacted]", 1, null, { deep: "x [redacted]" }] });
    expect(
      [".env", "a/.env.local", "key.pem", "id_rsa", "src/env.ts"].map((p) =>
        fakes.redact.isSensitivePath(p),
      ),
    ).toEqual([true, true, true, true, false]);
  });

  it("emits the engine's kernel events when given a bus", async () => {
    const { createEventBus } = await import("../src/index.js");
    const bus = createEventBus(createMemoryLogger());
    const seen: string[] = [];
    bus.on("run.started", (e) => void seen.push(`started ${e.threadId}`));
    bus.on("run.finished", (e) => void seen.push(`finished ${e.state}`));
    bus.on("approval.requested", () => void seen.push("requested"));
    bus.on("approval.resolved", (e) => void seen.push(`resolved ${e.status}`));
    bus.on("thread.changed", () => void seen.push("thread"));
    const fakes = createFakeServices({ events: bus });
    const thread = await fakes.sessions.agentThread(space, "a1");
    await fakes.runs.start(space, {
      agentId: "a1",
      prompt: "x",
      origin: { kind: "owner", userId: "o" },
      threadId: thread.threadId,
    });
    const { approvalId } = await fakes.approvals.request(space, {
      origin: { kind: "owner", userId: "o" },
      action: "A",
      summary: "s",
      binding: 1,
      expiresInMs: 1000,
    });
    await fakes.approvals.decide(space, approvalId, "deny", by);
    await fakes.sessions.startSegment(space, thread.threadId, { reason: "clear" });
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([
      `started ${thread.threadId}`,
      "finished succeeded",
      "requested",
      "resolved denied",
      "thread",
    ]);
  });
});

describe("tool, channel and plugin conformance", () => {
  const { tool: postTool, posted } = createPostTool();
  registerConformance(
    toolConformance(echoTool, {
      input: { text: "hi" },
      invalidInput: { text: "" },
      pluginId: "sample",
    }),
    it,
  );
  registerConformance(
    toolConformance(postTool, {
      input: { place: "#a", text: "hi" },
      invalidInput: {},
      pluginId: "sample",
      changedInput: { place: "#elsewhere", text: "changed after approval" },
      effects: () => posted,
    }),
    it,
  );

  const fakes = createFakeServices();
  const space = testSpace();
  const { channel } = createSampleChannel();
  registerConformance(
    channelConformance(channel, {
      outbound: { placeId: "C1", text: "hello" },
      async inbound() {
        const base = {
          channelId: "sample",
          conversationKey: "C1:1.0",
          place: { id: "C1", kind: "channel" as const },
          text: "hi",
          receivedAt: new Date().toISOString(),
        };
        await fakes.intake.receive(space, {
          ...base,
          externalId: "C1:1.0",
          sender: { externalId: "U1", isOwner: true },
          isThreadReply: false,
        });
        await fakes.intake.receive(space, {
          ...base,
          externalId: "C1:1.1",
          sender: { externalId: "U2", isOwner: false },
          isThreadReply: true,
        });
        return fakes.intake.received.map((r) => r.msg);
      },
    }),
    it,
  );

  registerConformance(
    pluginConformance(createSamplePlugin().plugin, { secrets: { token: "sk-test-123456" } }),
    it,
  );

  it("catches a tool that returns the wrong shape, leaks a secret, or is misnamed", async () => {
    const leaky = {
      ...echoTool,
      name: "other_echo",
      execute: () => Promise.resolve({ output: { text: "sk-live-abcdef" }, costMicrousd: 0.5 }),
    };
    const wrong = {
      ...echoTool,
      execute: () => Promise.resolve({ output: { nope: true } as never }),
    };
    const errors = async (cases: ReturnType<typeof toolConformance>) => {
      try {
        await runConformance(cases);
        return "";
      } catch (err) {
        return (err as ConformanceError).message;
      }
    };
    const a = await errors(
      toolConformance(leaky, {
        input: { text: "hi" },
        pluginId: "sample",
        secrets: ["sk-live-abcdef"],
      }),
    );
    expect(a).toMatch(/the name must start with "sample_"/);
    expect(a).toMatch(/costMicrousd is 0.5/);
    expect(
      await errors(
        toolConformance(
          { ...leaky, execute: () => Promise.resolve({ output: { text: "sk-live-abcdef" } }) },
          { input: { text: "hi" }, secrets: ["sk-live-abcdef"] },
        ),
      ),
    ).toMatch(/a secret appears in the output/);
    expect(await errors(toolConformance(wrong, { input: { text: "hi" } }))).toMatch(
      /does not match the schema/,
    );
    expect(await errors(toolConformance(echoTool, { input: { text: 1 } }))).toMatch(
      /the fixture input was rejected/,
    );
  });

  it("catches an outward tool that acts on input changed after approval", async () => {
    const { tool, posted: sent } = createPostTool();
    const onInput = {
      ...tool,
      execute: (input: { place: string; text: string }) => {
        sent.push(input);
        return Promise.resolve({ output: { id: "post-x" } });
      },
    };
    const run = (t: typeof tool) =>
      runConformance(
        toolConformance(t, {
          input: { place: "#a", text: "hi" },
          changedInput: { place: "#a", text: "changed after approval" },
          effects: () => sent,
        }),
      );
    await expect(run(onInput as typeof tool)).rejects.toThrow(
      /acted on input changed after approval/,
    );
    const unbound = {
      ...tool,
      confirm: () => Promise.resolve({ action: "Post", summary: "Post", binding: {} }),
    };
    await expect(run(unbound as typeof tool)).rejects.toThrow(/binding does not capture the input/);
    await expect(run(tool)).resolves.toBeDefined();
  });

  it("catches a channel whose capabilities and methods disagree, and a plugin that under-declares", async () => {
    const { channel: c } = createSampleChannel();
    const noUpdate = { ...c, update: undefined };
    await expect(
      runConformance(channelConformance(noUpdate, { outbound: { placeId: "C1", text: "x" } })),
    ).rejects.toThrow(/update\(\) must exist exactly when capabilities.edit is true/);

    const { plugin } = createSamplePlugin();
    const lying = {
      ...plugin,
      manifest: { ...plugin.manifest, provides: ["tool_provider" as const, "ui" as const] },
    };
    await expect(runConformance(pluginConformance(lying))).rejects.toThrow(
      /provides 'harness' must match what enable registers/,
    );
  });

  it("catches a plugin that leaks a timer, reaches an undeclared service, or declares no uses (K11)", async () => {
    const timers: NodeJS.Timeout[] = [];
    const sloppy = definePlugin({
      manifest: {
        id: "sloppy",
        name: "Sloppy",
        version: "1.0.0",
        apiVersion: 1,
        summary: "Leaks.",
        description: "Leaks a timer on every enable and reads Runs without declaring it.",
        provides: [],
      },
      enable(ctx) {
        ctx.services.maybe(Runs);
        timers.push(setInterval(() => undefined, 60_000));
      },
    });
    let message = "";
    try {
      // The leak never settles, so the check always waits its whole settle time: keep it short.
      await runConformance(pluginConformance(sloppy, { leakSettleMs: 300 }));
    } catch (err) {
      message = (err as ConformanceError).message;
    } finally {
      timers.forEach(clearInterval);
    }
    expect(message).toMatch(/manifest.uses is required/);
    expect(message).toMatch(/undeclared services: runs/);
    expect(message).toMatch(/active resources grew/);
  }, 30_000);

  it("presses every button when the fixture opts in, and flags one that answers nothing", async () => {
    const mute = definePlugin({
      manifest: {
        id: "mute",
        name: "Mute",
        version: "1.0.0",
        apiVersion: 1,
        summary: "A button that says nothing.",
        description: "Its button answers with an empty message.",
        provides: ["ui"],
        uses: { services: [] },
        settings: { fields: [], actions: [{ id: "try", label: "Try it" }] },
      },
      action: () => Promise.resolve({ ok: true, message: "" }),
    });
    await expect(runConformance(pluginConformance(mute))).resolves.toBeTruthy();
    await expect(runConformance(pluginConformance(mute, { actions: true }))).rejects.toThrow(
      /an empty message tells the owner nothing/,
    );
  });
});

describe("fake launcher", () => {
  const spec = { label: "t", cwd: "/", env: { PATH: "/usr/bin:/bin" }, timeoutMs: 15_000 };

  it("records every call and answers from its handlers", async () => {
    const fake = createFakeLauncher({
      exec: (s) => (s.argv[0] === "/usr/bin/stat" ? { code: 1, stderr: "No such file or directory" } : undefined),
      sweep: () => false,
      reap: () => "stopped",
    });
    const as = { kind: "run" as const, runAs: { uid: 61001, gid: 61001 } };
    expect(await fake.exec({ ...spec, argv: ["/usr/bin/stat", "/x"], as })).toMatchObject({
      code: 1,
      stderr: "No such file or directory",
      timedOut: false,
      spawnError: null,
    });
    expect(await fake.sweep(as, { graceMs: 0 })).toBe(false);
    expect(await fake.reap({ label: "run:1", since: new Date(), graceMs: 0 })).toBe("stopped");
    expect(fake.calls.map((c) => c.kind)).toEqual(["exec", "sweep", "reap"]);
    expect(fake.execs()[0]!.as).toEqual(as);
  });

  it("passes what it does not answer through, as the current user, a run user's spec included", async () => {
    const fake = createFakeLauncher();
    const as = { kind: "run" as const, runAs: { uid: 61001, gid: 61001 } };
    const r = await fake.exec({ ...spec, argv: [process.execPath, "-e", "process.stdout.write(String(process.getuid?.() ?? ''))"], as });
    expect(r.code).toBe(0);
    expect(Buffer.from(r.stdout).toString()).toBe(String(process.getuid?.() ?? ""));
    const h = fake.spawn({ ...spec, argv: [process.execPath, "-e", "process.stdout.write('ok')"], as, folders: [] });
    let out = "";
    for await (const c of h.stdout) out += Buffer.from(c).toString();
    expect(out).toBe("ok");
    expect((await h.exit).code).toBe(0);
    // What the caller asked for is what was recorded: the run user, not the current one.
    expect(fake.spawns()[0]!.as).toEqual(as);
  });

  it("proves what a test says, and nothing by default", () => {
    const fake = createFakeLauncher({ capabilities: { isolation: { ok: true, reason: null } } });
    expect(fake.capabilities()).toMatchObject({ isolation: { ok: true }, computer: { ok: false } });
    fake.setCapabilities({ isolation: { ok: false, reason: "a wall failed" } });
    expect(fake.capabilities().isolation).toEqual({ ok: false, reason: "a wall failed" });
  });
});
