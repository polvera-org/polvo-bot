import { describe, expect, it } from "vitest";

import { DEFAULT_RUN_LIMITS } from "@polvo/kernel";
import type { HarnessModel } from "@polvo/kernel";

import {
  BUDGET_END,
  FALLBACK_PRICE,
  billingOf,
  billingQuery,
  harnessCostCap,
  runLimitsFor,
  createCostEstimator,
  createRunMeter,
  describeRefusal,
  formatMicrousd,
  priceFor,
  resolveCaps,
  tokensCost,
  wouldExceed,
} from "../../src/index.js";

const models: HarnessModel[] = [
  {
    id: "small",
    name: "Small",
    tier: "fast",
    price: {
      inputMicrousdPerMTok: 1_000_000,
      outputMicrousdPerMTok: 5_000_000,
      pricedAt: "2026-11-01",
    },
  },
  {
    id: "big",
    name: "Big",
    tier: "deep",
    price: {
      inputMicrousdPerMTok: 10_000_000,
      outputMicrousdPerMTok: 50_000_000,
      pricedAt: "2026-11-01",
    },
  },
  { id: "unpriced", name: "Unpriced", tier: "balanced" },
];

describe("prices", () => {
  it("uses the model's price, else the most expensive listed, else the fallback", () => {
    expect(priceFor(models, "small").source).toBe("model");
    expect(priceFor(models, "unpriced")).toEqual({
      price: models[1]!.price,
      source: "most_expensive",
    });
    expect(priceFor(models, null).source).toBe("most_expensive");
    expect(priceFor([], "x")).toEqual({ price: FALLBACK_PRICE, source: "fallback" });
  });

  it("rounds up to whole micro-USD", () => {
    expect(tokensCost(1, 0, { inputMicrousdPerMTok: 1_000_000, outputMicrousdPerMTok: 0 })).toBe(1);
    expect(tokensCost(1_000_000, 1_000_000, models[0]!.price!)).toBe(6_000_000);
    expect(tokensCost(1_000_000, 0, models[0]!.price!, 1.5)).toBe(1_500_000);
    expect(Number.isInteger(tokensCost(333, 777, models[1]!.price!))).toBe(true);
  });
});

