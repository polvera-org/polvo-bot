// Restarts. The process "dies" by `runner.kill()`: from that instant it writes nothing and
// starts nothing, while work already in flight may still land its side effect, exactly as a
// real crash between a side effect and its row update. A new instance over the same database
// is the app after the restart.
import { defineNode, defineTool, type ToolDef } from "@polvo/kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import type { Automations, Transition } from "../src/index.js";
import { busyChat } from "./support/busy.js";
import { databaseAvailable, openTestDb, SKIP_MESSAGE, type TestDb } from "./support/db.js";
import { chain, edge, graph, manual, node } from "./support/graphs.js";
import { detailOf, nodeOf, statuses } from "./support/run.js";
import { createWorld, type World } from "./support/world.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

/** Every real execution of a tool, by the idempotency key it ran under. */
const effects: string[] = [];

const readTool = (name: string): ToolDef =>
  defineTool({
    name,
    title: name,
    description: "Reads something.",
    input: z.strictObject({ q: z.string() }),
    output: z.strictObject({ items: z.array(z.string()), count: z.number() }),
    effect: "read",
    execute: (input, ctx) => {
      effects.push(ctx.idempotencyKey);
      return Promise.resolve({ output: { items: [input.q], count: 1 } });
    },
  });

const publish = defineTool({
  name: "sample_publish",
  title: "Publish",
  description: "Publishes a text.",
  input: z.strictObject({ text: z.string() }),
  output: z.strictObject({ url: z.string() }),
  effect: "outward",
  confirm: (input) =>
    Promise.resolve({ action: "Publish", summary: input.text, binding: { text: input.text } }),
  execute: (_input, ctx) => {
    effects.push(ctx.idempotencyKey);
    return Promise.resolve({ output: { url: "https://example.invalid/page" } });
  },
});

/** A tool that changes something: not repeated unasked. */
const save = defineTool({
  name: "sample_save",
  title: "Save",
  description: "Writes something.",
  input: z.strictObject({ q: z.string() }),
  output: z.strictObject({ saved: z.boolean() }),
  effect: "write",
  execute: (_input, ctx) => {
    effects.push(ctx.idempotencyKey);
    return Promise.resolve({ output: { saved: true } });
  },
});

const tools = [
  readTool("sample_find"),
  readTool("sample_left"),
  readTool("sample_right"),
  publish,
  save,
];
const by = { userId: "owner", via: "app" as const };
// Asking the owner, starting an agent and an outward action are not repeated unasked: without a
// retry setting, the instant between starting such a step and recording what it waits for is
// the one place where a restart fails the run (see the next test). One retry covers it.
const once = { policy: { retries: 1 } };

