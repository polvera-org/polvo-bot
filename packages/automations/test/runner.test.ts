// The runner against a real database, the kernel's fake services and an injected clock.
import { MAIN_AGENT_REF } from "@polvo/base";
import { createAgent } from "@polvo/db";
import { defineNode, defineTool } from "@polvo/kernel";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  AutomationError,
  NO_MAIN_AGENT,
  OUTPUT_LIMIT_BYTES,
  PICKED_CHAT_OF_FORMER_MAIN,
  stepOfKey,
} from "../src/index.js";
import { PICKED_CHAT_GONE } from "../src/nodes/actions.js";
import { databaseAvailable, openTestDb, SKIP_MESSAGE, type TestDb } from "./support/db.js";
import { busyChat } from "./support/busy.js";
import { lookupTool, publishTool } from "./support/env.js";
import { chain, edge, graph, manual, node } from "./support/graphs.js";
import { detailOf, nodeOf, runNow, statuses } from "./support/run.js";
import { createWorld, type World } from "./support/world.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const lookup = (id: string, q = "octopus") =>
  node(id, "core.call_tool", { tool: "sample_lookup", input: { q } });
const say = (id: string, text: string) => node(id, "core.send_message", { text });

/** A paid tool: every call costs 0.40 USD. */
const paidTool = defineTool({
  name: "sample_paid",
  title: "Paid search",
  description: "A search that costs money.",
  input: z.strictObject({ q: z.string() }),
  output: z.strictObject({ ok: z.boolean() }),
  effect: "read",
  estimateCost: () => 400_000,
  execute: () => Promise.resolve({ output: { ok: true }, costMicrousd: 400_000 }),
});

/** A write tool: changes the space's own data, without asking. */
const saveTool = defineTool({
  name: "sample_save",
  title: "Save",
  description: "Saves a note in the space.",
  input: z.strictObject({ text: z.string() }),
  output: z.strictObject({ count: z.number() }),
  effect: "write",
  execute: () => Promise.resolve({ output: { count: 1 } }),
});

/** A step that answers whatever its config says, for limits no real step should hit. */
const oddNode = defineNode({
  type: "sample.odd",
  kind: "action",
  label: "Odd",
  description: "Answers in odd ways.",
  config: z.strictObject({ mode: z.enum(["big", "port", "slow", "throw", "secret"]) }),
  output: z.unknown(),
  policy: { retries: 0, backoffMs: 0, timeoutMs: 60, onFailure: "stop" },
  async run(ctx) {
    switch (ctx.config.mode) {
      case "big":
        return { status: "succeeded", output: { blob: "x".repeat(OUTPUT_LIMIT_BYTES + 10) } };
      case "port":
        return { status: "succeeded", output: {}, port: "sideways" };
      case "slow":
        await new Promise((resolve) => setTimeout(resolve, 400));
        return { status: "succeeded", output: {} };
      case "secret":
        return {
          status: "succeeded",
          output: { token: "hunter2-secret", note: "the key is hunter2-secret" },
        };
      default:
        throw new Error("boom: hunter2-secret leaked");
    }
  },
});