describe("createCostEstimator: three tiers", () => {
  it("tier 1: reported cost wins, total and delta, and carries the estimated flag", () => {
    const e = createCostEstimator({ models, model: "small" });
    e.observe({ kind: "usage", inputTokens: 10, outputTokens: 10, mode: "total" });
    e.observe({ kind: "cost", microusd: 1000, mode: "delta", estimated: false });
    e.observe({ kind: "cost", microusd: 500, mode: "delta", estimated: false });
    expect(e.snapshot()).toMatchObject({ costMicrousd: 1500, estimated: false, tier: "reported" });
    e.observe({ kind: "cost", microusd: 4000, mode: "total", estimated: true });
    expect(e.snapshot()).toMatchObject({ costMicrousd: 4000, estimated: true, tier: "reported" });
  });

  it("tier 2: tokens times the model price, labelled estimated", () => {
    const e = createCostEstimator({ models, model: "small" });
    e.observe({ kind: "usage", inputTokens: 200_000, outputTokens: 10_000, mode: "delta" });
    e.observe({ kind: "usage", inputTokens: 300_000, outputTokens: 10_000, mode: "delta" });
    expect(e.snapshot()).toEqual({
      costMicrousd: 500_000 + 100_000,
      estimated: true,
      tier: "tokens",
      turns: 0,
      inputTokens: 500_000,
      outputTokens: 20_000,
    });
  });

  it("tier 3: context growth, re-read every turn, times price and factor", () => {
    const e = createCostEstimator({ models, model: "small", estimateFactor: 2 });
    e.seed("p".repeat(4000)); // 1000 tokens of prompt and instructions
    e.observe({ kind: "turn", n: 1 }); // reads 4000 chars
    e.observe({ kind: "text", messageId: "m1", text: "a".repeat(400), delta: true });
    e.observe({ kind: "text", messageId: "m1", text: "a".repeat(800), delta: false }); // whole message: +400
    e.observe({
      kind: "tool",
      callId: "c",
      name: "Bash",
      phase: "start",
      origin: "harness",
      summary: "x".repeat(10),
      input: { cmd: "ls" },
    });
    e.observe({ kind: "turn", n: 2 }); // reads 4000 + 800 + 10 + 12
    const s = e.snapshot();
    const read = 4000 + (4000 + 800 + 10 + JSON.stringify({ cmd: "ls" }).length);
    expect(s.tier).toBe("engine");
    expect(s.estimated).toBe(true);
    expect(s.turns).toBe(2);
    expect(s.inputTokens).toBe(Math.ceil(read / 4));
    expect(s.outputTokens).toBe(200);
    expect(s.costMicrousd).toBe(tokensCost(s.inputTokens, s.outputTokens, models[0]!.price!, 2));
  });

  it("tier 3: a tool update is not counted, so a call's late input is not counted twice", () => {
    const tool = (phase: "start" | "update") =>
      ({
        kind: "tool",
        callId: "c",
        name: "shell",
        phase,
        origin: "harness",
        summary: "sleep 900",
        input: { command: "sleep 900" },
      }) as const;
    const once = createCostEstimator({ models, model: "small" });
    once.observe(tool("start"));
    once.observe({ kind: "turn", n: 1 });
    const updated = createCostEstimator({ models, model: "small" });
    updated.observe(tool("start"));
    updated.observe(tool("update"));
    updated.observe(tool("update"));
    updated.observe({ kind: "turn", n: 1 });
    expect(updated.snapshot()).toEqual(once.snapshot());
  });

  it("tier 3: grows with every turn even when nothing new is said (the context is re-read)", () => {
    const e = createCostEstimator({ models, model: "small" });
    e.seed("x".repeat(40_000));
    const costs: number[] = [];
    for (let n = 1; n <= 5; n++) {
      e.observe({ kind: "turn", n });
      costs.push(e.snapshot().costMicrousd);
    }
    for (let i = 1; i < costs.length; i++) expect(costs[i]).toBeGreaterThan(costs[i - 1]!);
  });

  it("tier 3: before any turn event the context counts once; a context event resets the count", () => {
    const e = createCostEstimator({ models: [], model: null });
    e.seed("y".repeat(4_000_000)); // 1M tokens at the fallback price
    expect(e.snapshot().costMicrousd).toBe(FALLBACK_PRICE.inputMicrousdPerMTok);
    e.observe({ kind: "context", usedTokens: 1000, limitTokens: null });
    e.observe({ kind: "turn", n: 1 });
    expect(e.snapshot().inputTokens).toBe(1000);
  });
});

