// Triggers (health-github `automations-gaps`): firings that may overlap (G9), and a plugin's
// `arm` that hangs or throws not holding up the space (H-02).
import {
  PluginFailures,
  defineNode,
  type Disposable,
  type NodeType,
  type TriggerContext,
} from "@polvo/kernel";
import { createFakePluginFailures } from "@polvo/kernel/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { databaseAvailable, openTestDb, SKIP_MESSAGE, type TestDb } from "./support/db.js";
import { chain, node } from "./support/graphs.js";
import { createWorld, type World } from "./support/world.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const empty = z.strictObject({});

/** A trigger that hands its context to the test, so the test fires it by hand. */
function pokeTrigger(armed: Map<string, TriggerContext<unknown>>): NodeType {
  return defineNode({
    type: "sample.poke",
    kind: "trigger",
    label: "Poke",
    description: "Fires when the test says so.",
    config: empty,
    output: z.unknown(),
    arm: (ctx) => {
      armed.set(ctx.automation.id, ctx);
      return Promise.resolve({ dispose: () => void armed.delete(ctx.automation.id) });
    },
  });
}

interface Deferred {
  resolve(d: Disposable): void;
}

describe.skipIf(!available)("triggers (automations-gaps)", () => {
  let db: TestDb;
  let w: World;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db.cleanup();
  });
  afterEach(async () => {
    await w.dispose();
  });

  const runsOf = async (id: string) =>
    (await w.automations.listRuns(w.space, id))
      .map((r) => `${r.triggerKey} ${r.status}${r.skipReason ? `/${r.skipReason}` : ""}`)
      .sort();

  it('overlap "allow" starts a run while another waits; each key still fires once (G9)', async () => {
    const armed = new Map<string, TriggerContext<unknown>>();
    w = await createWorld(db, { nodes: [pokeTrigger(armed)] });
    const id = (
      await w.automations.create(w.space, {
        name: "Review",
        graph: chain([
          node("poke", "sample.poke"),
          node("ok", "core.wait_approval", { summary: "Post it?" }),
        ]),
        enabled: true,
      })
    ).automation.id;
    const ctx = armed.get(id)!;
    expect(ctx).toBeDefined();

    await ctx.fire({ key: "pr#1@a", payload: { n: 1 }, overlap: "allow" });
    await w.automations.idle();
    expect(await runsOf(id)).toEqual(["pr#1@a running"]);

    // The first run waits on an approval; a second head still starts.
    await ctx.fire({ key: "pr#2@b", payload: { n: 2 }, overlap: "allow" });
    await w.automations.idle();
    expect(await runsOf(id)).toEqual(["pr#1@a running", "pr#2@b running"]);
    expect(w.fakes.approvals.all()).toHaveLength(2);

    // The same key again starts nothing, whatever the overlap.
    await ctx.fire({ key: "pr#2@b", payload: { n: 2 }, overlap: "allow" });
    await ctx.fire({ key: "pr#1@a", payload: { n: 1 } });
    await w.automations.idle();
    expect(await runsOf(id)).toEqual(["pr#1@a running", "pr#2@b running"]);

    // Without "allow" the old rule holds: a firing while runs are going is skipped.
    await ctx.fire({ key: "pr#3@c", payload: { n: 3 } });
    await w.automations.idle();
    expect(await runsOf(id)).toEqual([
      "pr#1@a running",
      "pr#2@b running",
      "pr#3@c skipped/overlap",
    ]);

    // A firing without a key is refused at the boundary, not written.
    await expect(ctx.fire({ key: "", payload: {} })).rejects.toThrow(/without a key/);
  });

  it("an arm that hangs or throws does not block openSpace; failures are reported (H-02)", async () => {
    const pending: Deferred[] = [];
    let disposed = 0;
    const hang = defineNode({
      type: "sample.hang",
      kind: "trigger",
      label: "Hang",
      description: "Never finishes arming in time.",
      config: empty,
      output: z.unknown(),
      arm: () => new Promise<Disposable>((resolve) => pending.push({ resolve })),
    }) as NodeType;
    const boom = defineNode({
      type: "sample.boom",
      kind: "trigger",
      label: "Boom",
      description: "Throws while arming.",
      config: empty,
      output: z.unknown(),
      arm: () => Promise.reject(new Error("the upstream refused")),
    }) as NodeType;
    w = await createWorld(db, {
      nodes: [hang, boom],
      open: false,
      armTimeoutMs: 100,
      now: "2031-03-03T07:00:00.000Z",
    });
    const failures = createFakePluginFailures();
    w.host.kernel.services.provide(PluginFailures, failures);

    const make = async (name: string, trigger: string, config: Record<string, unknown> = {}) =>
      (
        await w.automations.create(w.space, {
          name,
          graph: chain([
            node("t", trigger, config),
            node("say", "core.send_message", { text: "hi" }),
          ]),
          enabled: true,
        })
      ).automation.id;
    const hung = await make("Hung", "sample.hang");
    const thrown = await make("Thrown", "sample.boom");
    const fine = await make("Fine", "core.schedule", { at: "daily 08:00" });
    await w.automations.closeSpace(w.space.id);

    const started = Date.now();
    await w.automations.openSpace(w.space);
    // Two hung arms (create, open) side by side with the rest: about one deadline, not forever.
    expect(Date.now() - started).toBeLessThan(5_000);

    const view = async (id: string) => (await w.automations.get(w.space, id))!;
    expect(await view(fine)).toMatchObject({ armed: true, armError: null });
    expect(await view(hung)).toMatchObject({
      armed: false,
      armError: "its trigger did not start listening within 100 ms",
    });
    expect(await view(thrown)).toMatchObject({ armed: false, armError: "the upstream refused" });
    const reports = failures.events
      .filter((e) => e.kind === "report")
      .map((e) => `${e.pluginId} ${e.op}: ${e.message ?? ""}`);
    expect(reports).toContain(
      'sample trigger.arm: plugin "sample" trigger.arm timed out after 100 ms',
    );
    expect(reports).toContain("sample trigger.arm: the upstream refused");

    // The hung arms finish late: what they built is disposed, and nothing counts as armed.
    expect(pending.length).toBeGreaterThanOrEqual(2);
    for (const p of pending) p.resolve({ dispose: () => void disposed++ });
    await new Promise((r) => setTimeout(r, 20));
    expect(disposed).toBe(pending.length);
    expect((await view(hung)).armed).toBe(false);
  });
});
