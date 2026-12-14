// The core node types: the kernel's node conformance suite for each, then what each one does.
import { randomUUID } from "node:crypto";

import { CodedError, MAIN_AGENT_REF } from "@polvo/base";
import type { NodeType, WaitRef } from "@polvo/kernel";
import {
  createFakeServices,
  createMemoryLogger,
  createNodeRunContext,
  nodeConformance,
  registerConformance,
  testSpace,
} from "@polvo/kernel/testing";
import { describe, expect, it } from "vitest";

import {
  CORE_NODE_TYPES,
  createCoreNodes,
  createScheduleHub,
  evaluateBranch,
  extrasOf,
  localClock,
  type WorkReads,
} from "../src/index.js";
import { busyChat } from "./support/busy.js";
import { lookupOf, lookupTool, publishTool } from "./support/env.js";
import { createClock } from "./support/world.js";

const clock = createClock("2031-03-03T07:59:00.000Z");
const hub = createScheduleHub({ now: clock.now, log: createMemoryLogger() });
/** What the read steps read: set per test, asked with the space and the instant they passed. */
const reads = {
  runs: { started: 0, queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0, capped: 0, timedOut: 0, childrenStarted: 0 },
  working: { runsActive: 0, runsQueued: 0, agents: [] as string[], childrenWorking: 0, childrenStuck: 0 },
  waiting: 0,
  since: [] as Date[],
};
const fakeReads: WorkReads = {
  runsSince: (_space, since) => {
    reads.since.push(since);
    return Promise.resolve({ ...reads.runs });
  },
  agentsWorking: () => Promise.resolve({ ...reads.working }),
  waitingOnOwner: () => Promise.resolve(reads.waiting),
};
const nodes = new Map(
  createCoreNodes({ hub, now: clock.now, reads: fakeReads }).map((n) => [n.type, n as NodeType]),
);
const get = (type: string): NodeType => nodes.get(type)!;
const by = { userId: "owner", via: "app" as const };

describe("conformance", () => {
  it("there are exactly the ten core node types", () => {
    expect([...nodes.keys()].sort()).toEqual([...CORE_NODE_TYPES].sort());
    expect([...nodes.keys()].sort()).toEqual([
      "core.branch",
      "core.call_tool",
      "core.manual",
      "core.prompt_agent",
      "core.read_agent_runs",
      "core.read_agents_working",
      "core.read_waiting_on_owner",
      "core.schedule",
      "core.send_message",
      "core.wait_approval",
    ]);
  });

  const fakes = () => {
    const f = createFakeServices();
    f.tools.add(lookupTool);
    f.tools.add(publishTool);
    return f;
  };
  const approving = (f: ReturnType<typeof fakes>) => async (wait: WaitRef) => {
    if (wait.kind === "approval") await f.approvals.decide(testSpace(), wait.ref, "approve", by);
    if (wait.kind === "run") f.runs.finish(wait.ref, { summary: "done" });
  };

  registerConformance(
    nodeConformance(get("core.schedule"), {
      pluginId: "core",
      config: { at: "daily 08:00" },
      invalidConfig: { at: "whenever" },
      stimulate: async () => {
        clock.advance(24 * 3600_000);
        await hub.tick();
      },
    }),
    it,
  );
  registerConformance(
    nodeConformance(get("core.manual"), {
      pluginId: "core",
      config: {},
      invalidConfig: { at: "x" },
    }),
    it,
  );
  {
    const f = fakes();
    f.runs.respond(() => null);
    registerConformance(
      nodeConformance(get("core.prompt_agent"), {
        pluginId: "core",
        config: { agentId: randomUUID(), prompt: "Write the digest." },
        invalidConfig: { agentId: "", prompt: "x" },
        services: f.services,
        settle: approving(f),
      }),
      it,
    );
  }
  {
    // Into the owner's chat while it is busy: a wait on a time, then the run once it is free.
    const f = fakes();
    const chat = busyChat(f.runs);
    registerConformance(
      nodeConformance(get("core.prompt_agent"), {
        pluginId: "core",
        config: { agentId: randomUUID(), prompt: "Write the digest.", thread: "agent" },
        services: f.services,
        settle: async (wait) => {
          if (wait.kind === "until") chat.free();
          else await approving(f)(wait);
        },
      }).map((c) => ({ ...c, name: `${c.name} (busy chat)` })),
      it,
    );
  }
  {
    const f = fakes();
    registerConformance(
      nodeConformance(get("core.call_tool"), {
        pluginId: "core",
        config: { tool: "sample_lookup", input: { q: "octopus" } },
        invalidConfig: { input: {} },
        services: f.services,
      }),
      it,
    );
  }
  {
    const f = fakes();
    registerConformance(
      nodeConformance(get("core.call_tool"), {
        pluginId: "core",
        config: { tool: "sample_publish", input: { text: "hello" } },
        services: f.services,
        settle: approving(f),
      }).map((c) => ({ ...c, name: `${c.name} (outward tool)` })),
      it,
    );
  }
  registerConformance(
    nodeConformance(get("core.branch"), {
      pluginId: "core",
      config: { left: "3", op: "gt", right: "2" },
      invalidConfig: { left: "3", op: "about" },
    }),
    it,
  );
  {
    const f = fakes();
    registerConformance(
      nodeConformance(get("core.wait_approval"), {
        pluginId: "core",
        config: { summary: "Send it?" },
        invalidConfig: { summary: "" },
        services: f.services,
        settle: approving(f),
      }),
      it,
    );
  }
  registerConformance(
    nodeConformance(get("core.send_message"), {
      pluginId: "core",
      config: { text: "Good morning" },
      invalidConfig: { text: "" },
    }),
    it,
  );
  for (const type of ["core.read_agent_runs", "core.read_agents_working", "core.read_waiting_on_owner"])
    registerConformance(
      nodeConformance(get(type), { pluginId: "core", config: {}, invalidConfig: { tool: "x" } }),
      it,
    );
});