describe.skipIf(!available)("recovery", () => {
  let db: TestDb;
  let w: World;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await w?.dispose();
    await db.cleanup();
  });

  /** Approves what is asked, lets time pass and ticks, until the run ends or the instance dies. */
  async function drive(a: Automations, runId: string, rounds = 14, stepMs = 5000): Promise<void> {
    for (let i = 0; i < rounds; i++) {
      await a.idle();
      if (!a.runner.alive) return;
      for (const p of w.fakes.approvals.pending())
        await w.fakes.approvals.decide(w.space, p.id, "approve", by);
      await a.idle();
      if (!a.runner.alive) return;
      if ((await detailOf(a, w.space, runId)).run.finishedAt) return;
      w.clock.advance(stepMs); // the default backoff, or a busy chat's minute
      await a.tick();
    }
  }

  it("killed between every pair of transitions, the run still completes, and exactly once", async () => {
    w = await createWorld(db, { tools, open: false });
    const ask = node(
      "ask",
      "core.prompt_agent",
      { agentId: w.agentId, prompt: "Write about {{left.output.items.0}}" },
      once,
    );
    const g = graph(
      [
        manual(),
        node("find", "core.call_tool", { tool: "sample_find", input: { q: "{{trigger.text}}" } }),
        node("left", "core.call_tool", {
          tool: "sample_left",
          input: { q: "{{find.output.items.0}} L" },
        }),
        node("right", "core.call_tool", {
          tool: "sample_right",
          input: { q: "{{find.output.items.0}} R" },
        }),
        node("check", "core.branch", { left: "{{left.output.count}}", op: "gt", right: "0" }),
        node("never", "core.send_message", { text: "not this way" }),
        node("ok", "core.wait_approval", { summary: "Publish {{right.output.items.0}}?" }, once),
        ask,
        node(
          "publish",
          "core.call_tool",
          { tool: "sample_publish", input: { text: "{{ask.output.text}}" } },
          once,
        ),
        node("tell", "core.send_message", { text: "Published at {{publish.output.url}}" }),
      ],
      [
        edge("trigger", "find"),
        edge("find", "left"),
        edge("find", "right"),
        edge("left", "check"),
        edge("right", "check"),
        edge("check:true", "ok"),
        edge("check:false", "never"),
        edge("ok", "ask"),
        edge("ask", "publish"),
        edge("publish", "tell"),
      ],
    );

    // The reference: one run nobody kills, to learn how many transitions there are.
    const first = await w.restart();
    const automationId = (await first.create(w.space, { name: "Kill me", graph: g })).automation.id;
    const reference = await first.runNow(w.space, automationId, {
      userId: "owner",
      note: "octopus",
    });
    await drive(first, reference.id);
    const referenceDetail = await detailOf(first, w.space, reference.id);
    expect(referenceDetail.run.status).toBe("succeeded");
    const expected = statuses(referenceDetail);
    expect(expected).toMatchObject({ never: "skipped", tell: "succeeded" });
    const total = w.transitions.filter((t) => t.runId === reference.id).length;
    expect(total).toBeGreaterThan(25);
    await first.stop();

    const killedIn = new Set<string>();
    for (let k = 0; k <= total; k++) {
      const label = `kill after transition ${k} of ${total}`;
      let seen = 0;
      const before: Transition[] = [];
      const victim: Automations = await w.restart({
        onTransition: (t) => {
          before.push(t);
          if (++seen === k) victim.runner.kill();
        },
      });
      const run = await victim.runNow(w.space, automationId, { userId: "owner", note: "octopus" });
      if (k === 0) victim.runner.kill(); // dies before it did anything with the run
      await drive(victim, run.id);
      expect(victim.runner.alive, label).toBe(false); // every kill point is reached
      victim.runner.kill();
      await victim.idle(); // work in flight lands its side effect, unrecorded
      await victim.stop();
      const inFlight = (await detailOf(victim, w.space, run.id)).nodes
        .filter((n) => n.status === "running")
        .map((n) => n.nodeId);
      for (const id of inFlight) killedIn.add(id);
      if (before.at(-1)) killedIn.add(`after:${before.at(-1)!.kind}`);

      // The app comes back.
      const next = await w.restart();
      await drive(next, run.id);
      const d = await detailOf(next, w.space, run.id);

      // It completed: same end state as a run nobody killed.
      expect(
        d.run.status,
        `${label}: ${JSON.stringify(d.nodes.map((n) => [n.nodeId, n.status, n.error]))}`,
      ).toBe("succeeded");
      expect(statuses(d), label).toEqual(expected);

      // Exactly once: one close, one success per step, no attempt started twice.
      const mine = w.transitions.filter((t) => t.runId === run.id);
      expect(
        mine.filter((t) => t.kind === "run.closed"),
        label,
      ).toHaveLength(1);
      const starts = mine.flatMap((t) =>
        t.kind === "node.started" ? [`${t.nodeId}:${t.attempt}`] : [],
      );
      expect(new Set(starts).size, label).toBe(starts.length);
      for (const id of Object.keys(expected).filter(
        (x) => expected[x] === "succeeded" && x !== "trigger",
      )) {
        const settled = mine.filter(
          (t) => t.kind === "node.settled" && t.nodeId === id && t.status === "succeeded",
        );
        // (A result stored in the instant of dying is in the database but was not announced.)
        expect(settled.length, `${label}: ${id}`).toBeLessThanOrEqual(1);
        expect(nodeOf(d, id).status, `${label}: ${id}`).toBe("succeeded");
        // Only a step that was running when the app died gets another attempt.
        expect(nodeOf(d, id).attempt, `${label}: ${id}`).toBe(inFlight.includes(id) ? 2 : 1);
      }

      // Side effects. A step that was not in flight ran once. One that was in flight ran at
      // most twice (at-least-once, architecture 9.3), each time under its own key.
      const ran = (id: string) => effects.filter((key) => key.startsWith(`${run.id}:${id}:`));
      for (const id of ["find", "left", "right"]) {
        expect(new Set(ran(id)).size, label).toBe(ran(id).length);
        expect(ran(id).length, `${label}: ${id}`).toBeGreaterThanOrEqual(1);
        expect(ran(id).length, `${label}: ${id}`).toBeLessThanOrEqual(
          inFlight.includes(id) ? 2 : 1,
        );
      }
      // The outward action needs the owner's approval of that exact attempt and that approval
      // is used once: it happened exactly once wherever the app died.
      expect(ran("publish"), label).toHaveLength(1);
      // One run card and one closing message whatever happened: both are keyed by the run, not
      // by the attempt, so a second try finds the first.
      const posts = w.fakes.sessions.messages.filter((m) =>
        m.msg.idempotencyKey?.startsWith(`${run.id}:`),
      );
      expect(
        posts.filter((m) => m.msg.card),
        label,
      ).toHaveLength(1);
      expect(
        posts.filter((m) => m.msg.idempotencyKey === `${run.id}:tell`),
        label,
      ).toHaveLength(1);
      const agentRuns = w.fakes.runs.started.filter((s) =>
        s.input.idempotencyKey?.startsWith(`${run.id}:ask:`),
      );
      expect(agentRuns.length, label).toBeLessThanOrEqual(inFlight.includes("ask") ? 2 : 1);
      expect(agentRuns.length, label).toBeGreaterThanOrEqual(1);

      // And it stays finished: more ticks move nothing and repeat nothing.
      const [moves, done] = [w.transitions.length, effects.length];
      w.clock.advance(60_000);
      await next.tick();
      await next.idle();
      expect([w.transitions.length, effects.length], label).toEqual([moves, done]);
      await next.stop();
    }
    // The kill points covered every kind of moment, including mid-step for every kind of step.
    for (const id of ["find", "left", "right", "ok", "ask", "publish", "tell"])
      expect(killedIn, id).toContain(id);
    for (const kind of [
      "run.started",
      "node.started",
      "node.executed",
      "node.settled",
      "node.skipped",
    ])
      expect(killedIn).toContain(`after:${kind}`);
  }, 180_000);

  it("killed at every point while it waits for a busy agent chat, it resumes and starts exactly one agent run", async () => {
    w = await createWorld(db, { tools, open: false });
    // Each new key is refused twice, then goes through: the same story whatever the kill point.
    busyChat(w.fakes.runs, { firstRefusals: 2 });
    const g = chain([
      manual(),
      node(
        "ask",
        "core.prompt_agent",
        { agentId: w.agentId, prompt: "Morning brief.", thread: "agent" },
        // The retry covers a kill while `run` itself is in flight (see the first test).
        { policy: { retries: 1, timeoutMs: 3_600_000 } },
      ),
      node("tell", "core.send_message", { text: "Brief: {{ask.output.text}}" }),
    ]);
    const minutes = (a: Automations, runId: string) => drive(a, runId, 10, 61_000);

    const first = await w.restart();
    const automationId = (await first.create(w.space, { name: "Brief", graph: g })).automation.id;
    const reference = await first.runNow(w.space, automationId, { userId: "owner" });
    await minutes(first, reference.id);
    const referenceDetail = await detailOf(first, w.space, reference.id);
    expect(referenceDetail.run.status).toBe("succeeded");
    const expected = statuses(referenceDetail);
    const total = w.transitions.filter((t) => t.runId === reference.id).length;
    // Two refusals answered, so the wait was settled and resumed more than once.
    expect(
      w.transitions.filter(
        (t) => t.runId === reference.id && t.kind === "node.executed" && t.phase === "resume",
      ).length,
    ).toBeGreaterThanOrEqual(2);
    await first.stop();

    const killedIn = new Set<string>();
    for (let k = 0; k <= total; k++) {
      const label = `kill after transition ${k} of ${total}`;
      let seen = 0;
      const before: Transition[] = [];
      const victim: Automations = await w.restart({
        onTransition: (t) => {
          before.push(t);
          if (++seen === k) victim.runner.kill();
        },
      });
      const run = await victim.runNow(w.space, automationId, { userId: "owner" });
      if (k === 0) victim.runner.kill();
      await minutes(victim, run.id);
      expect(victim.runner.alive, label).toBe(false);
      victim.runner.kill();
      await victim.idle();
      await victim.stop();
      const dead = await detailOf(victim, w.space, run.id);
      if (nodeOf(dead, "ask").status === "waiting") killedIn.add("ask:waiting");
      const last = before.at(-1);
      if (last) killedIn.add(`after:${last.kind}${"phase" in last ? `:${last.phase}` : ""}`);

      const next = await w.restart();
      await minutes(next, run.id);
      const d = await detailOf(next, w.space, run.id);
      expect(
        d.run.status,
        `${label}: ${JSON.stringify(d.nodes.map((n) => [n.nodeId, n.status, n.error]))}`,
      ).toBe("succeeded");
      expect(statuses(d), label).toEqual(expected);

      // Exactly one agent run, whatever happened: no refusal started one, and a start after the
      // restart under the same key finds the run that was already there.
      const agentRuns = w.fakes.runs.started.filter((s) =>
        s.input.idempotencyKey?.startsWith(`${run.id}:ask:`),
      );
      expect(agentRuns, label).toHaveLength(1);
      expect(
        w.fakes.sessions.messages.filter((m) => m.msg.idempotencyKey === `${run.id}:tell`),
        label,
      ).toHaveLength(1);
      const mine = w.transitions.filter((t) => t.runId === run.id);
      expect(mine.filter((t) => t.kind === "run.closed"), label).toHaveLength(1);
      await next.stop();
    }
    // The kill points covered the wait itself and a resume between its answer and its record.
    expect(killedIn).toContain("ask:waiting");
    expect(killedIn).toContain("after:node.executed:resume");
  }, 180_000);

  it("with no retries, a step that was running at the restart fails in words; Retry finishes the job", async () => {
    w = await createWorld(db, { tools, open: false });
    const victim: Automations = await w.restart({
      onTransition: (t) => {
        if (t.kind === "node.executed" && t.nodeId === "save") victim.runner.kill();
      },
    });
    const id = (
      await victim.create(w.space, {
        name: "No retries",
        graph: chain([
          manual(),
          node("find", "core.call_tool", { tool: "sample_find", input: { q: "x" } }),
          node("save", "core.call_tool", {
            tool: "sample_save",
            input: { q: "{{find.output.items.0}}" },
          }),
          node("last", "core.send_message", { text: "after" }),
        ]),
      })
    ).automation.id;
    const run = await victim.runNow(w.space, id, { userId: "owner" });
    await victim.idle();
    await victim.stop();
    expect(statuses(await detailOf(victim, w.space, run.id))).toMatchObject({
      find: "succeeded",
      save: "running",
    });
    expect(effects.filter((key) => key.startsWith(`${run.id}:save:`))).toHaveLength(1); // it did happen

    const next = await w.restart();
    await next.idle();
    const d = await detailOf(next, w.space, run.id);
    expect(d.run.status).toBe("failed");
    expect(nodeOf(d, "save")).toMatchObject({
      status: "failed",
      errorReason: "restart",
      attempt: 1,
    });
    expect(nodeOf(d, "save").error).toBe(
      "The app stopped while this step was running, so it is not known whether it finished.",
    );
    expect(statuses(d).last).toBe("skipped");

    const before = effects.length;
    const again = await next.retryRun(w.space, run.id, { userId: "owner" });
    await next.idle();
    const retried = await detailOf(next, w.space, again.id);
    expect(retried.run).toMatchObject({ status: "succeeded", retryOf: run.id });
    // "find" was not run again; "save" was, because nobody can know whether it finished.
    expect(effects.slice(before)).toEqual([`${again.id}:save:1`]);
    await next.stop();
  });

  it("an approval decided and an agent finished while the app was down are picked up at boot", async () => {
    w = await createWorld(db, { tools, open: false });
    w.fakes.runs.respond(() => null);
    const first = await w.restart();
    const id = (
      await first.create(w.space, {
        name: "While down",
        graph: graph(
          [
            manual(),
            node("ok", "core.wait_approval", { summary: "Go?" }),
            node("ask", "core.prompt_agent", { agentId: w.agentId, prompt: "x" }),
            node("tell", "core.send_message", {
              text: "{{ask.output.text}} / {{ok.output.decidedBy}}",
            }),
          ],
          [edge("trigger", "ok"), edge("trigger", "ask"), edge("ok", "tell"), edge("ask", "tell")],
        ),
      })
    ).automation.id;
    const run = await first.runNow(w.space, id, { userId: "owner" });
    await first.idle();
    expect(statuses(await detailOf(first, w.space, run.id))).toMatchObject({
      ok: "waiting",
      ask: "waiting",
    });
    first.runner.kill();
    await first.stop();

    // Nobody is listening: the events of these two go nowhere.
    await w.fakes.approvals.decide(w.space, w.fakes.approvals.pending()[0]!.id, "approve", by);
    w.fakes.runs.finish(w.fakes.runs.started.at(-1)!.run.runId, { summary: "done while down" });
    expect((await detailOf(first, w.space, run.id)).run.status).toBe("running");

    const next = await w.restart();
    await next.idle();
    const d = await detailOf(next, w.space, run.id);
    expect(d.run.status).toBe("succeeded");
    expect(nodeOf(d, "ok").attempt).toBe(1);
    expect(w.fakes.approvals.all().filter((a) => a.summary === "Go?")).toHaveLength(1);
    expect(w.fakes.sessions.messages.at(-1)!.msg.text).toBe("done while down / owner");
    await next.stop();
  });

  it("a run that was only queued when the app died starts after the restart", async () => {
    w = await createWorld(db, { tools, open: false });
    const first = await w.restart();
    const id = (
      await first.create(w.space, {
        name: "Queued",
        graph: chain([
          manual(),
          node("find", "core.call_tool", { tool: "sample_find", input: { q: "x" } }),
        ]),
      })
    ).automation.id;
    first.runner.kill(); // dead before the firing reaches it
    const run = await first.runNow(w.space, id, { userId: "owner" });
    await first.idle();
    await first.stop();
    expect((await detailOf(first, w.space, run.id)).run.status).toBe("queued");
    const next = await w.restart();
    await next.idle();
    expect((await detailOf(next, w.space, run.id)).run.status).toBe("succeeded");
    await next.stop();
  });

  // #623: an upgrade can drop a plugin's step (GitHub's review, fix, escalate and sync). A run that
  // was waiting in such a step when the app stopped ends in words after the restart, and nothing
  // it waited on keeps it open.
  it("a run waiting in a step whose type an upgrade removed fails in words after the restart", async () => {
    const later = new Date(Date.parse("2026-11-09T13:00:00.000Z"));
    const parked = defineNode({
      type: "sample.parked",
      kind: "action",
      label: "Wait a while",
      description: "Waits until a time.",
      config: z.strictObject({}),
      output: z.unknown(),
      run: () => Promise.resolve({ status: "waiting", wait: { kind: "until", ref: later.toISOString() } }),
      resume: () => Promise.resolve({ status: "succeeded", output: {} }),
    });
    const before = await createWorld(db, { tools, nodes: [parked] });
    const id = (
      await before.automations.create(before.space, {
        name: "Parked",
        graph: chain([manual(), node("park", "sample.parked"), node("tell", "core.send_message", { text: "after" })]),
      })
    ).automation.id;
    const run = await before.automations.runNow(before.space, id, { userId: "owner" });
    await before.automations.idle();
    expect(statuses(await detailOf(before.automations, before.space, run.id))).toMatchObject({ park: "waiting" });
    await before.automations.stop();
    await before.host.dispose();

    // The upgraded app: the same space and database, a plugin that no longer has the step.
    w = await createWorld(db, { tools, from: before });
    w.clock.advance(later.getTime() - w.clock.now().getTime() + 1000);
    await w.automations.tick();
    await w.automations.idle();
    const d = await detailOf(w.automations, w.space, run.id);
    expect(d.run.status).toBe("failed");
    expect(nodeOf(d, "park")).toMatchObject({
      status: "failed",
      error: 'The step type "sample.parked" is no longer available, so this step cannot continue.',
    });
    expect(nodeOf(d, "tell").status).not.toBe("succeeded");
  });
});