describe.skipIf(!available)("runner", () => {
  let db: TestDb;
  let w: World;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db.cleanup();
  });
  afterEach(async (ctx) => {
    if (ctx.task.result?.state === "fail") console.warn(w.log.text());
    await w.dispose();
  });
  const world = async () =>
    (w = await createWorld(db, { tools: [lookupTool, publishTool, paidTool, saveTool], nodes: [oddNode] }));
  const create = async (name: string, g: unknown, extra: Record<string, unknown> = {}) =>
    (await w.automations.create(w.space, { name, graph: g, ...extra })).automation.id;

  it("runs a line: results flow into later steps, one run card, links stored", async () => {
    await world();
    w.fakes.runs.respond(() => ({ summary: "Octopuses have three hearts.", costMicrousd: 1200 }));
    const id = await create(
      "Line",
      chain([
        manual(),
        node("find", "core.call_tool", { tool: "sample_lookup", input: { q: "{{trigger.text}}" } }),
        node("ask", "core.prompt_agent", {
          agentId: w.agentId,
          prompt: "Summarise {{find.output.items}} ({{nodes.find.output.count}})",
        }),
        say("tell", "{{ask.output.text}} / {{automation.name}}"),
      ]),
    );
    const d = await runNow(w.automations, w.space, id, "octopus");

    expect(d.run.status).toBe("succeeded");
    expect(statuses(d)).toEqual({
      trigger: "succeeded",
      find: "succeeded",
      ask: "succeeded",
      tell: "succeeded",
    });
    expect(nodeOf(d, "find").output).toEqual({ items: ["about octopus"], count: 1 });
    expect(nodeOf(d, "find").input).toEqual({ tool: "sample_lookup", input: { q: "octopus" } });

    // The agent got the filled-in prompt, started with this node's idempotency key.
    const started = w.fakes.runs.started[0]!;
    expect(started.input.prompt).toBe('Summarise ["about octopus"] (1)');
    expect(started.input.idempotencyKey).toBe(`${d.run.id}:ask:1`);
    // The key reads back as the step that started the run (the push notices find `notify` by it).
    expect(stepOfKey(started.input.idempotencyKey)).toEqual({ automationRunId: d.run.id, nodeId: "ask", attempt: 1 });
    expect(started.input.origin).toMatchObject({ kind: "automation", automationId: id });
    expect(nodeOf(d, "ask").sessionId).toBe(started.run.sessionId);
    expect(nodeOf(d, "ask").agentRunId).toBe(started.run.runId);
    expect(d.run.costMicrousd).toBe(1200);

    // One card for the run and the message of the last step, both in the routine's own thread.
    const thread = await w.fakes.sessions.routineThread(w.space, id);
    const posts = w.fakes.sessions.messages;
    expect(posts.map((m) => m.sessionId)).toEqual([thread.sessionId, thread.sessionId]);
    expect(posts[0]!.msg.card).toEqual({
      kind: "automation_run",
      automationId: id,
      automationRunId: d.run.id,
    });
    expect(posts[1]!.msg.text).toBe("Octopuses have three hearts. / Line");
    expect(d.run.cardMessageId).toBe(posts[0]!.messageId);
    expect(d.result).toEqual({ nodeId: "tell", output: { messageId: posts[1]!.messageId } });

    // Transitions, in order.
    const kinds = w.transitions
      .filter((t) => t.kind !== "node.executed")
      .map((t) => ("nodeId" in t ? `${t.kind}:${t.nodeId}` : t.kind));
    expect(kinds).toEqual([
      "run.started",
      "node.started:find",
      "node.settled:find",
      "node.started:ask",
      "node.settled:ask", // waiting on the agent
      "node.settled:ask",
      "node.started:tell",
      "node.settled:tell",
      "run.closed",
    ]);
  });

  it("parallel branches run together and a join waits for all of them", async () => {
    await world();
    w.fakes.runs.respond(() => null); // agents keep working until the test ends them
    const ask = (id: string) => node(id, "core.prompt_agent", { agentId: w.agentId, prompt: id });
    const id = await create(
      "Fan",
      graph(
        [
          manual(),
          ask("left"),
          ask("right"),
          say("join", "{{left.output.text}} + {{right.output.text}}"),
        ],
        [
          edge("trigger", "left"),
          edge("trigger", "right"),
          edge("left", "join"),
          edge("right", "join"),
        ],
      ),
    );
    const run = await w.automations.runNow(w.space, id, { userId: "owner" });
    await w.automations.idle();
    let d = await detailOf(w.automations, w.space, run.id);
    expect(statuses(d)).toMatchObject({ left: "waiting", right: "waiting", join: "pending" });
    expect(d.waitingOn.map((x) => x.nodeId).sort()).toEqual(["left", "right"]);

    // Both agents were started before either finished; which one first is not defined.
    expect(w.fakes.runs.started).toHaveLength(2);
    const agentRun = (prompt: string) =>
      w.fakes.runs.started.find((s) => s.input.prompt === prompt)!.run.runId;
    w.fakes.runs.finish(agentRun("left"), { summary: "L" });
    await w.automations.idle();
    d = await detailOf(w.automations, w.space, run.id);
    expect(statuses(d)).toMatchObject({ left: "succeeded", right: "waiting", join: "pending" });

    w.fakes.runs.finish(agentRun("right"), { summary: "R" });
    await w.automations.idle();
    d = await detailOf(w.automations, w.space, run.id);
    expect(d.run.status).toBe("succeeded");
    expect(w.fakes.sessions.messages.at(-1)!.msg.text).toBe("L + R");
  });

  it("a branch takes one path, skips the other, and a join after it still runs", async () => {
    await world();
    const id = await create(
      "Branch",
      graph(
        [
          manual(),
          lookup("find"),
          node("check", "core.branch", { left: "{{find.output.count}}", op: "gt", right: "0" }),
          say("yes", "found"),
          say("no", "nothing"),
          say("no_more", "still nothing"),
          say("after", "done"),
        ],
        [
          edge("trigger", "find"),
          edge("find", "check"),
          edge("check:true", "yes"),
          edge("check:false", "no"),
          edge("no", "no_more"),
          edge("yes", "after"),
          edge("no_more", "after"),
        ],
      ),
    );
    const d = await runNow(w.automations, w.space, id);
    expect(d.run.status).toBe("succeeded");
    expect(statuses(d)).toMatchObject({
      check: "succeeded",
      yes: "succeeded",
      no: "skipped",
      no_more: "skipped",
      after: "succeeded",
    });
    expect(nodeOf(d, "check").port).toBe("true");
    expect(nodeOf(d, "check").output).toEqual({ result: true });
  });

  /** The Work loop's shape: read a tool, branch on it, and only on `true` ask an agent. */
  const gated = (right: string) =>
    graph(
      [
        manual(),
        lookup("status"),
        node("go", "core.branch", { left: "{{status.output.count}}", op: "eq", right }),
        node("ask", "core.prompt_agent", { agentId: w.agentId, prompt: "Start the next issue." }),
      ],
      [edge("trigger", "status"), edge("status", "go"), edge("go:true", "ask")],
    );

  it("a run that only read tools and branched to nothing leaves no card in the thread: only its row", async () => {
    await world();
    const id = await create("Gate", gated("2"));
    const d = await runNow(w.automations, w.space, id);
    expect(d.run.status).toBe("succeeded");
    expect(statuses(d)).toMatchObject({ status: "succeeded", go: "succeeded", ask: "skipped" });
    expect(w.fakes.sessions.messages).toEqual([]);
    expect(d.run.cardMessageId).toBeNull();
    // Still in the routine's run history.
    expect((await w.automations.listRuns(w.space, id)).map((r) => r.id)).toContain(d.run.id);
  });

  it("a run that gets past the gate posts its card once, before the agent's step, as before", async () => {
    await world();
    w.fakes.runs.respond(() => ({ summary: "Started #12.", costMicrousd: 0 }));
    const id = await create("Gate open", gated("1"));
    const d = await runNow(w.automations, w.space, id);
    expect(d.run.status).toBe("succeeded");
    const thread = await w.fakes.sessions.routineThread(w.space, id);
    const cards = w.fakes.sessions.messages.filter((m) => m.msg.card);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.sessionId).toBe(thread.sessionId);
    expect(cards[0]!.msg.text).toBe("Gate open: run started");
    expect(cards[0]!.msg.card).toEqual({ kind: "automation_run", automationId: id, automationRunId: d.run.id });
    expect(d.run.cardMessageId).toBe(cards[0]!.messageId);
  });

  it("a run that wrote with a tool, then branched to nothing, gets its card: it changed something", async () => {
    await world();
    const id = await create(
      "Write then nothing",
      graph(
        [
          manual(),
          node("save", "core.call_tool", { tool: "sample_save", input: { text: "hello" } }),
          node("go", "core.branch", { left: "{{save.output.count}}", op: "eq", right: "2" }),
          node("ask", "core.prompt_agent", { agentId: w.agentId, prompt: "Never asked." }),
        ],
        [edge("trigger", "save"), edge("save", "go"), edge("go:true", "ask")],
      ),
    );
    const d = await runNow(w.automations, w.space, id);
    expect(d.run.status).toBe("succeeded");
    expect(statuses(d)).toMatchObject({ save: "succeeded", go: "succeeded", ask: "skipped" });
    const cards = w.fakes.sessions.messages.filter((m) => m.msg.card);
    expect(cards).toHaveLength(1);
    expect(d.run.cardMessageId).toBe(cards[0]!.messageId);
  });

  it("a run of read tools and branches that fails, or that ran every step, still gets its card", async () => {
    await world();
    w.fakes.tools.handle("sample_lookup", () => ({ status: "error", message: "the board is down" }));
    const failing = await create("Gate fails", gated("1"));
    const started = await w.automations.runNow(w.space, failing, { userId: "owner" });
    await w.automations.idle();
    // Retrying the read (two retries, 5 s apart) is not yet worth a message.
    expect(w.fakes.sessions.messages).toEqual([]);
    for (let i = 0; i < 2; i++) {
      w.clock.advance(5000);
      await w.automations.tick();
      await w.automations.idle();
    }
    const f = await detailOf(w.automations, w.space, started.id);
    expect(f.run.status).toBe("failed");
    expect(f.run.cardMessageId).not.toBeNull();

    w.fakes.tools.handle("sample_lookup", () => ({ status: "ok", output: { items: [], count: 0 }, text: "", costMicrousd: 0 }));
    const plain = await create("Read only", chain([manual(), lookup("find")]));
    const p = await runNow(w.automations, w.space, plain);
    expect(p.run.status).toBe("succeeded");
    expect(p.run.cardMessageId).not.toBeNull();
  });

  it("retries a failed step after its backoff, on the injected clock", async () => {
    await world();
    let calls = 0;
    w.fakes.tools.handle("sample_lookup", () =>
      ++calls < 3
        ? { status: "error", message: `upstream said no (${calls})` }
        : { status: "ok", output: { items: ["third time"], count: 1 }, text: "", costMicrousd: 0 },
    );
    // A read tool gets two retries by default; the backoff is 5 s.
    const id = await create(
      "Retry",
      chain([manual(), lookup("find"), say("tell", "{{find.output.items.0}}")]),
    );
    const run = await w.automations.runNow(w.space, id, { userId: "owner" });
    await w.automations.idle();
    let d = await detailOf(w.automations, w.space, run.id);
    expect(nodeOf(d, "find")).toMatchObject({
      status: "pending",
      attempt: 1,
      errorReason: "error",
    });
    expect(nodeOf(d, "find").error).toMatch(/upstream said no \(1\)/);
    expect(nodeOf(d, "find").nextAttemptAt?.toISOString()).toBe("2026-11-09T12:00:05.000Z");

    await w.automations.tick(); // not due yet
    await w.automations.idle();
    expect(calls).toBe(1);

    w.clock.advance(5000);
    await w.automations.tick();
    await w.automations.idle();
    expect(calls).toBe(2);
    w.clock.advance(4999);
    await w.automations.tick();
    await w.automations.idle();
    expect(calls).toBe(2);
    w.clock.advance(1);
    await w.automations.tick();
    await w.automations.idle();

    d = await detailOf(w.automations, w.space, run.id);
    expect(d.run.status).toBe("succeeded");
    expect(nodeOf(d, "find")).toMatchObject({ status: "succeeded", attempt: 3, error: null });
    // Each attempt had its own idempotency key.
    expect(w.fakes.tools.calls.map((c) => c.call.idempotencyKey)).toEqual(
      [1, 2, 3].map((n) => `${run.id}:find:${n}`),
    );
    expect(w.fakes.sessions.messages.at(-1)!.msg.text).toBe("third time");
  });

  it("stop ends the run and skips what has not started; the error is readable", async () => {
    await world();
    w.fakes.tools.handle("sample_lookup", () => ({
      status: "error",
      message: "The search service is down.",
    }));
    const id = await create(
      "Stop",
      chain([
        manual(),
        node(
          "find",
          "core.call_tool",
          { tool: "sample_lookup", input: { q: "x" } },
          { policy: { retries: 0 } },
        ),
        say("tell", "never"),
      ]),
    );
    const d = await runNow(w.automations, w.space, id);
    expect(d.run.status).toBe("failed");
    expect(statuses(d)).toMatchObject({ find: "failed", tell: "skipped" });
    expect(nodeOf(d, "find").error).toBe("The search service is down.");
    expect(d.result).toBeNull();
  });

  it("continue lets the rest proceed and the run ends partial", async () => {
    await world();
    w.fakes.tools.handle("sample_lookup", (call) =>
      (call.input as { q: string }).q === "bad"
        ? { status: "error", message: "No." }
        : { status: "ok", output: { items: ["fine"], count: 1 }, text: "", costMicrousd: 0 },
    );
    const soft = { policy: { retries: 0, onFailure: "continue" as const } };
    const id = await create(
      "Continue",
      graph(
        [
          manual(),
          node("bad", "core.call_tool", { tool: "sample_lookup", input: { q: "bad" } }, soft),
          lookup("good", "good"),
          say("after_bad", "x"),
          say("join", "{{good.output.items.0}}"),
        ],
        [
          edge("trigger", "bad"),
          edge("trigger", "good"),
          edge("bad", "after_bad"),
          edge("bad", "join"),
          edge("good", "join"),
        ],
      ),
    );
    const d = await runNow(w.automations, w.space, id);
    expect(d.run.status).toBe("partial");
    expect(statuses(d)).toMatchObject({
      bad: "failed",
      good: "succeeded",
      after_bad: "skipped",
      join: "succeeded",
    });
  });

  it("wait for approval: approved continues, denied fails with the reason", async () => {
    await world();
    const g = chain([
      manual(),
      node("ok", "core.wait_approval", { summary: "Send the {{trigger.text}} digest?" }),
      say("tell", "sent"),
    ]);
    const id = await create("Wait", g);

    const first = await w.automations.runNow(w.space, id, { userId: "owner", note: "weekly" });
    await w.automations.idle();
    let d = await detailOf(w.automations, w.space, first.id);
    expect(statuses(d)).toMatchObject({ ok: "waiting", tell: "pending" });
    const approval = w.fakes.approvals.pending()[0]!;
    expect(approval.summary).toBe("Send the weekly digest?");
    expect(d.waitingOn).toEqual([{ nodeId: "ok", kind: "approval", ref: approval.id }]);
    // Ticks while nothing is decided change nothing and ask nothing twice.
    await w.automations.tick();
    await w.automations.idle();
    expect(w.fakes.approvals.all()).toHaveLength(1);

    await w.fakes.approvals.decide(w.space, approval.id, "approve", {
      userId: "owner",
      via: "app",
    });
    await w.automations.idle();
    d = await detailOf(w.automations, w.space, first.id);
    expect(d.run.status).toBe("succeeded");
    expect(nodeOf(d, "ok").output).toMatchObject({ decidedBy: "owner" });

    const second = await w.automations.runNow(w.space, id, { userId: "owner" });
    await w.automations.idle();
    await w.fakes.approvals.decide(w.space, w.fakes.approvals.pending()[0]!.id, "deny", {
      userId: "owner",
      via: "app",
    });
    await w.automations.idle();
    d = await detailOf(w.automations, w.space, second.id);
    expect(d.run.status).toBe("failed");
    expect(nodeOf(d, "ok")).toMatchObject({ status: "failed", errorReason: "denied" });
    expect(statuses(d).tell).toBe("skipped");

    const third = await w.automations.runNow(w.space, id, { userId: "owner" });
    await w.automations.idle();
    w.fakes.approvals.settle(w.fakes.approvals.pending()[0]!.id, "expired");
    await w.automations.idle();
    d = await detailOf(w.automations, w.space, third.id);
    expect(nodeOf(d, "ok")).toMatchObject({ status: "failed", errorReason: "expired" });
  });

  it("an outward step asks for its own approval even after a wait-for-approval step", async () => {
    await world();
    const id = await create(
      "Outward",
      chain([
        manual(),
        node("ok", "core.wait_approval", { summary: "Go on?" }),
        node("publish", "core.call_tool", {
          tool: "sample_publish",
          input: { text: "Hello {{trigger.text}}" },
        }),
      ]),
    );
    const run = await w.automations.runNow(w.space, id, { userId: "owner", note: "world" });
    await w.automations.idle();
    const general = w.fakes.approvals.pending()[0]!;
    await w.fakes.approvals.decide(w.space, general.id, "approve", { userId: "owner", via: "app" });
    await w.automations.idle();

    let d = await detailOf(w.automations, w.space, run.id);
    expect(statuses(d)).toMatchObject({ ok: "succeeded", publish: "waiting" });
    const own = w.fakes.approvals.pending()[0]!;
    expect(own.id).not.toBe(general.id);
    expect(own.binding).toEqual({ text: "Hello world" });
    expect(w.fakes.tools.calls.filter((c) => c.outcome.status === "ok")).toHaveLength(0);

    await w.fakes.approvals.decide(w.space, own.id, "approve", { userId: "owner", via: "app" });
    await w.automations.idle();
    await w.automations.tick(); // a second look must not publish a second time
    await w.automations.idle();
    d = await detailOf(w.automations, w.space, run.id);
    expect(d.run.status).toBe("succeeded");
    expect(nodeOf(d, "publish").output).toEqual({ url: "https://example.invalid/11" });
    expect(w.fakes.tools.calls.filter((c) => c.outcome.status === "ok")).toHaveLength(1);
  });

  it("into a busy agent chat a step waits its turn, and gives up at its timeout having started nothing", async () => {
    await world();
    const chat = busyChat(w.fakes.runs);
    const brief = chain([
      manual(),
      node(
        "ask",
        "core.prompt_agent",
        { agentId: w.agentId, prompt: "Brief me.", thread: "agent" },
        { policy: { timeoutMs: 180_000 } },
      ),
      say("tell", "{{ask.output.text}}"),
    ]);
    const minute = async () => {
      w.clock.advance(60_000);
      await w.automations.tick();
      await w.automations.idle();
    };

    const id = await create("Brief", brief);
    const t0 = w.clock.now().getTime();
    let d = await runNow(w.automations, w.space, id);
    expect(nodeOf(d, "ask")).toMatchObject({ status: "waiting", attempt: 1 });
    expect(d.waitingOn).toEqual([
      { nodeId: "ask", kind: "until", ref: new Date(t0 + 60_000).toISOString() },
    ]);
    // Not due yet: a tick asks nothing.
    await w.automations.tick();
    await w.automations.idle();
    expect(chat.refused).toBe(1);
    await minute();
    d = await detailOf(w.automations, w.space, d.run.id);
    expect(nodeOf(d, "ask")).toMatchObject({ status: "waiting", attempt: 1 });
    expect(chat.refused).toBe(2);

    chat.free();
    await minute();
    d = await detailOf(w.automations, w.space, d.run.id);
    expect(d.run.status).toBe("succeeded");
    expect(nodeOf(d, "ask")).toMatchObject({ status: "succeeded", attempt: 1 });
    expect(nodeOf(d, "tell").status).toBe("succeeded");
    expect(w.fakes.runs.started.map((s) => s.input.idempotencyKey)).toEqual([
      `${d.run.id}:ask:1`,
    ]);

    // Busy for longer than the step's three minutes: it fails as a timeout, in words.
    chat.occupy();
    const late = await runNow(w.automations, w.space, id);
    for (let i = 0; i < 4; i++) await minute();
    d = await detailOf(w.automations, w.space, late.run.id);
    expect(d.run.status).toBe("failed");
    expect(nodeOf(d, "ask")).toMatchObject({ status: "failed", errorReason: "timeout" });
    expect(nodeOf(d, "ask").error).toMatch(/chat was busy.*time limit/i);
    expect(nodeOf(d, "tell").status).toBe("skipped");
    expect(w.fakes.runs.started).toHaveLength(1);
  });

  it("already running: a second run by hand is refused in words", async () => {
    await world();
    const id = await create(
      "Busy",
      chain([manual(), node("ok", "core.wait_approval", { summary: "Go?" })]),
    );
    await w.automations.runNow(w.space, id, { userId: "owner" });
    await w.automations.idle();
    const refused = await w.automations
      .runNow(w.space, id, { userId: "owner" })
      .catch((e: unknown) => e);
    expect(refused).toMatchObject({ code: "already_running" });
    expect((refused as Error).message).toMatch(/still running/i);
    expect(await w.automations.listRuns(w.space, id)).toHaveLength(1);
  });

  describe("a prompt step that asks the main agent (MAIN_AGENT_REF)", () => {
    const asksMain = () =>
      chain([
        manual(),
        node("ask", "core.prompt_agent", {
          agentId: MAIN_AGENT_REF,
          prompt: "Start the next issue.",
          thread: "agent",
        }),
      ]);

    it("asks the main agent when it runs, in its own chat; a new main agent is asked next, with no edit", async () => {
      await world();
      w.fakes.runs.respond(() => ({ summary: "Started.", costMicrousd: 0 }));
      // The engine answers `Sessions.mainAgent` from the space's settings; the fake from this.
      w.fakes.sessions.setMainAgent(w.space, w.agentId);
      const created = await w.automations.create(w.space, { name: "Loop", graph: asksMain() });
      expect(created.issues).toEqual([]);
      const id = created.automation.id;

      const first = await runNow(w.automations, w.space, id);
      expect(first.run.status).toBe("succeeded");
      const asked = w.fakes.runs.started[0]!.input;
      expect(asked.agentId).toBe(w.agentId);
      expect(asked.threadId).toBe((await w.fakes.sessions.agentThread(w.space, w.agentId)).threadId);

      const next = await createAgent(w.space, { name: "Ori", slug: "ori", harness: "fake" });
      w.fakes.sessions.setMainAgent(w.space, next.id);
      const second = await runNow(w.automations, w.space, id);
      expect(second.run.status).toBe("succeeded");
      expect(w.fakes.runs.started[1]!.input.agentId).toBe(next.id);
      expect(w.fakes.runs.started[1]!.input.threadId).toBe(
        (await w.fakes.sessions.agentThread(w.space, next.id)).threadId,
      );
      // The routine was not rewritten: it still holds the reference.
      const now = (await w.automations.get(w.space, id))!.automation.graph as {
        nodes: { id: string; config: Record<string, unknown> }[];
      };
      expect(now.nodes.find((n) => n.id === "ask")!.config.agentId).toBe(MAIN_AGENT_REF);
    });

    it("with no main agent the step fails, says where to choose one, and spends nothing", async () => {
      await world();
      // No main agent was set: the space has none.
      const id = await create("Loop", asksMain());
      const d = await runNow(w.automations, w.space, id);
      expect(d.run.status).toBe("failed");
      expect(nodeOf(d, "ask")).toMatchObject({ status: "failed", errorReason: "error" });
      expect(nodeOf(d, "ask").error).toBe(NO_MAIN_AGENT);
      expect(NO_MAIN_AGENT).toMatch(/no main agent.*Agents.*Make main agent/);
      expect(w.fakes.runs.started).toHaveLength(0);
      expect(w.fakes.budget.checks.filter((c) => c.agentId !== undefined)).toEqual([]);
    });

    it("a picked chat of the former main agent fails the step saying so, not that the chat is gone", async () => {
      await world();
      w.fakes.runs.respond(() => ({ summary: "Done.", costMicrousd: 0 }));
      w.fakes.sessions.setMainAgent(w.space, w.agentId);
      const picked = w.fakes.sessions.addChat(w.space, { agentId: w.agentId });
      const id = await create(
        "Loop",
        chain([
          manual(),
          node("ask", "core.prompt_agent", {
            agentId: MAIN_AGENT_REF,
            prompt: "Start the next issue.",
            thread: "chat",
            threadId: picked.threadId,
          }),
        ]),
      );
      const first = await runNow(w.automations, w.space, id);
      expect(first.run.status).toBe("succeeded");
      expect(w.fakes.runs.started[0]!.input.threadId).toBe(picked.threadId);

      // Another agent becomes the main agent: the picked chat still exists, but is not its.
      const next = await createAgent(w.space, { name: "Ori", slug: "ori", harness: "fake" });
      w.fakes.sessions.setMainAgent(w.space, next.id);
      const second = await runNow(w.automations, w.space, id);
      expect(second.run.status).toBe("failed");
      expect(nodeOf(second, "ask")).toMatchObject({ status: "failed", errorReason: "error" });
      expect(nodeOf(second, "ask").error).toBe(PICKED_CHAT_OF_FORMER_MAIN);
      expect(PICKED_CHAT_OF_FORMER_MAIN).not.toBe(PICKED_CHAT_GONE);
      // Never swapped for the new main agent's chat: nothing more was asked.
      expect(w.fakes.runs.started).toHaveLength(1);
    });
  });

  it("budget: an empty week refuses a run by hand and fails a step that would spend", async () => {
    await world();
    const id = await create(
      "Budget",
      chain([
        manual(),
        node("ok", "core.wait_approval", { summary: "Go?" }),
        node("ask", "core.prompt_agent", { agentId: w.agentId, prompt: "x" }),
      ]),
    );
    const run = await w.automations.runNow(w.space, id, { userId: "owner" });
    await w.automations.idle();

    w.fakes.budget.refuse("space_week", "2026-11-16T00:00:00.000Z");
    await w.fakes.approvals.decide(w.space, w.fakes.approvals.pending()[0]!.id, "approve", {
      userId: "owner",
      via: "app",
    });
    await w.automations.idle();
    const d = await detailOf(w.automations, w.space, run.id);
    expect(d.run.status).toBe("failed");
    expect(nodeOf(d, "ask")).toMatchObject({ status: "failed", errorReason: "budget" });
    expect(nodeOf(d, "ask").error).toMatch(
      /used its budget for the week.*2026-11-16.*Raise the limit/,
    );
    expect(w.fakes.runs.started).toHaveLength(0);

    const refused = await w.automations
      .runNow(w.space, id, { userId: "owner" })
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(AutomationError);
    expect(refused).toMatchObject({ code: "over_budget" });
  });

  it("the automation's own daily cap stops a paid step and the next firing", async () => {
    await world();
    const paid = (id: string) =>
      node(id, "core.call_tool", { tool: "sample_paid", input: { q: id } });
    // 0.50 USD a day; each call costs 0.40.
    const id = await create("Cap", chain([manual(), paid("one"), paid("two"), paid("three")]), {
      dailyCapMicrousd: 500_000,
    });
    const d = await runNow(w.automations, w.space, id);
    expect(statuses(d)).toMatchObject({ one: "succeeded", two: "succeeded", three: "failed" });
    expect(nodeOf(d, "three")).toMatchObject({ errorReason: "budget" });
    expect(nodeOf(d, "three").error).toMatch(/used its budget for today/);
    expect(d.run.costMicrousd).toBe(800_000);
    await expect(w.automations.runNow(w.space, id, { userId: "owner" })).rejects.toMatchObject({
      code: "over_budget",
    });

    await expect(w.automations.runNow(w.space, id, { userId: "owner" })).rejects.toThrow(
      /used its budget for today/,
    );
    // A later local day starts from zero. (Spending is dated by the database's own clock, so
    // the test's clock jumps past it.)
    w.clock.set("2031-01-01T12:00:00.000Z");
    const next = await runNow(w.automations, w.space, id);
    expect(next.run.status).toBe("succeeded");
  });

  it("cancel stops the run, the agent and what was waiting; a late result changes nothing", async () => {
    await world();
    w.fakes.runs.respond(() => null);
    const id = await create(
      "Cancel",
      graph(
        [
          manual(),
          node("ask", "core.prompt_agent", { agentId: w.agentId, prompt: "x" }),
          node("ok", "core.wait_approval", { summary: "?" }),
          say("tell", "{{ask.output.text}}"),
        ],
        [edge("trigger", "ask"), edge("trigger", "ok"), edge("ask", "tell"), edge("ok", "tell")],
      ),
    );
    const run = await w.automations.runNow(w.space, id, { userId: "owner" });
    await w.automations.idle();
    const cancelled = await w.automations.cancelRun(w.space, run.id, { userId: "owner" });
    await w.automations.idle();
    expect(cancelled.status).toBe("cancelled");
    const agentRun = w.fakes.runs.started[0]!.run.runId;
    expect(w.fakes.runs.cancelled).toEqual([{ runId: agentRun, reason: "user" }]);
    expect(w.fakes.approvals.pending()).toEqual([]);

    await w.automations.tick();
    await w.automations.idle();
    const d = await detailOf(w.automations, w.space, run.id);
    expect(d.run.status).toBe("cancelled");
    expect(statuses(d)).toMatchObject({ ask: "failed", ok: "failed", tell: "skipped" });
    expect(nodeOf(d, "ask")).toMatchObject({ errorReason: "cancelled" });
    await expect(
      w.automations.cancelRun(w.space, run.id, { userId: "owner" }),
    ).rejects.toMatchObject({ code: "wrong_state" });
    // It is free to run again.
    w.fakes.runs.respond(() => ({}));
    await expect(w.automations.runNow(w.space, id, { userId: "owner" })).resolves.toMatchObject({
      status: "queued",
    });
    await w.automations.idle();
  });

  it("retry from the failed step reuses what succeeded", async () => {
    await world();
    let down = true;
    const seen: string[] = [];
    w.fakes.tools.handle("sample_lookup", (call) => {
      const q = (call.input as { q: string }).q;
      seen.push(q);
      return q === "second" && down
        ? { status: "error", message: "Down for maintenance." }
        : { status: "ok", output: { items: [q], count: 1 }, text: "", costMicrousd: 0 };
    });
    const once = { policy: { retries: 0 } };
    const id = await create(
      "Again",
      chain([
        manual(),
        lookup("first", "first"),
        node("second", "core.call_tool", { tool: "sample_lookup", input: { q: "second" } }, once),
        say("tell", "{{first.output.items.0}} {{second.output.items.0}}"),
      ]),
    );
    const failed = await runNow(w.automations, w.space, id, "note");
    expect(failed.run.status).toBe("failed");
    await expect(
      w.automations.retryRun(w.space, failed.run.id, { userId: "owner" }),
    ).resolves.toBeDefined();
    await w.automations.idle();
    down = false;
    const again = await w.automations.retryRun(w.space, failed.run.id, { userId: "owner" });
    await w.automations.idle();
    const d = await detailOf(w.automations, w.space, again.id);
    expect(d.run).toMatchObject({ status: "succeeded", retryOf: failed.run.id });
    expect(d.run.triggerPayload).toMatchObject({ text: "note" });
    expect(seen).toEqual(["first", "second", "second", "second"]); // "first" ran once
    expect(nodeOf(d, "first").output).toEqual({ items: ["first"], count: 1 });
    expect(w.fakes.sessions.messages.at(-1)!.msg.text).toBe("first second");
    await expect(
      w.automations.retryRun(w.space, again.id, { userId: "owner" }),
    ).rejects.toMatchObject({ code: "wrong_state" });
  });

  it("limits: 64 KB results, unknown ports, timeouts, thrown errors and secrets", async () => {
    await world();
    w.fakes.redact.addSecret("hunter2-secret");
    const odd = async (mode: string) => {
      const id = await create(
        `Odd ${mode}`,
        chain([manual(), node("odd", "sample.odd", { mode }), say("tell", "after")]),
      );
      return runNow(w.automations, w.space, id);
    };
    const big = await odd("big");
    expect(nodeOf(big, "odd").error).toMatch(/returned 6[45] KB; a result holds at most 64 KB/);
    expect(nodeOf(big, "odd").output).toBeNull();
    expect(big.run.status).toBe("failed");

    expect(nodeOf(await odd("port"), "odd").error).toMatch(
      /path "sideways", which it does not have/,
    );

    const slow = await odd("slow");
    expect(nodeOf(slow, "odd")).toMatchObject({ status: "failed", errorReason: "timeout" });
    expect(nodeOf(slow, "odd").error).toMatch(/did not finish within 60 ms/);

    const thrown = await odd("throw");
    expect(nodeOf(thrown, "odd").error).toBe("boom: [redacted] leaked");

    const secret = await odd("secret");
    expect(nodeOf(secret, "odd").output).toEqual({
      token: "[redacted]",
      note: "the key is [redacted]",
    });
    expect(JSON.stringify(secret)).not.toContain("hunter2");
  });

  it("a reference with no value at run time fails that step in words", async () => {
    await world();
    const id = await create(
      "Missing",
      graph(
        [
          manual(),
          node("check", "core.branch", { left: "a", op: "eq", right: "b" }),
          lookup("find"),
          say("tell", "{{find.output.items.0}}"),
        ],
        [
          edge("trigger", "check"),
          edge("check:true", "find"),
          edge("check:false", "tell"),
          edge("find", "tell"),
        ],
      ),
    );
    const d = await runNow(w.automations, w.space, id);
    expect(statuses(d)).toMatchObject({ find: "skipped", tell: "failed" });
    expect(nodeOf(d, "tell").error).toMatch(/could not start/);
    expect(nodeOf(d, "tell").error).toMatch(/find.*was skipped in this run/);
    expect(d.run.status).toBe("failed");
  });

  it("an edit while a run is in flight does not change that run", async () => {
    await world();
    const id = await create(
      "Snapshot",
      chain([
        manual(),
        node("ok", "core.wait_approval", { summary: "?" }),
        say("tell", "old text"),
      ]),
    );
    const run = await w.automations.runNow(w.space, id, { userId: "owner" });
    await w.automations.idle();
    const edited = await w.automations.update(w.space, id, {
      graph: chain([
        manual(),
        node("ok", "core.wait_approval", { summary: "?" }),
        say("tell", "new text"),
      ]),
    });
    expect(edited.automation.version).toBe(2);
    await w.fakes.approvals.decide(w.space, w.fakes.approvals.pending()[0]!.id, "approve", {
      userId: "owner",
      via: "app",
    });
    await w.automations.idle();
    const d = await detailOf(w.automations, w.space, run.id);
    expect(d.run).toMatchObject({ status: "succeeded", automationVersion: 1 });
    expect(w.fakes.sessions.messages.at(-1)!.msg.text).toBe("old text");
  });
});