describe("the read steps (#643)", () => {
  const run = (type: string, space = testSpace()) =>
    get(type).run!(createNodeRunContext({}, { space }));

  it("Agent runs today counts from the space's local midnight and gives its date and hour", async () => {
    reads.runs = { ...reads.runs, started: 4, running: 1, succeeded: 2, failed: 1, childrenStarted: 3 };
    reads.since = [];
    clock.set("2031-03-03T07:59:00.000Z");
    // 07:59 UTC is 04:59 in Maceió (UTC-3), still 2031-03-03; its midnight is 03:00 UTC.
    const out = await run("core.read_agent_runs", testSpace({ timezone: "America/Maceio" }));
    expect(reads.since).toEqual([new Date("2031-03-03T03:00:00.000Z")]);
    expect(out).toMatchObject({
      status: "succeeded",
      output: { localDate: "2031-03-03", localHour: 4, started: 4, running: 1, failed: 1, childrenStarted: 3 },
      summary: "4 runs today, 3 children started.",
    });
  });

  it("Agents working now is idle only with no run going or queued and no child at work", async () => {
    reads.working = { runsActive: 0, runsQueued: 0, agents: [], childrenWorking: 0, childrenStuck: 2 };
    expect(await run("core.read_agents_working")).toMatchObject({
      status: "succeeded",
      output: { idle: true, childrenStuck: 2, agents: [] },
      summary: "Nobody is working.",
    });
    for (const busy of [{ runsActive: 1 }, { runsQueued: 1 }, { childrenWorking: 1 }]) {
      reads.working = { runsActive: 0, runsQueued: 0, agents: ["Ori"], childrenWorking: 0, childrenStuck: 0, ...busy };
      expect(await run("core.read_agents_working")).toMatchObject({ output: { idle: false, agents: ["Ori"] } });
    }
    reads.working = { runsActive: 2, runsQueued: 1, agents: ["Ori"], childrenWorking: 1, childrenStuck: 0 };
    expect(await run("core.read_agents_working")).toMatchObject({
      summary: "2 runs going, 1 run waiting for a slot, 1 child working.",
    });
  });

  it("Waiting on you counts what waits on the owner", async () => {
    reads.waiting = 1;
    expect(await run("core.read_waiting_on_owner")).toMatchObject({
      status: "succeeded",
      output: { count: 1 },
      summary: "1 thing waits on you.",
    });
  });

  it("they cost nothing, are safe to repeat, retry twice and sit with the logic steps", () => {
    for (const type of ["core.read_agent_runs", "core.read_agents_working", "core.read_waiting_on_owner"]) {
      const x = extrasOf(get(type));
      expect([x.paid?.({}, lookupOf()), x.repeatable?.({}, lookupOf()), x.category]).toEqual([false, true, "logic"]);
      expect(x.policyFor?.({}, lookupOf())).toEqual({ retries: 2 });
    }
  });

  it("localClock reads the wall clock of the time zone, across midnight", () => {
    const at = new Date("2031-03-04T02:30:00.000Z");
    expect(localClock(at, "UTC")).toEqual({ localDate: "2031-03-04", localHour: 2 });
    expect(localClock(at, "America/Maceio")).toEqual({ localDate: "2031-03-03", localHour: 23 });
    expect(localClock(at, "Asia/Tokyo")).toEqual({ localDate: "2031-03-04", localHour: 11 });
  });
});

