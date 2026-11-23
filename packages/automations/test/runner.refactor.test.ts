// Characterisation tests for the runner's node step, written before the H-19 extraction: the
// paths runner.test.ts covers thinly. A wait on a time, a resume that answers or throws, and a
// `run` that throws before it returns a promise.
import { PluginFailures, defineNode } from "@polvo/kernel";
import { createFakePluginFailures } from "@polvo/kernel/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { databaseAvailable, openTestDb, SKIP_MESSAGE, type TestDb } from "./support/db.js";
import { chain, manual, node } from "./support/graphs.js";
import { detailOf, nodeOf, runNow } from "./support/run.js";
import { createWorld, type World } from "./support/world.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

/** Waits a minute from the clock's time, then answers on resume as its config says. */
const waiter = defineNode({
  type: "sample.waiter",
  kind: "action",
  label: "Waiter",
  description: "Waits on a time.",
  config: z.strictObject({ then: z.enum(["ok", "throw", "again"]), at: z.string() }),
  output: z.unknown(),
  policy: { retries: 0, backoffMs: 0, timeoutMs: 1_000, onFailure: "stop" },
  run: (ctx) => Promise.resolve({ status: "waiting", wait: { kind: "until", ref: ctx.config.at } }),
  resume(ctx, wait) {
    if (ctx.config.then === "throw")
      return Promise.reject(new Error("resume broke: hunter2-secret"));
    if (ctx.config.then === "again") return Promise.resolve({ status: "waiting", wait });
    return Promise.resolve({ status: "succeeded", output: { resumed: wait.ref } });
  },
});

/** Waits on a time; its resume is slow (a fix running its checks) until the test lets it go. */
const slowResume: { release: () => void; started: boolean } = { release: () => undefined, started: false };
const slow = defineNode({
  type: "sample.slow",
  kind: "action",
  label: "Slow",
  description: "Resumes slowly.",
  config: z.strictObject({ at: z.string() }),
  output: z.unknown(),
  policy: { retries: 0, backoffMs: 0, timeoutMs: 60_000, onFailure: "stop" },
  run: (ctx) => Promise.resolve({ status: "waiting", wait: { kind: "until", ref: ctx.config.at } }),
  resume() {
    slowResume.started = true;
    return new Promise((resolve) => {
      slowResume.release = () => resolve({ status: "succeeded", output: { slow: true } });
    });
  },
});

/** Throws before it returns a promise. */
const eager = defineNode({
  type: "sample.eager",
  kind: "action",
  label: "Eager",
  description: "Throws at once.",
  config: z.strictObject({}),
  output: z.unknown(),
  policy: { retries: 0, backoffMs: 0, timeoutMs: 1_000, onFailure: "stop" },
  run() {
    throw new Error("eager broke");
  },
});

describe.skipIf(!available)("runner node step (characterisation)", () => {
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
  const world = async () => (w = await createWorld(db, { nodes: [waiter, eager, slow] }));
  const create = async (name: string, g: unknown) =>
    (await w.automations.create(w.space, { name, graph: g })).automation.id;
  const at = "2026-11-09T12:01:00.000Z";

  it("a wait on a time stays waiting until it is due, then resumes", async () => {
    await world();
    const id = await create(
      "Wait",
      chain([manual(), node("w", "sample.waiter", { then: "ok", at })]),
    );
    let d = await runNow(w.automations, w.space, id);
    expect(nodeOf(d, "w")).toMatchObject({ status: "waiting", attempt: 1 });
    await w.automations.tick();
    await w.automations.idle();
    d = await detailOf(w.automations, w.space, d.run.id);
    expect(nodeOf(d, "w").status).toBe("waiting");

    w.clock.set(at);
    await w.automations.tick();
    await w.automations.idle();
    d = await detailOf(w.automations, w.space, d.run.id);
    expect(nodeOf(d, "w")).toMatchObject({ status: "succeeded", output: { resumed: at } });
    expect(d.run.status).toBe("succeeded");
  });

  it("a resume that answers the same wait stays waiting; one that throws fails in words", async () => {
    await world();
    w.fakes.redact.addSecret("hunter2-secret");
    const again = await create(
      "Again",
      chain([manual(), node("w", "sample.waiter", { then: "again", at })]),
    );
    const thrown = await create(
      "Throw",
      chain([manual(), node("w", "sample.waiter", { then: "throw", at })]),
    );
    const a = await runNow(w.automations, w.space, again);
    const t = await runNow(w.automations, w.space, thrown);
    w.clock.set(at);
    await w.automations.tick();
    await w.automations.idle();
    const da = await detailOf(w.automations, w.space, a.run.id);
    expect(nodeOf(da, "w").status).toBe("waiting");
    const dt = await detailOf(w.automations, w.space, t.run.id);
    expect(nodeOf(dt, "w")).toMatchObject({
      status: "failed",
      errorReason: "error",
      error: "resume broke: [redacted]",
    });
    expect(dt.run.status).toBe("failed");
  });

  it("a run that throws before returning a promise fails in words", async () => {
    await world();
    const id = await create("Eager", chain([manual(), node("e", "sample.eager", {})]));
    const d = await runNow(w.automations, w.space, id);
    expect(nodeOf(d, "e")).toMatchObject({
      status: "failed",
      errorReason: "error",
      error: "eager broke",
    });
    expect(d.run.status).toBe("failed");
  });

  // R3 (design §3.3): a node's code that throws or times out is reported to its plugin's ledger.
  it("reports a node's throws to its plugin's failure ledger, and a result as ok", async () => {
    await world();
    const sink = createFakePluginFailures();
    w.host.kernel.services.provide(PluginFailures, sink);
    const eagerId = await create("Eager", chain([manual(), node("e", "sample.eager", {})]));
    const waitId = await create(
      "Throw",
      chain([manual(), node("w", "sample.waiter", { then: "throw", at })]),
    );
    await runNow(w.automations, w.space, eagerId);
    await runNow(w.automations, w.space, waitId);
    w.clock.set(at);
    await w.automations.tick();
    await w.automations.idle();
    const seen = sink.events.map((e) => [e.kind, e.pluginId, e.op]);
    expect(seen).toEqual([
      ["report", "sample", "node.run"],
      ["ok", "sample", "node.run"],
      ["report", "sample", "node.resume"],
    ]);
    expect(sink.events[0]).toMatchObject({ message: "eager broke" });
  });

  // Boot (compose → spaces.open → automations.openSpace) must not wait on a resumed step's long
  // tail: a fix's checks once held the API's listen for minutes after a restart.
  it("openSpace after a restart does not wait for a slow resume; it finishes in the background", async () => {
    await world();
    const id = await create("Slow", chain([manual(), node("s", "sample.slow", { at })]));
    const d = await runNow(w.automations, w.space, id);
    expect(nodeOf(d, "s").status).toBe("waiting");
    w.automations.runner.kill();
    await w.automations.stop();
    w.clock.set(at);

    slowResume.started = false;
    const opened = await Promise.race([
      w.restart().then((next) => ({ next })),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 5_000)),
    ]);
    expect(opened, "openSpace waited on the slow resume").not.toBeNull();
    const next = opened!.next;
    await vi.waitFor(() => expect(slowResume.started).toBe(true));
    expect(nodeOf(await detailOf(next, w.space, d.run.id), "s").status).toBe("waiting");

    slowResume.release();
    await next.idle();
    const done = await detailOf(next, w.space, d.run.id);
    expect(nodeOf(done, "s")).toMatchObject({ status: "succeeded", output: { slow: true } });
    expect(done.run.status).toBe("succeeded");
  });
});
