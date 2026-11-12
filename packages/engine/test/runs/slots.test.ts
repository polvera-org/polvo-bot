// Run slots and the two queues (design 8): numbered slots, the slot variables, the kept slot,
// queue positions, and a delegated helper that runs in its caller's slot.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunEvent } from "@polvo/kernel";
import { assertRunLog, createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import { z } from "zod";

import { PORT_BASE, createSlots, portBaseOf } from "../../src/index.js";
import type { EnvProviderContext, SlotInfo } from "../../src/index.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

describe("createSlots", () => {
  it("gives the lowest free slot and reuses a freed one", () => {
    const s = createSlots(3);
    expect([s.take("first"), s.take("first"), s.take("first")]).toEqual([0, 1, 2]);
    expect(s.take("first")).toBeNull();
    expect(s.running()).toBe(3);
    s.free(1);
    expect(s.running()).toBe(2);
    expect(s.take("first")).toBe(1);
    s.free(7); // not held: nothing happens
    expect(s.running()).toBe(3);
  });

  it("keeps one slot from background runs when max >= 2", () => {
    const s = createSlots(3);
    expect(s.take("background")).toBe(0);
    expect(s.take("background")).toBe(1);
    expect(s.take("background")).toBeNull();
    expect(s.take("first")).toBe(2);
    s.free(0);
    expect(s.take("background")).toBe(0);
    s.free(2);
    // Two background runs hold slots: the free one stays for the first class.
    expect(s.take("background")).toBeNull();
    expect(s.take("first")).toBe(2);
  });

  it("lets one background run start when max is 1", () => {
    const s = createSlots(1);
    expect(s.take("background")).toBe(0);
    expect(s.take("first")).toBeNull();
    s.free(0);
    expect(s.take("first")).toBe(0);
    expect(s.take("background")).toBeNull();
  });

  it("numbers the ports of a slot", () => {
    expect(PORT_BASE).toBe(20_000);
    expect(portBaseOf(0)).toBe(20_000);
    expect(portBaseOf(3)).toBe(20_300);
  });
});

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

/** The prompt picks the script, so concurrent runs do not depend on the order they start in. */
function harness(): FakeHarness {
  return createFakeHarness({
    defaultScript: (req) => {
      if (req.prompt.startsWith("hang")) return fakeScripts.hang();
      if (req.prompt.startsWith("crash")) return fakeScripts.crash();
      if (req.prompt.startsWith("delegate:"))
        return fakeScripts.delegation(req.prompt.slice("delegate:".length), "help");
      return fakeScripts.reply("done");
    },
  });
}

async function send(t: TestEngine, agentId: string, text: string) {
  const ref = await t.engine.threads.open(t.space, agentId);
  const sent = await t.engine.threads.send(t.space, ref.threadId, {
    text,
    origin: owner(t.ownerId),
  });
  if (sent.kind !== "started") throw new Error("expected the run to start");
  return sent.runId;
}

const queueEvents = (events: RunEvent[]) =>
  events.flatMap((e) => (e.type === "run.queue" ? [e.ahead] : []));

const reqOf = (fake: FakeHarness, runId: string) => fake.runs.find((r) => r.runId === runId);

describe.skipIf(!reachable)("run slots in the runner", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  const provided: EnvProviderContext[] = [];
  const slotted: SlotInfo[] = [];

  beforeAll(async () => {
    db = await openTestDb();
    fake = harness();
    t = await startEngine({ space: await db.space(), harnesses: [fake], config: { maxRuns: 2 } });
    t.engine.runs.addEnvProvider((ctx) => {
      provided.push(ctx);
      return { TEST_SLOT_DB: `db-${ctx.slot}` };
    });
    // A provider that throws is logged; the run starts without its variables.
    t.engine.runs.addEnvProvider(() => {
      throw new Error("provider down");
    });
    t.engine.runs.onSlot((info) => slotted.push(info));
    // Agents named "Bg ..." are children: background class.
    t.engine.extend({
      name: "test-classes",
      planRun: (_space, { agent }) =>
        agent.name.startsWith("Bg") ? { queueClass: "background" } : null,
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("gives each running run its own slot, the slot variables, and frees it at the end", async () => {
    const [a, b, c] = await Promise.all([t.agent(), t.agent(), t.agent()]);
    const r1 = await send(t, a.id, "hang 1");
    const r2 = await send(t, b.id, "hang 2");
    const r3 = await send(t, c.id, "hang 3");
    await until(() => reqOf(fake, r1) && reqOf(fake, r2), "two runs to start");
    expect(t.engine.runs.capacity()).toEqual({ max: 2, running: 2, queued: 1 });

    const env1 = reqOf(fake, r1)!.env;
    const env2 = reqOf(fake, r2)!.env;
    expect(new Set([env1.POLVO_RUN_SLOT, env2.POLVO_RUN_SLOT])).toEqual(new Set(["0", "1"]));
    for (const env of [env1, env2]) {
      const slot = Number(env.POLVO_RUN_SLOT);
      expect(env.POLVO_PORT_BASE).toBe(String(portBaseOf(slot)));
      expect(env.TEST_SLOT_DB).toBe(`db-${slot}`);
    }
    expect(t.engine.runs.envOf(r1)).toEqual(env1);
    expect(t.engine.runs.envOf(r3)).toBeNull();
    expect(provided.find((p) => p.runId === r1)).toMatchObject({ slot: Number(env1.POLVO_RUN_SLOT) });
    expect(slotted.filter((s) => [r1, r2].includes(s.runId))).toHaveLength(2);
    expect(slotted.some((s) => s.runId === r3)).toBe(false);

    // The third waits, next in line, and knows it.
    expect(t.engine.runs.queueAhead(r3)).toBe(0);
    expect(t.engine.runs.queueAhead(r1)).toBeNull();
    await until(async () => queueEvents(await t.events(r3)).length > 0, "r3's queue event");

    // The lease of the default copy.
    expect(typeof t.engine.runs.leaseOf(r1)).toBe("function");
    expect(t.engine.runs.leaseOf(r3)).toBeNull();

    const freed = env1.POLVO_RUN_SLOT;
    await t.engine.runs.stop(t.space, r1, { userId: t.ownerId });
    await until(() => reqOf(fake, r3), "the third run to start");
    expect(reqOf(fake, r3)!.env.POLVO_RUN_SLOT).toBe(freed);
    expect(slotted.find((s) => s.runId === r3)).toMatchObject({ slot: Number(freed) });
    expect(t.engine.runs.envOf(r1)).toBeNull();
    expect(t.engine.runs.leaseOf(r1)).toBeNull();

    await t.engine.runs.stop(t.space, r2, { userId: t.ownerId });
    await t.engine.runs.stop(t.space, r3, { userId: t.ownerId });
    await t.engine.idle();
    expect(t.engine.runs.capacity()).toEqual({ max: 2, running: 0, queued: 0 });
    // A run that started at once was never told a position.
    expect(queueEvents(await t.events(r1))).toEqual([]);
    expect(queueEvents(await t.events(r3))).toEqual([0]);
    for (const id of [r1, r2, r3]) assertRunLog(await t.events(id));
  });

  it("frees the slot of a run that fails, and of a queued run that is stopped", async () => {
    const [a, b, c, d] = await Promise.all([t.agent(), t.agent(), t.agent(), t.agent()]);
    const r1 = await send(t, a.id, "hang");
    const r2 = await send(t, b.id, "hang");
    const r3 = await send(t, c.id, "hang");
    const r4 = await send(t, d.id, "hang");
    await until(() => reqOf(fake, r1) && reqOf(fake, r2), "two runs to start");
    expect(t.engine.runs.queueAhead(r3)).toBe(0);
    expect(t.engine.runs.queueAhead(r4)).toBe(1);

    // Stopping a queued run moves the one behind it up.
    await t.engine.runs.stop(t.space, r3, { userId: t.ownerId });
    // Not `t.done`: that waits for the whole engine to be idle, and two runs still hang.
    const stopped = await t.engine.runs.wait(t.space, r3, { timeoutMs: 10_000 });
    expect(stopped?.state).toBe("cancelled");
    expect(t.engine.runs.queueAhead(r4)).toBe(0);
    await until(async () => queueEvents(await t.events(r4)).join() === "1,0", "r4 to move up");
    expect(t.engine.runs.capacity()).toMatchObject({ running: 2, queued: 1 });
    expect(reqOf(fake, r3)).toBeUndefined();

    await t.engine.runs.stop(t.space, r1, { userId: t.ownerId });
    await until(() => reqOf(fake, r4), "r4 to start");
    await t.engine.runs.stop(t.space, r2, { userId: t.ownerId });
    await t.engine.runs.stop(t.space, r4, { userId: t.ownerId });
    await t.engine.idle();

    // A crash ends the run as failed and gives the slot back.
    const e = await t.agent();
    const crashed = await send(t, e.id, "crash");
    expect((await t.done(crashed)).state).toBe("failed");
    expect(t.engine.runs.capacity()).toEqual({ max: 2, running: 0, queued: 0 });
    const f = await t.agent();
    const next = await send(t, f.id, "reply");
    expect((await t.done(next)).state).toBe("succeeded");
    expect(reqOf(fake, next)!.env.POLVO_RUN_SLOT).toBe("0");
    for (const id of [r3, r4, crashed]) assertRunLog(await t.events(id));
  });

  it("lets a first-class run pass queued background runs, and keeps a slot from background", async () => {
    const [bg1, bg2] = await Promise.all([t.agent({ name: "Bg one" }), t.agent({ name: "Bg two" })]);
    const [f1, f2] = await Promise.all([t.agent(), t.agent()]);
    const b1 = await send(t, bg1.id, "hang");
    await until(() => reqOf(fake, b1), "the first background run to start");
    // A slot is free, but it is the kept one: the second background run waits.
    const b2 = await send(t, bg2.id, "hang");
    expect(t.engine.runs.capacity()).toEqual({ max: 2, running: 1, queued: 1 });
    expect(t.engine.runs.queueAhead(b2)).toBe(0);

    // The owner's message takes the kept slot at once.
    const o1 = await send(t, f1.id, "hang");
    await until(() => reqOf(fake, o1), "the owner's run to start");
    expect(t.engine.runs.queueAhead(o1)).toBeNull();

    // Another owner's message goes ahead of the waiting background run.
    const o2 = await send(t, f2.id, "hang");
    expect(t.engine.runs.queueAhead(o2)).toBe(0);
    expect(t.engine.runs.queueAhead(b2)).toBe(1);
    await until(async () => queueEvents(await t.events(b2)).join() === "0,1", "b2 to move back");

    // A freed slot goes to the first class.
    await t.engine.runs.stop(t.space, o1, { userId: t.ownerId });
    await until(() => reqOf(fake, o2), "o2 to start");
    expect(reqOf(fake, b2)).toBeUndefined();
    await until(async () => queueEvents(await t.events(b2)).join() === "0,1,0", "b2 to move up");

    // The background run starts when the background run before it ends.
    await t.engine.runs.stop(t.space, b1, { userId: t.ownerId });
    await until(() => reqOf(fake, b2), "b2 to start");
    expect(queueEvents(await t.events(o2))).toEqual([0]);
    for (const id of [b2, o2]) await t.engine.runs.stop(t.space, id, { userId: t.ownerId });
    await t.engine.idle();
    for (const id of [b1, b2, o1, o2]) assertRunLog(await t.events(id));
  });
});

describe.skipIf(!reachable)("one slot", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  const provided: string[] = [];
  const helpers: string[] = [];

  beforeAll(async () => {
    db = await openTestDb();
    fake = harness();
    t = await startEngine({ space: await db.space(), harnesses: [fake], config: { maxRuns: 1 } });
    t.engine.runs.addEnvProvider((ctx) => {
      provided.push(ctx.runId);
      return { TEST_SLOT_DB: `db-${ctx.slot}-${ctx.runId}` };
    });
    t.engine.extend({
      name: "test-delegate",
      planRun: (_space, { agent }) =>
        agent.name.startsWith("Bg") ? { queueClass: "background" } : null,
      hostTools: [
        {
          name: "delegate",
          description: "Hands a task to another agent, in the caller's folder.",
          input: z.object({ agentId: z.string(), task: z.string() }),
          async call(raw, { scope }) {
            const input = raw as { agentId: string; task: string };
            const started = await t.engine.runs.start(
              scope.space,
              {
                agentId: input.agentId,
                prompt: input.task,
                origin: { kind: "delegation", parentRunId: scope.runId },
              },
              { parent: scope, shareParentWorkdir: true },
            );
            helpers.push(started.runId);
            // While the helper runs: it takes no slot of its own and holds no lease.
            const capacity = t.engine.runs.capacity();
            const lease = t.engine.runs.leaseOf(started.runId);
            const outcome = await t.engine.runs.wait(scope.space, started.runId, {
              timeoutMs: 10_000,
            });
            return { ok: true, output: { state: outcome?.state, capacity, lease: lease === null } };
          },
        },
      ],
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("still starts a background run", async () => {
    const bg = await t.agent({ name: "Bg solo" });
    const run = await send(t, bg.id, "reply");
    expect((await t.done(run)).state).toBe("succeeded");
    expect(reqOf(fake, run)!.env.POLVO_RUN_SLOT).toBe("0");
  });

  it("starts a delegated helper at once in its caller's slot, without calling a provider", async () => {
    const lead = await t.agent({ name: "Lead" });
    const helper = await t.agent({ name: "Helper" });
    const parent = await send(t, lead.id, `delegate:${helper.id}`);
    expect((await t.done(parent)).state).toBe("succeeded");
    expect(helpers).toHaveLength(1);
    const child = helpers[0]!;
    expect(fake.toolResults.at(-1)).toMatchObject({
      ok: true,
      payload: { state: "succeeded", capacity: { max: 1, running: 1, queued: 0 }, lease: true },
    });
    const penv = reqOf(fake, parent)!.env;
    const cenv = reqOf(fake, child)!.env;
    expect(cenv.POLVO_RUN_SLOT).toBe("0");
    expect(cenv.POLVO_PORT_BASE).toBe(penv.POLVO_PORT_BASE);
    // The caller's test database, not one of its own.
    expect(cenv.TEST_SLOT_DB).toBe(`db-0-${parent}`);
    expect(provided).toContain(parent);
    expect(provided).not.toContain(child);
    expect(queueEvents(await t.events(child))).toEqual([]);
    assertRunLog(await t.events(child));
    expect(t.engine.runs.capacity()).toEqual({ max: 1, running: 0, queued: 0 });
  });
});