describe("core.branch", () => {
  it.each([
    ["a", "eq", "a", true],
    [" a ", "eq", "a", true],
    ["a", "ne", "a", false],
    ["Hello World", "contains", "world", true],
    ["10", "gt", "9", true],
    ["10", "lt", "9", false],
    ["2.5", "gt", "2", true],
    ["", "empty", undefined, true],
    ["[]", "empty", undefined, true],
    ["null", "empty", undefined, true],
    ["{}", "not_empty", undefined, false],
    ["x", "not_empty", undefined, true],
  ] as const)("%j %s %j is %s", (left, op, right, result) => {
    expect(evaluateBranch(left, op, right)).toEqual({ result });
  });

  it("explains what it cannot compare", () => {
    expect(evaluateBranch("many", "gt", "3")).toEqual({
      error: '"many" is not a number, so it cannot be compared with gt.',
    });
    expect(evaluateBranch("3", "lt", "")).toMatchObject({
      error: expect.stringMatching(/not a number/) as string,
    });
  });

  it("answers on the port of its result", async () => {
    const run = (config: unknown) => get("core.branch").run!(createNodeRunContext(config));
    expect(await run({ left: "1", op: "eq", right: "1" })).toMatchObject({
      status: "succeeded",
      port: "true",
      output: { result: true },
    });
    expect(await run({ left: "1", op: "eq", right: "2" })).toMatchObject({
      status: "succeeded",
      port: "false",
      output: { result: false },
    });
    expect(await run({ left: "x", op: "gt", right: "2" })).toMatchObject({
      status: "failed",
      reason: "error",
    });
  });
});

describe("core.call_tool", () => {
  const tool = get("core.call_tool");
  const env = lookupOf({ tools: [lookupTool, publishTool] });

  it("grants exactly the chosen tool and passes the node's idempotency key", async () => {
    const f = createFakeServices();
    f.tools.add(lookupTool);
    const ctx = createNodeRunContext(
      { tool: "sample_lookup", input: { q: "x" } },
      { services: f.services },
    );
    expect(await tool.run!(ctx)).toMatchObject({
      status: "succeeded",
      output: { items: ["about x"], count: 1 },
    });
    expect(f.tools.calls[0]!.call).toMatchObject({
      tool: "sample_lookup",
      grants: { tools: ["sample_lookup"], credentials: "plugin_slots" },
      idempotencyKey: ctx.idempotencyKey,
      origin: { kind: "automation", automationRunId: ctx.automationRunId, nodeId: ctx.nodeId },
    });
  });

  it("an outward tool waits for its own approval, runs once, and a denial fails with the reason", async () => {
    const f = createFakeServices();
    f.tools.add(publishTool);
    const ctx = createNodeRunContext(
      { tool: "sample_publish", input: { text: "hello" } },
      { services: f.services },
    );
    const first = await tool.run!(ctx);
    expect(first.status).toBe("waiting");
    const wait = (first as { wait: WaitRef }).wait;
    expect(await tool.resume!(ctx, wait)).toMatchObject({ status: "waiting", wait });
    await f.approvals.decide(ctx.space, wait.ref, "approve", by);
    expect(await tool.resume!(ctx, wait)).toMatchObject({
      status: "succeeded",
      output: { url: "https://example.invalid/5" },
    });
    // Looked at again after a crash: the same key answers with the first result.
    expect(await tool.resume!(ctx, wait)).toMatchObject({ status: "succeeded" });
    expect(f.approvals.all()).toHaveLength(1);

    const other = createNodeRunContext(
      { tool: "sample_publish", input: { text: "no" } },
      { services: f.services },
    );
    const asked = (await tool.run!(other)) as { wait: WaitRef };
    await f.approvals.decide(other.space, asked.wait.ref, "deny", by);
    expect(await tool.resume!(other, asked.wait)).toMatchObject({
      status: "failed",
      reason: "denied",
    });
  });

  it("a tool that is gone fails in words", async () => {
    const f = createFakeServices();
    const gone = await tool.run!(
      createNodeRunContext({ tool: "sample_lookup", input: { q: "x" } }, { services: f.services }),
    );
    expect(gone).toMatchObject({ status: "failed" });
    expect((gone as { error: string }).error).toMatch(/sample_lookup/);
  });

  it("knows its plugin, its retries, whether it costs and what it answers, from the chosen tool", () => {
    const extras = extrasOf(tool);
    expect(extras.requires?.({ tool: "sample_lookup" }, env)).toEqual(["sample"]);
    expect(extras.policyFor?.({ tool: "sample_lookup" }, env)).toEqual({ retries: 2 });
    expect(extras.policyFor?.({ tool: "sample_publish" }, env)).toEqual({ retries: 0 });
    expect(extras.repeatable?.({ tool: "sample_lookup" }, env)).toBe(true);
    expect(extras.repeatable?.({ tool: "sample_publish" }, env)).toBe(false);
    expect(extras.paid?.({ tool: "sample_lookup" }, env)).toBe(false);
    expect(extras.outputFor?.({ tool: "sample_lookup" }, env)).toBe(lookupTool.output);
    expect(extras.check?.({ tool: "nope_tool" }, env)?.[0]?.message).toMatch(/nope_tool/);
  });
});