describe("caps and the run meter", () => {
  const settings = {
    weekCapMicrousd: 20_000_000,
    runCapMicrousd: 2_000_000,
    agentWeekCapMicrousd: 10_000_000,
    perCallCapMicrousd: 500_000,
    automationDailyCapMicrousd: 5_000_000,
  };

  it("resolves agent and automation overrides over the space defaults", () => {
    expect(resolveCaps(settings)).toEqual({
      runMicrousd: 2_000_000,
      agentWeekMicrousd: 10_000_000,
      spaceWeekMicrousd: 20_000_000,
      perCallMicrousd: 500_000,
      automationDayMicrousd: 5_000_000,
    });
    expect(
      resolveCaps(
        settings,
        { runCapMicrousd: 100, weekCapMicrousd: null },
        { dailyCapMicrousd: 7 },
      ),
    ).toMatchObject({
      runMicrousd: 100,
      agentWeekMicrousd: 10_000_000,
      automationDayMicrousd: 7,
    });
  });

  it("wouldExceed counts a used-up cap and an estimate that crosses it", () => {
    expect(wouldExceed(100, 100, 0)).toBe(true);
    expect(wouldExceed(100, 50, 51)).toBe(true);
    expect(wouldExceed(100, 50, 50)).toBe(false);
  });

  it("caps a run once at its limit, own + tool + delegated, as capped / budget", () => {
    const capped: unknown[] = [];
    const warned: number[] = [];
    const m = createRunMeter({
      capMicrousd: 1000,
      onCap: (s, end) => capped.push({ spent: s.spentMicrousd, ...end }),
      onWarn: (s) => warned.push(s.spentMicrousd),
    });
    m.setOwn(500, true);
    expect(m.fits(400)).toBe(true);
    m.addTool(300);
    expect(warned).toEqual([800]);
    expect(m.fits(201)).toBe(false);
    m.setOwn(400, true); // never goes down
    expect(m.state().ownMicrousd).toBe(500);
    const s = m.addDelegated(200);
    expect(s.capped).toBe(true);
    m.addTool(10);
    expect(capped).toEqual([{ spent: 1000, state: "capped", endReason: "budget" }]);
    expect(m.state()).toMatchObject({ remainingMicrousd: 0, estimated: true });
    expect(BUDGET_END).toEqual({ state: "capped", endReason: "budget" });
  });

  it("a cap of 0 fires only once real money is spent; a paid call does not fit", () => {
    const capped: number[] = [];
    const m = createRunMeter({ capMicrousd: 0, onCap: (s) => capped.push(s.spentMicrousd) });
    expect(m.setOwn(0, true).capped).toBe(false);
    expect(m.addTool(0).capped).toBe(false);
    expect(capped).toEqual([]);
    expect(m.fits(0)).toBe(true);
    expect(m.fits(1)).toBe(false);
    expect(m.addTool(5).capped).toBe(true);
    expect(capped).toEqual([5]);
  });
});

describe("billing", () => {
  const engine = { ...DEFAULT_RUN_LIMITS, killGraceMs: 300 };

  it("is metered unless the harness declares a subscription", () => {
    expect(billingOf(undefined)).toEqual({ mode: "metered" });
    expect(billingOf({})).toEqual({ mode: "metered" });
    expect(billingOf({ billing: { mode: "metered", estimateFactor: 2 } })).toEqual({
      mode: "metered",
      estimateFactor: 2,
    });
    expect(billingOf({ billing: { mode: "subscription", maxTurns: 5 } })).toEqual({
      mode: "subscription",
      maxTurns: 5,
    });
    expect(billingQuery(undefined)).toEqual({});
    expect(billingQuery({ billing: { mode: "subscription" } })).toEqual({
      billing: "subscription",
    });
  });

  it("a subscription lowers turns and wall-clock under the engine's limits, never above", () => {
    expect(runLimitsFor(engine, { mode: "metered", maxTurns: 3, timeoutMs: 1 })).toEqual(engine);
    expect(runLimitsFor(engine, { mode: "subscription", maxTurns: 12, timeoutMs: 60_000 })).toEqual(
      { ...engine, maxTurns: 12, timeoutMs: 60_000 },
    );
    expect(
      runLimitsFor(engine, { mode: "subscription", maxTurns: 500, timeoutMs: 10 * 3_600_000 }),
    ).toEqual(engine);
    expect(runLimitsFor(engine, { mode: "subscription" })).toEqual(engine);
  });

  it("a subscription run's harness gets no dollar cap", () => {
    expect(harnessCostCap({ mode: "metered" }, 2_000)).toBe(2_000);
    expect(harnessCostCap({ mode: "subscription" }, 2_000)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("refusal text", () => {
  it("says which cap and when it resets", () => {
    const text = describeRefusal(
      { cap: "space_week", resetsAt: "2026-11-16T00:00:00.000Z", capMicrousd: 20_000_000 },
      "UTC",
      { estimated: true },
    );
    expect(text).toBe(
      "The space's weekly budget ($20.00) is used up. It resets Mon 16 Nov, 00:00 (UTC). Part of the spend is estimated.",
    );
    expect(formatMicrousd(1)).toBe("<$0.01");
    expect(formatMicrousd(0)).toBe("$0.00");
  });
});
