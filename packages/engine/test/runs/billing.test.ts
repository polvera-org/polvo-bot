// Subscription billing (cursor-continuity C1): a run on a harness the owner pays a flat plan for
// stores its own cost as 0 and an API-equivalent figure, is stopped by turns and wall-clock, and
// still has every dollar of real money (paid tools, metered helpers) counted and capped.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_RUN_LIMITS, defineTool } from "@polvo/kernel";
import type { RunEvent } from "@polvo/kernel";
import { FAKE_MODELS, assertRunLog, createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import {
  agentSpendSince,
  getRun,
  listChildRuns,
  recordSpend,
  spaceSpendSince,
  updateSpaceSettings,
} from "@polvo/db";
import { z } from "zod";

import { priceFor, tokensCost } from "../../src/index.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { handOff, startTeam } from "../delegation/support.js";
import type { Team } from "../delegation/support.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

async function begin(t: TestEngine, agentId: string, text = "go") {
  const ref = await t.engine.threads.open(t.space, agentId);
  const sent = await t.engine.threads.send(t.space, ref.threadId, {
    text,
    origin: owner(t.ownerId),
  });
  if (sent.kind !== "started") throw new Error("expected the run to start");
  return { ...sent, threadId: ref.threadId };
}

const usages = (events: RunEvent[]) =>
  events.filter((e): e is Extract<RunEvent, { type: "usage" }> => e.type === "usage");

const PAID_TOOLS = [
  defineTool({
    name: "test_paid",
    title: "Paid",
    description: "Costs real money.",
    input: z.object({}),
    output: z.object({ ok: z.boolean() }),
    effect: "read",
    estimateCost: () => 400_000,
    execute: () => Promise.resolve({ output: { ok: true }, costMicrousd: 400_000 }),
  }),
  defineTool({
    name: "test_dear",
    title: "Dear",
    description: "Costs more than a run may spend.",
    input: z.object({}),
    output: z.object({ ok: z.boolean() }),
    effect: "read",
    estimateCost: () => 600_000,
    execute: () => Promise.resolve({ output: { ok: true }, costMicrousd: 600_000 }),
  }),
];

describe.skipIf(!reachable)("subscription billing", () => {
  let db: TestDb;
  let t: TestEngine;
  let metered: FakeHarness;
  let sub: FakeHarness;
  let quick: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    metered = createFakeHarness();
    sub = createFakeHarness({
      id: "sub",
      name: "Subscription harness",
      billing: { mode: "subscription", maxTurns: 3, timeoutMs: 60_000 },
    });
    quick = createFakeHarness({
      id: "quick",
      name: "Short subscription harness",
      billing: { mode: "subscription", timeoutMs: 250 },
    });
    t = await startEngine({
      space: await db.space(),
      harnesses: [metered, sub, quick],
      tools: PAID_TOOLS,
      config: { limits: { ...DEFAULT_RUN_LIMITS, killGraceMs: 200 } },
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("is not capped for budget past its run cap; it ends capped / turns at its own turn limit", async () => {
    const agent = await t.agent({ harness: "sub", runCapMicrousd: 10_000 });
    const since = new Date(Date.now() - 60_000);
    const spaceBefore = await spaceSpendSince(t.space, since);
    sub.script([
      { emit: { kind: "text", messageId: "m1", text: "working", delta: true } },
      { emit: { kind: "turn", n: 1 } },
      { emit: { kind: "cost", microusd: 50_000, mode: "total", estimated: false } },
      { emit: { kind: "turn", n: 2 } },
      { emit: { kind: "cost", microusd: 90_000, mode: "total", estimated: false } },
      { emit: { kind: "turn", n: 3 } },
      { sleepMs: 40 },
      { emit: { kind: "turn", n: 4 } },
      { hang: true },
    ]);
    const sent = await begin(t, agent.id);
    const outcome = await t.done(sent.runId);
    expect(outcome).toMatchObject({ state: "capped", endReason: "turns" });
    const events = await t.events(sent.runId);
    assertRunLog(events);
    expect(events.some((e) => e.type === "notice" && e.code === "budget_warning")).toBe(false);
    const status = events.at(-1);
    expect(status?.type === "run.status" && status.error).toMatch(/limit of 3 turns/);
    // The harness was told the turn limit and given no dollar cap.
    const req = sub.runs.find((r) => r.runId === sent.runId)!;
    expect(req.limits.maxTurns).toBe(3);
    expect(req.limits.maxCostMicrousd).toBe(Number.POSITIVE_INFINITY);
    // Own cost 0, the figure kept as API-equivalent; no spend sum grows by it.
    const run = await getRun(t.space, sent.runId);
    expect(run).toMatchObject({ costMicrousd: 0, apiEquivMicrousd: 90_000 });
    expect(await spaceSpendSince(t.space, since)).toBe(spaceBefore);
    expect(await agentSpendSince(t.space, agent.id, since, { includeSpend: true })).toBe(0);
    // The usage line says what it is.
    expect(usages(events).at(-1)).toMatchObject({ costMicrousd: 0, apiEquivalentMicrousd: 90_000 });
  });

  it("ends timed_out / timeout at its own wall-clock limit", async () => {
    const agent = await t.agent({ harness: "quick" });
    quick.script(fakeScripts.slow(5000, 40));
    const sent = await begin(t, agent.id);
    expect(await t.done(sent.runId)).toMatchObject({ state: "timed_out", endReason: "timeout" });
    assertRunLog(await t.events(sent.runId));
  });

  it("still counts and caps real money: a paid tool fits, a dearer one is refused", async () => {
    const tools = { allowedTools: ["test_paid", "test_dear"] };
    const agent = await t.agent({ harness: "sub", runCapMicrousd: 500_000, ...tools });
    sub.script([
      // Far past the run cap on API-equivalent terms: it is not money, so tools still fit.
      { emit: { kind: "cost", microusd: 5_000_000, mode: "total", estimated: false } },
      { callTool: { name: "test_paid", input: {} } },
      { callTool: { name: "test_dear", input: {} } },
      ...fakeScripts.reply("done", { costMicrousd: 5_000_000 }),
    ]);
    const sent = await begin(t, agent.id);
    expect(await t.done(sent.runId)).toMatchObject({ state: "succeeded" });
    const [paid, dear] = sub.toolResults.slice(-2);
    expect(paid).toMatchObject({ name: "test_paid", ok: true });
    expect(dear).toMatchObject({
      name: "test_dear",
      payload: { status: "refused", reason: "budget" },
    });
    const run = await getRun(t.space, sent.runId);
    expect(run).toMatchObject({
      costMicrousd: 0,
      toolCostMicrousd: 400_000,
      apiEquivMicrousd: 5_000_000,
    });
    const events = await t.events(sent.runId);
    expect(usages(events).at(-1)).toMatchObject({
      costMicrousd: 400_000,
      apiEquivalentMicrousd: 5_000_000,
    });
  });

  it("leaves a metered run exactly as it was: own cost stored, no API-equivalent figure", async () => {
    const agent = await t.agent({ harness: "fake" });
    metered.script(fakeScripts.reply("done"));
    const sent = await begin(t, agent.id);
    const outcome = await t.done(sent.runId);
    expect(outcome).toMatchObject({ state: "succeeded" });
    const run = (await getRun(t.space, sent.runId))!;
    expect(run.costMicrousd).toBeGreaterThan(0);
    expect(run).toMatchObject({ costMicrousd: outcome.costMicrousd, apiEquivMicrousd: null });
    const req = metered.runs.find((r) => r.runId === sent.runId)!;
    expect(Number.isFinite(req.limits.maxCostMicrousd)).toBe(true);
    expect(req.limits.maxTurns).toBe(DEFAULT_RUN_LIMITS.maxTurns);
    const last = usages(await t.events(sent.runId)).at(-1);
    expect(last).toMatchObject({ costMicrousd: run.costMicrousd });
    expect(last && "apiEquivalentMicrousd" in last).toBe(false);
  });

  it("a run refused before it started records no tokens and no cost", async () => {
    const agent = await t.agent({ harness: "fake" });
    const since = new Date(Date.now() - 60_000);
    const spaceBefore = await spaceSpendSince(t.space, since);
    // What a harness's `failedHandle(message, prepared, { retry: false })` sends (acp `noComputer`).
    metered.script([
      {
        emit: {
          kind: "error",
          message: "fake cannot take a computer run yet",
          fatal: true,
          retry: false,
        },
      },
      { exit: { code: null, signal: null, stderrTail: "" } },
    ]);
    // A long prompt: the engine's guess would have counted it as read.
    const sent = await begin(t, agent.id, "x".repeat(40_000));
    expect(await t.done(sent.runId)).toMatchObject({ state: "failed", costMicrousd: 0 });
    const run = (await getRun(t.space, sent.runId))!;
    expect(run).toMatchObject({ costMicrousd: 0, turns: 0 });
    expect(run.inputTokens ?? 0).toBe(0);
    expect(run.outputTokens ?? 0).toBe(0);
    expect(await spaceSpendSince(t.space, since)).toBe(spaceBefore);
  });

  it("stores the cost of the tokens it stores, though the guess before them was higher", async () => {
    const agent = await t.agent({ harness: "fake" });
    metered.script([
      // The context grows over turns with no figure from the harness yet: the engine guesses.
      { emit: { kind: "context", usedTokens: 60_000, limitTokens: null } },
      ...[1, 2, 3].map((n) => ({ emit: { kind: "turn" as const, n } })),
      { emit: { kind: "text", messageId: "m1", text: "done", delta: false } },
      // Then the harness's own count, far below the guess (most of the prompt was cached).
      { emit: { kind: "usage", inputTokens: 1000, outputTokens: 2000, mode: "total" } },
      { emit: { kind: "result", ok: true, text: "done", stopReason: "end_turn" } },
    ]);
    const sent = await begin(t, agent.id);
    expect(await t.done(sent.runId)).toMatchObject({ state: "succeeded" });
    const run = (await getRun(t.space, sent.runId))!;
    expect(run).toMatchObject({ inputTokens: 1000, outputTokens: 2000, costEstimated: true });
    const { price } = priceFor(FAKE_MODELS, run.model);
    expect(run.costMicrousd).toBe(tokensCost(1000, 2000, price));
    const last = usages(await t.events(sent.runId)).at(-1);
    expect(last).toMatchObject({
      costMicrousd: run.costMicrousd,
      inputTokens: 1000,
      outputTokens: 2000,
    });
  });
});

describe.skipIf(!reachable)("subscription billing and a used-up week", () => {
  let db: TestDb;
  let t: TestEngine;
  let metered: FakeHarness;
  let sub: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    metered = createFakeHarness();
    sub = createFakeHarness({ id: "sub", billing: { mode: "subscription" } });
    t = await startEngine({ space: await db.space(), harnesses: [metered, sub] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("starts a subscription run and refuses a metered one", async () => {
    await updateSpaceSettings(t.space, { weekCapMicrousd: 1_000 });
    await recordSpend(t.space, { kind: "assist", microusd: 1_000 });
    const onPlan = await t.agent({ harness: "sub" });
    const perToken = await t.agent({ harness: "fake" });
    sub.script(fakeScripts.reply("on the plan", { costMicrousd: 50_000 }));
    const a = await begin(t, onPlan.id);
    expect(await t.done(a.runId)).toMatchObject({ state: "succeeded", summary: "on the plan" });
    const b = await begin(t, perToken.id);
    expect(await t.done(b.runId)).toMatchObject({ state: "capped", endReason: "budget" });
    expect(metered.runs.some((r) => r.runId === b.runId)).toBe(false);
  });
});

describe.skipIf(!reachable)(
  "the estimate factor (the plugin setting reaches the estimator)",
  () => {
    let db: TestDb;
    let t: TestEngine;
    let plain: FakeHarness;
    let tripled: FakeHarness;
    // No cost and no token counts: the engine's own estimate (tier 3) is all there is.
    const capabilities = { cost: "none" as const, usage: false };

    beforeAll(async () => {
      db = await openTestDb();
      plain = createFakeHarness({ id: "plain", capabilities });
      tripled = createFakeHarness({
        id: "tripled",
        capabilities,
        billing: { mode: "metered", estimateFactor: 3 },
      });
      t = await startEngine({ space: await db.space(), harnesses: [plain, tripled] });
    });
    afterAll(async () => {
      await t?.dispose();
      await db?.cleanup();
    });

    it("multiplies tier-3 estimates", async () => {
      const reply = "x".repeat(40_000);
      const costOf = async (harness: FakeHarness) => {
        const agent = await t.agent({ harness: harness.id });
        // Text and turns only: no cost and no token counts reported.
        harness.script([
          { emit: { kind: "text", messageId: "m1", text: reply, delta: false } },
          { emit: { kind: "turn", n: 1 } },
          { emit: { kind: "result", ok: true, text: "done", stopReason: "end_turn" } },
        ]);
        const sent = await begin(t, agent.id);
        expect(await t.done(sent.runId)).toMatchObject({ state: "succeeded" });
        return (await getRun(t.space, sent.runId))!;
      };
      const one = await costOf(plain);
      const three = await costOf(tripled);
      expect(one.costEstimated).toBe(true);
      expect(one.costMicrousd).toBeGreaterThan(0);
      // The same work; only the factor differs (ids and paths in the instructions differ a little).
      expect(three.costMicrousd / one.costMicrousd).toBeGreaterThan(2.9);
      expect(three.costMicrousd / one.costMicrousd).toBeLessThan(3.1);
    });
  },
);

describe.skipIf(!reachable)("subscription billing and helpers", () => {
  let db: TestDb;
  let t: Team;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startTeam({
      space: await db.space(),
      config: { holdMs: 150 },
      harnesses: (playbook) => [
        createFakeHarness({
          id: "sub",
          defaultScript: playbook,
          billing: { mode: "subscription" },
        }),
      ],
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("bounds a metered helper by what the subscription lead has left of real money", async () => {
    const lead = await t.member("Lead", { harness: "sub", runCapMicrousd: 300_000 });
    const wren = await t.member("Wren");
    await t.line(lead, wren);
    t.script(lead, [
      // The lead's own API-equivalent figure is far past its cap; it is not money.
      { emit: { kind: "cost", microusd: 2_000_000, mode: "total", estimated: false } },
      ...handOff(wren, "spend too much"),
    ]);
    t.script(wren, [
      { emit: { kind: "cost", microusd: 400_000, mode: "total", estimated: false } },
      { hang: true },
    ]);
    const sent = await t.ask(lead);
    expect(await t.done(sent.runId)).toMatchObject({ state: "capped", endReason: "budget" });
    const [child] = await listChildRuns(t.space, sent.runId);
    expect(child).toMatchObject({ status: "capped", endReason: "budget" });
    // The helper got the lead's whole $0.30: the lead's own figure took none of it.
    expect(t.request(child!.id).limits.maxCostMicrousd).toBe(300_000);
    const parent = (await getRun(t.space, sent.runId))!;
    expect(parent).toMatchObject({ costMicrousd: 0, apiEquivMicrousd: 2_000_000 });
    expect(parent.delegatedCostMicrousd).toBe(child!.costMicrousd);
  });
});