describe("core.prompt_agent", () => {
  const agent = get("core.prompt_agent");
  const config = { agentId: randomUUID(), prompt: "Write." };

  it("starts the run once per key and reports what it cost", async () => {
    const f = createFakeServices();
    f.runs.respond(() => null);
    const ctx = createNodeRunContext(config, { services: f.services });
    const first = (await agent.run!(ctx)) as {
      status: string;
      wait: WaitRef;
      sessionId: string;
      runId: string;
    };
    expect(first).toMatchObject({ status: "waiting", wait: { kind: "run" } });
    expect(first.runId).toBe(first.wait.ref);
    await agent.run!(ctx); // the same attempt again, as after a crash
    expect(f.runs.started).toHaveLength(1);
    expect(f.runs.started[0]!.input).toMatchObject({
      title: "Test automation",
      origin: { kind: "automation" },
    });
    expect(f.runs.started[0]!.input.threadId).toBeUndefined();

    expect(await agent.resume!(ctx, first.wait)).toMatchObject({ status: "waiting" });
    f.runs.finish(first.wait.ref, { summary: "The digest.", costMicrousd: 4200 });
    expect(await agent.resume!(ctx, first.wait)).toMatchObject({
      status: "succeeded",
      costMicrousd: 4200,
      output: {
        text: "The digest.",
        state: "succeeded",
        runId: first.runId,
        sessionId: first.sessionId,
        costMicrousd: 4200,
      },
    });
  });

  it("with thread: agent, the run goes to the owner's thread with that agent", async () => {
    const f = createFakeServices();
    const ctx = createNodeRunContext({ ...config, thread: "agent" }, { services: f.services });
    await agent.run!(ctx);
    const thread = await f.sessions.agentThread(ctx.space, config.agentId);
    expect(f.runs.started[0]!.input.threadId).toBe(thread.threadId);
  });

  describe("with thread: agent, into a busy chat", () => {
    const inChat = { ...config, thread: "agent" as const };
    const minute = 60_000;
    const iso = (ms: number) => new Date(ms).toISOString();

    it("waits its turn, asks again each minute, and starts one run under the step's key", async () => {
      const f = createFakeServices();
      f.runs.respond(() => null);
      const chat = busyChat(f.runs);
      const ctx = createNodeRunContext(inChat, { services: f.services });
      const t0 = clock.now().getTime();

      const first = await agent.run!(ctx);
      expect(first).toEqual({
        status: "waiting",
        wait: { kind: "until", ref: iso(t0 + minute) },
        summary: "Waiting for the chat to be free.",
      });
      expect(f.runs.started).toHaveLength(0);

      clock.advance(minute);
      const second = await agent.resume!(ctx, (first as { wait: WaitRef }).wait);
      expect(second).toMatchObject({
        status: "waiting",
        wait: { kind: "until", ref: iso(t0 + 2 * minute) },
      });
      expect(chat.refused).toBe(2);

      chat.free();
      clock.advance(minute);
      const third = (await agent.resume!(ctx, (second as { wait: WaitRef }).wait)) as {
        status: string;
        wait: WaitRef;
        runId: string;
        sessionId: string;
      };
      expect(third).toMatchObject({ status: "waiting", wait: { kind: "run" } });
      expect(third.runId).toBe(third.wait.ref);
      expect(f.runs.started).toHaveLength(1);
      const thread = await f.sessions.agentThread(ctx.space, config.agentId);
      expect(f.runs.started[0]!.input).toMatchObject({
        idempotencyKey: ctx.idempotencyKey,
        threadId: thread.threadId,
      });

      f.runs.finish(third.runId, { summary: "Brief." });
      expect(await agent.resume!(ctx, third.wait)).toMatchObject({
        status: "succeeded",
        output: { text: "Brief.", runId: third.runId },
      });
    });

    it("never waits past the step's deadline: the last check is at it, then it fails as a timeout", async () => {
      const f = createFakeServices();
      busyChat(f.runs);
      const t0 = clock.now().getTime();
      const deadline = new Date(t0 + 90_000);
      const ctx = createNodeRunContext(inChat, { services: f.services, deadline });

      const first = (await agent.run!(ctx)) as { wait: WaitRef };
      expect(first.wait).toEqual({ kind: "until", ref: iso(t0 + minute) });
      clock.advance(minute);
      const second = (await agent.resume!(ctx, first.wait)) as { wait: WaitRef };
      expect(second.wait).toEqual({ kind: "until", ref: deadline.toISOString() });

      clock.advance(30_000);
      const last = (await agent.resume!(ctx, second.wait)) as {
        status: string;
        reason: string;
        error: string;
      };
      expect(last).toMatchObject({ status: "failed", reason: "timeout" });
      expect(last.error).toMatch(/chat was busy.*time limit/i);
      expect(f.runs.started).toHaveLength(0);
    });

    it("a chat that frees up at the deadline still gets the run", async () => {
      const f = createFakeServices();
      f.runs.respond(() => null);
      const chat = busyChat(f.runs);
      const t0 = clock.now().getTime();
      const ctx = createNodeRunContext(inChat, {
        services: f.services,
        deadline: new Date(t0 + minute),
      });
      const first = (await agent.run!(ctx)) as { wait: WaitRef };
      chat.free();
      clock.advance(minute);
      expect(await agent.resume!(ctx, first.wait)).toMatchObject({
        status: "waiting",
        wait: { kind: "run" },
      });
    });

    it("a run that already ended by the time it started is answered at once", async () => {
      const f = createFakeServices(); // every run succeeds at once
      const chat = busyChat(f.runs);
      const ctx = createNodeRunContext(inChat, { services: f.services });
      const first = (await agent.run!(ctx)) as { wait: WaitRef };
      chat.free();
      clock.advance(minute);
      expect(await agent.resume!(ctx, first.wait)).toMatchObject({
        status: "succeeded",
        output: { text: "ok" },
      });
    });

    it("the budget is checked again before it asks: gone meanwhile, it fails and starts nothing", async () => {
      const f = createFakeServices();
      const chat = busyChat(f.runs);
      const ctx = createNodeRunContext(inChat, { services: f.services });
      const first = (await agent.run!(ctx)) as { wait: WaitRef };
      chat.free();
      f.budget.refuse("agent_week");
      clock.advance(minute);
      expect(await agent.resume!(ctx, first.wait)).toMatchObject({
        status: "failed",
        reason: "budget",
      });
      expect(f.runs.started).toHaveLength(0);
    });

    it("only busy is waited on: another refusal still fails the step", async () => {
      const f = createFakeServices();
      f.runs.start = () =>
        Promise.reject(new CodedError("agent_unavailable", "This chat's agent is paused."));
      const ctx = createNodeRunContext(inChat, { services: f.services });
      await expect(agent.run!(ctx)).rejects.toThrow("paused");
    });

    it("a separate conversation is never waited for", async () => {
      const f = createFakeServices();
      busyChat(f.runs);
      const ctx = createNodeRunContext(config, { services: f.services });
      await expect(agent.run!(ctx)).rejects.toMatchObject({ code: "busy" });
      const own = createNodeRunContext({ ...config, thread: "separate" as const }, {
        services: f.services,
      });
      await expect(agent.run!(own)).rejects.toMatchObject({ code: "busy" });
      expect(
        await agent.resume!(own, { kind: "until", ref: clock.now().toISOString() }),
      ).toMatchObject({ status: "failed" });
    });
  });

  describe("with thread: chat, into a chat the owner picked", () => {
    const GONE = "The chat this step posts in is gone. Pick another chat in the step.";
    const minute = 60_000;
    const inPicked = (threadId: string) => ({ ...config, thread: "chat" as const, threadId });

    it("posts its turn in that chat, not the main one, and answers with the run", async () => {
      const f = createFakeServices();
      f.runs.respond(() => null);
      const space = testSpace();
      const main = await f.sessions.agentThread(space, config.agentId);
      const picked = f.sessions.addChat(space, { agentId: config.agentId });
      const ctx = createNodeRunContext(inPicked(picked.threadId), {
        services: f.services,
        space,
      });
      const first = (await agent.run!(ctx)) as { status: string; wait: WaitRef; sessionId: string };
      expect(first).toMatchObject({ status: "waiting", wait: { kind: "run" } });
      expect(first.sessionId).toBe(picked.sessionId);
      expect(f.runs.started).toHaveLength(1);
      expect(f.runs.started[0]!.input).toMatchObject({
        threadId: picked.threadId,
        idempotencyKey: ctx.idempotencyKey,
      });
      expect(f.runs.started[0]!.input.threadId).not.toBe(main.threadId);
      // The chat's own workspace and branch: a workspace on the step is not passed.
      expect(f.runs.started[0]!.input).not.toHaveProperty("workspaceId");
      f.runs.finish(first.wait.ref, { summary: "Round done." });
      expect(await agent.resume!(ctx, first.wait)).toMatchObject({
        status: "succeeded",
        output: { text: "Round done." },
      });
    });

    it("waits while the chat is busy and asks again", async () => {
      const f = createFakeServices();
      f.runs.respond(() => null);
      const chat = busyChat(f.runs);
      const space = testSpace();
      const picked = f.sessions.addChat(space, { agentId: config.agentId });
      const ctx = createNodeRunContext(inPicked(picked.threadId), {
        services: f.services,
        space,
      });
      const first = (await agent.run!(ctx)) as { status: string; wait: WaitRef };
      expect(first).toMatchObject({ status: "waiting", wait: { kind: "until" } });
      expect(f.runs.started).toHaveLength(0);
      chat.free();
      clock.advance(minute);
      expect(await agent.resume!(ctx, first.wait)).toMatchObject({
        status: "waiting",
        wait: { kind: "run" },
      });
      expect(f.runs.started[0]!.input.threadId).toBe(picked.threadId);
    });

    const gone: [string, (f: ReturnType<typeof createFakeServices>, id: string) => void][] = [
      ["deleted", (f, id) => void f.sessions.threadFacts.delete(id)],
      ["archived", (f, id) => void (f.sessions.threadFacts.get(id)!.archived = true)],
      ["now another agent's", (f, id) => void (f.sessions.threadFacts.get(id)!.agentId = "other")],
      ["a child chat", (f, id) => void (f.sessions.threadFacts.get(id)!.child = true)],
    ];
    it.each(gone)(
      "a chat that is %s fails the step, starts nothing and never falls back to the main chat",
      async (_what, change) => {
        const f = createFakeServices();
        const space = testSpace();
        const picked = f.sessions.addChat(space, { agentId: config.agentId });
        change(f, picked.threadId);
        const ctx = createNodeRunContext(inPicked(picked.threadId), {
          services: f.services,
          space,
        });
        expect(await agent.run!(ctx)).toEqual({ status: "failed", error: GONE, reason: "error" });
        expect(f.runs.started).toHaveLength(0);
      },
    );

    it("a routine's thread, or a chat of another space, is not a chat to post in", async () => {
      const f = createFakeServices();
      const space = testSpace();
      const routine = await f.sessions.routineThread(space, randomUUID());
      const elsewhere = f.sessions.addChat(testSpace(), { agentId: config.agentId });
      for (const threadId of [routine.threadId, elsewhere.threadId]) {
        const ctx = createNodeRunContext(inPicked(threadId), { services: f.services, space });
        expect(await agent.run!(ctx)).toMatchObject({ status: "failed", error: GONE });
      }
      expect(f.runs.started).toHaveLength(0);
    });

    it("a chat archived while the step waited for it fails at the next try", async () => {
      const f = createFakeServices();
      busyChat(f.runs);
      const space = testSpace();
      const picked = f.sessions.addChat(space, { agentId: config.agentId });
      const ctx = createNodeRunContext(inPicked(picked.threadId), {
        services: f.services,
        space,
      });
      const first = (await agent.run!(ctx)) as { wait: WaitRef };
      f.sessions.threadFacts.get(picked.threadId)!.archived = true;
      clock.advance(minute);
      expect(await agent.resume!(ctx, first.wait)).toMatchObject({
        status: "failed",
        error: GONE,
      });
    });

    it("without a chat it fails, and the save check names the field", async () => {
      const f = createFakeServices();
      const ctx = createNodeRunContext({ ...config, thread: "chat" }, { services: f.services });
      expect(await agent.run!(ctx)).toMatchObject({
        status: "failed",
        error: "Pick the chat this step posts in.",
      });
      expect(f.runs.started).toHaveLength(0);

      const env = lookupOf({ agents: [config.agentId], workspaces: [] });
      const check = (c: Record<string, unknown>) => extrasOf(agent).check!(c, env);
      expect(check({ ...config, thread: "chat" })).toEqual([
        { field: "threadId", message: "Pick the chat this step posts in." },
      ]);
      expect(check({ ...config, thread: "chat", threadId: "" })[0]).toMatchObject({
        field: "threadId",
      });
      expect(check({ ...config, thread: "chat", threadId: randomUUID() })).toEqual([]);
      // A chat left over from an earlier choice does not matter for the other options.
      expect(check({ ...config, thread: "agent", threadId: randomUUID() })).toEqual([]);
    });
  });

  describe("asking the main agent by reference (MAIN_AGENT_REF)", () => {
    const asksMain = { ...config, agentId: MAIN_AGENT_REF };
    const FORMER =
      "The chat this step posts in belongs to your former main agent. Pick a chat of your main agent's in the step.";

    it("asks the agent Sessions names as the main agent, read on every try", async () => {
      const f = createFakeServices();
      const space = testSpace();
      const first = randomUUID();
      f.sessions.setMainAgent(space, first);
      const ctx = createNodeRunContext({ ...asksMain, thread: "agent" as const }, {
        services: f.services,
        space,
      });
      await agent.run!(ctx);
      expect(f.runs.started[0]!.input).toMatchObject({
        agentId: first,
        threadId: (await f.sessions.agentThread(space, first)).threadId,
      });
      expect(f.budget.checks.at(-1)).toMatchObject({ agentId: first });

      const next = randomUUID();
      f.sessions.setMainAgent(space, next);
      const again = createNodeRunContext({ ...asksMain, thread: "agent" as const }, {
        services: f.services,
        space,
        idempotencyKey: "another-try",
      });
      await agent.run!(again);
      expect(f.runs.started[1]!.input.agentId).toBe(next);
    });

    it("with no main agent it fails, says where to make one, checks no budget and starts nothing", async () => {
      const f = createFakeServices();
      const ctx = createNodeRunContext(asksMain, { services: f.services });
      expect(await agent.run!(ctx)).toEqual({
        status: "failed",
        error:
          "This space has no main agent, so nothing was asked. Open an agent in Agents and choose Make main agent.",
        reason: "error",
      });
      expect(f.budget.checks).toEqual([]);
      expect(f.runs.started).toHaveLength(0);
    });

    it("a picked chat of the former main agent fails saying so, and never falls back", async () => {
      const f = createFakeServices();
      const space = testSpace();
      const former = randomUUID();
      const picked = f.sessions.addChat(space, { agentId: former });
      f.sessions.setMainAgent(space, randomUUID());
      const ctx = createNodeRunContext(
        { ...asksMain, thread: "chat" as const, threadId: picked.threadId },
        { services: f.services, space },
      );
      expect(await agent.run!(ctx)).toEqual({ status: "failed", error: FORMER, reason: "error" });
      // Archived, it is gone, whoever it belonged to.
      f.sessions.threadFacts.get(picked.threadId)!.archived = true;
      expect(await agent.run!(ctx)).toMatchObject({
        status: "failed",
        error: "The chat this step posts in is gone. Pick another chat in the step.",
      });
      expect(f.runs.started).toHaveLength(0);
    });
  });

  it.each([
    [
      { state: "failed", endReason: "error", summary: "No repo access." },
      "error",
      /failed.*No repo access/s,
    ],
    [{ state: "capped", endReason: "cap" }, "budget", /limit|budget/i],
    [{ state: "timed_out", endReason: "timeout" }, "timeout", /out of time/],
    [{ state: "failed", endReason: "restart" }, "error", /app restarted.*Retry the run/],
  ] as const)(
    "an agent run that ends %j fails the step (%s) and still reports its cost",
    async (outcome, reason, text) => {
      const f = createFakeServices();
      f.runs.respond(() => ({ ...outcome, costMicrousd: 900 }));
      const ctx = createNodeRunContext(config, { services: f.services });
      const started = (await agent.run!(ctx)) as { wait: WaitRef };
      const result = (await agent.resume!(ctx, started.wait)) as {
        status: string;
        error: string;
        reason: string;
        costMicrousd?: number;
      };
      expect(result).toMatchObject({ status: "failed", reason, costMicrousd: 900 });
      expect(result.error).toMatch(text);
    },
  );

  it("over budget it starts nothing", async () => {
    const f = createFakeServices();
    f.budget.refuse("agent_week");
    const result = await agent.run!(createNodeRunContext(config, { services: f.services }));
    expect(result).toMatchObject({ status: "failed", reason: "budget" });
    expect(f.runs.started).toHaveLength(0);
  });

  it("checks that the agent and the workspace exist", () => {
    const env = lookupOf({ agents: [config.agentId], workspaces: [] });
    const check = (c: Record<string, unknown>, e: typeof env) => extrasOf(agent).check!(c, e);
    expect(check(config, env)).toEqual([]);
    expect(check({ ...config, agentId: randomUUID() }, env)[0]).toMatchObject({ field: "agentId" });
    expect(check({ ...config, workspaceId: randomUUID() }, env)[0]).toMatchObject({
      field: "workspaceId",
    });
    expect(check({ ...config, agentId: "{{trigger.agent}}" }, env)).toEqual([]);
    // The main agent is read when the step runs: the reference is never "no longer exists".
    expect(check({ ...config, agentId: MAIN_AGENT_REF }, env)).toEqual([]);
  });
});

describe("core.wait_approval and core.send_message", () => {
  it("the approval is bound to the run, the step and the attempt, and expires on time", async () => {
    const f = createFakeServices();
    const ctx = createNodeRunContext(
      { summary: "Send it?", timeoutHours: 2 },
      { services: f.services },
    );
    const asked = (await get("core.wait_approval").run!(ctx)) as { wait: WaitRef };
    const approval = f.approvals.all()[0]!;
    expect(approval).toMatchObject({
      summary: "Send it?",
      binding: { automationRunId: ctx.automationRunId, nodeId: ctx.nodeId, attempt: 1 },
      origin: { kind: "automation" },
    });
    const ttl = new Date(approval.expiresAt).getTime() - new Date(approval.createdAt).getTime();
    expect(Math.abs(ttl - 2 * 3600_000)).toBeLessThan(5000);
    f.approvals.settle(asked.wait.ref, "cancelled");
    expect(await get("core.wait_approval").resume!(ctx, asked.wait)).toMatchObject({
      status: "failed",
    });
  });

  it("a message goes to the routine's thread by default, once per run and step", async () => {
    const f = createFakeServices();
    const send = get("core.send_message");
    const ctx = createNodeRunContext({ text: "hello" }, { services: f.services });
    const first = await send.run!(ctx);
    const second = await send.run!({
      ...ctx,
      attempt: 2,
      idempotencyKey: `${ctx.automationRunId}:${ctx.nodeId}:2`,
    });
    expect(second).toEqual(first);
    expect(f.sessions.messages).toHaveLength(1);
    const thread = await f.sessions.routineThread(ctx.space, ctx.automation.id);
    expect(f.sessions.messages[0]).toMatchObject({
      sessionId: thread.sessionId,
      msg: { text: "hello", author: { kind: "automation", automationId: ctx.automation.id } },
    });
    const elsewhere = randomUUID();
    await send.run!(
      createNodeRunContext({ text: "there", sessionId: elsewhere }, { services: f.services }),
    );
    expect(f.sessions.messages[1]!.sessionId).toBe(elsewhere);
  });
});
