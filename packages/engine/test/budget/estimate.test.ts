import { describe, expect, it } from "vitest";

import { DEFAULT_RUN_LIMITS } from "@polvo/kernel";
import type { HarnessEvent, HarnessModel } from "@polvo/kernel";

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
import { afterAttempt } from "../../src/runs/ctx.js";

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

  // #359: stored input counts cache reads and writes; providers charge them apart.
  const cachedPrice = {
    inputMicrousdPerMTok: 2_000_000,
    outputMicrousdPerMTok: 10_000_000,
    cacheReadMicrousdPerMTok: 100_000,
    cacheWriteMicrousdPerMTok: 2_500_000,
  };

  it("charges the cache reads and writes inside the input at their own prices", () => {
    // 1M input of which 600k read and 100k written: 300k × $2 + 600k × $0.10 + 100k × $2.50.
    expect(
      tokensCost(1_000_000, 0, cachedPrice, 1, { readTokens: 600_000, writeTokens: 100_000 }),
    ).toBe(600_000 + 60_000 + 250_000);
    expect(
      tokensCost(1_000_000, 1_000_000, cachedPrice, 1, { readTokens: 1_000_000, writeTokens: 0 }),
    ).toBe(100_000 + 10_000_000);
  });

  it("without a cache price, cached tokens cost what input does", () => {
    const plain = models[0]!.price!;
    expect(tokensCost(1_000_000, 0, plain, 1, { readTokens: 600_000, writeTokens: 100_000 })).toBe(
      1_000_000,
    );
  });

  it("never counts more cached tokens than the input holds", () => {
    expect(
      tokensCost(100, 0, cachedPrice, 1, { readTokens: 1_000_000, writeTokens: 1_000_000 }),
    ).toBe(tokensCost(100, 0, cachedPrice, 1, { readTokens: 100, writeTokens: 0 }));
  });
});

describe("createCostEstimator: cache reads (#359)", () => {
  const priced: HarnessModel[] = [
    {
      id: "cached",
      name: "Cached",
      tier: "balanced",
      price: {
        inputMicrousdPerMTok: 2_000_000,
        outputMicrousdPerMTok: 10_000_000,
        cacheReadMicrousdPerMTok: 100_000,
        cacheWriteMicrousdPerMTok: 2_500_000,
        pricedAt: "2026-12-08",
      },
    },
  ];

  it("a total that splits out its cache reads is priced at the cache-read price", () => {
    const e = createCostEstimator({ models: priced, model: "cached" });
    e.observe({
      kind: "usage",
      inputTokens: 1_000_000,
      outputTokens: 10_000,
      cacheReadTokens: 900_000,
      cacheWriteTokens: 50_000,
      mode: "total",
    });
    expect(e.snapshot()).toEqual({
      costMicrousd: 100_000 + 90_000 + 125_000 + 100_000,
      estimated: true,
      tier: "tokens",
      turns: 0,
      inputTokens: 1_000_000,
      outputTokens: 10_000,
      cacheReadTokens: 900_000,
      cacheWriteTokens: 50_000,
    });
  });

  it("deltas without a split cost full input; the split total then replaces them", () => {
    const e = createCostEstimator({ models: priced, model: "cached" });
    e.observe({ kind: "usage", inputTokens: 500_000, outputTokens: 0, mode: "delta" });
    expect(e.snapshot().costMicrousd).toBe(1_000_000);
    e.observe({
      kind: "usage",
      inputTokens: 100_000,
      outputTokens: 0,
      cacheReadTokens: 80_000,
      mode: "delta",
    });
    expect(e.snapshot().costMicrousd).toBe(1_000_000 + 40_000 + 8_000);
    e.observe({
      kind: "usage",
      inputTokens: 600_000,
      outputTokens: 0,
      cacheReadTokens: 500_000,
      mode: "total",
    });
    expect(e.snapshot()).toMatchObject({
      costMicrousd: 200_000 + 50_000,
      inputTokens: 600_000,
      tier: "tokens",
    });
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
      tier: "requests",
      turns: 0,
      inputTokens: 500_000,
      outputTokens: 20_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    // The harness's total replaces the deltas, and ranks above them.
    e.observe({ kind: "usage", inputTokens: 400_000, outputTokens: 10_000, mode: "total" });
    expect(e.snapshot()).toEqual({
      costMicrousd: 400_000 + 50_000,
      estimated: true,
      tier: "tokens",
      turns: 0,
      inputTokens: 400_000,
      outputTokens: 10_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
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
    e.observe({ kind: "text", messageId: "m1", text: "", delta: true }); // the model answers
    expect(e.snapshot().costMicrousd).toBe(FALLBACK_PRICE.inputMicrousdPerMTok);
    e.observe({ kind: "context", usedTokens: 1000, limitTokens: null });
    e.observe({ kind: "turn", n: 1 });
    expect(e.snapshot().inputTokens).toBe(1000);
  });

  it("tier 3: nothing reached the model (a run refused or failed before it started): no tokens, no cost", () => {
    const e = createCostEstimator({ models: [], model: null });
    e.seed("p".repeat(36_912)); // 9,228 tokens of prompt and instructions
    e.observe({ kind: "conversation", id: "c1" });
    e.observe({
      kind: "error",
      message: "cannot take a computer run yet",
      fatal: true,
      retry: false,
    });
    expect(e.snapshot()).toEqual({
      costMicrousd: 0,
      estimated: true,
      tier: "engine",
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
  });

  // #366: a fatal error without `retry: false` is not a sign the prompt was sent. The kernel's
  // `exitErrorEvent` gives the same shape to a binary that never started, a sandbox that never
  // answered, and a process that died mid-request, so the engine cannot keep a guess for the last
  // without charging the first two. A harness that shows the model at work first (a `usage` per
  // request, a turn, text, a tool, a context size, a result) is charged as before.
  it("tier 3: a fatal error alone cannot tell 'never started' from 'died after sending': no cost", () => {
    const fatal: Extract<HarnessEvent, { kind: "error" }>[] = [
      { kind: "error", message: "could not start crabagent: spawn ENOENT", fatal: true },
      {
        kind: "error",
        message: "could not start crabagent: the sandbox service did not answer, so nothing ran.",
        fatal: true,
      },
      {
        kind: "error",
        message: "crabagent exited without a result (code null, signal SIGKILL)",
        fatal: true,
      },
    ];
    for (const ev of fatal) {
      const e = createCostEstimator({ models, model: "small" });
      e.seed("p".repeat(4000));
      e.observe({ kind: "conversation", id: "c1" });
      e.observe(ev);
      expect(e.snapshot(), ev.message).toMatchObject({ costMicrousd: 0, inputTokens: 0 });
    }
  });

  it("tier 3: any sign of the model at work counts the prompt once", () => {
    const signs: HarnessEvent[] = [
      { kind: "turn", n: 1 },
      { kind: "text", messageId: "m", text: "", delta: true },
      { kind: "tool", callId: "c", name: "Bash", phase: "start", origin: "harness", summary: "" },
      { kind: "context", usedTokens: 1000, limitTokens: null },
      { kind: "result", ok: false, text: "", stopReason: "error" },
    ];
    for (const sign of signs) {
      const e = createCostEstimator({ models, model: "small" });
      e.seed("p".repeat(4000));
      e.observe(sign);
      expect(e.snapshot().inputTokens, sign.kind).toBe(1000);
    }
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

  it("a figure from a better source replaces the engine's guess, even a lower one", () => {
    const m = createRunMeter({ capMicrousd: 10_000_000 });
    m.setOwn(900_000, true, "engine"); // context growth at the fallback price
    expect(m.setOwn(800_000, true, "engine").ownMicrousd).toBe(900_000); // a guess never goes down
    expect(m.setOwn(60_000, true, "requests").ownMicrousd).toBe(60_000); // per-request tokens
    expect(m.setOwn(50_000, true, "requests").ownMicrousd).toBe(60_000);
    expect(m.setOwn(40_000, true, "tokens").ownMicrousd).toBe(40_000); // the harness's total
    expect(m.setOwn(30_000, true, "tokens").ownMicrousd).toBe(40_000);
    expect(m.setOwn(35_000, false, "reported").ownMicrousd).toBe(35_000); // what it was billed
    expect(m.setOwn(30_000, true, "engine").ownMicrousd).toBe(35_000); // a lower guess never lowers it
    expect(m.setOwn(36_000, false, "reported")).toMatchObject({
      ownMicrousd: 36_000,
      spentMicrousd: 36_000,
      estimated: false,
    });
    // A worse source only raises the figure (a fresh-chat retry on top of a billed attempt).
    expect(m.setOwn(50_000, true, "engine")).toMatchObject({
      ownMicrousd: 50_000,
      estimated: true,
    });
  });

  it("after a fresh-chat retry the cap still sees the second attempt's guess", () => {
    const capped: number[] = [];
    const m = createRunMeter({ capMicrousd: 100_000, onCap: (s) => capped.push(s.spentMicrousd) });
    const first = createCostEstimator({ models, model: "small" });
    first.observe({ kind: "cost", microusd: 20_000, mode: "total", estimated: false });
    const s1 = first.snapshot();
    expect(m.setOwn(s1.costMicrousd, s1.estimated, s1.tier).ownMicrousd).toBe(20_000);

    const retry = afterAttempt(s1, createCostEstimator({ models, model: "small" }));
    retry.seed("p".repeat(40_000)); // 10,000 tokens a turn at 1 USD/MTok: 10,000 micro-USD
    for (let n = 1; n <= 20 && capped.length === 0; n++) {
      retry.observe({ kind: "turn", n });
      const s = retry.snapshot();
      expect(s.tier).toBe("engine");
      m.setOwn(s.costMicrousd, s.estimated, s.tier);
    }
    expect(m.state()).toMatchObject({ capped: true, estimated: true });
    expect(capped).toHaveLength(1);
    expect(capped[0]).toBeGreaterThanOrEqual(100_000);
  });

  it("a cap reached on a guess stays reached when a better figure comes in lower", () => {
    const capped: number[] = [];
    const m = createRunMeter({ capMicrousd: 1000, onCap: (s) => capped.push(s.spentMicrousd) });
    expect(m.setOwn(1200, true, "engine").capped).toBe(true);
    expect(m.setOwn(300, true, "tokens")).toMatchObject({ capped: true, spentMicrousd: 300 });
    expect(capped).toEqual([1200]);
  });

  it("a delegated figure that comes in lower is taken off again, never below 0", () => {
    const m = createRunMeter({ capMicrousd: 10_000 });
    m.addDelegated(900);
    expect(m.addDelegated(-700).delegatedMicrousd).toBe(200);
    expect(m.addDelegated(-500).delegatedMicrousd).toBe(0);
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

// #402: a crabagent research run on a provider that gives no cost (any but Anthropic on v0.4.0,
// any but Anthropic and OpenRouter since), with a model polvo has no price for, so the fallback.
// crabagent sends one `usage_update` per model answer (a `context` event), then runs the answer's
// tool calls in parallel; ACP has no model-turn event, so each call is a `turn`.
describe("a run that calls tools in parallel (#402)", () => {
  const CAP = 20_000_000; // $20
  const REQUESTS = 13; // the last one answers in text
  const PARALLEL = 3;
  const usedAt = (i: number) => 20_000 + 5_000 * i; // the context grows with each answer's results

  function research(perRequestUsage: boolean): HarnessEvent[] {
    const out: HarnessEvent[] = [];
    let turn = 0;
    for (let i = 0; i < REQUESTS; i++) {
      out.push({ kind: "context", usedTokens: usedAt(i), limitTokens: 128_000 });
      if (perRequestUsage)
        out.push({ kind: "usage", inputTokens: usedAt(i), outputTokens: 0, mode: "delta" });
      if (i === REQUESTS - 1) {
        out.push({ kind: "text", messageId: "m-last", text: "Nothing to write.", delta: true });
        break;
      }
      for (let k = 0; k < PARALLEL; k++) {
        const callId = `c${i}-${k}`;
        out.push({ kind: "turn", n: ++turn });
        out.push({
          kind: "tool",
          callId,
          name: "search_web",
          phase: "start",
          origin: "app",
          summary: "search",
        });
        out.push({
          kind: "tool",
          callId,
          name: "search_web",
          phase: "end",
          origin: "app",
          summary: "search",
          ok: true,
        });
      }
    }
    return out;
  }

  function play(events: HarnessEvent[]) {
    const e = createCostEstimator({ models: [], model: "kimi-k3" });
    e.seed("p".repeat(40_000));
    const capped: number[] = [];
    const m = createRunMeter({ capMicrousd: CAP, onCap: (s) => capped.push(s.spentMicrousd) });
    for (const ev of events) {
      e.observe(ev);
      const snap = e.snapshot();
      m.setOwn(snap.costMicrousd, snap.estimated, snap.tier);
    }
    return { snap: e.snapshot(), spent: m.state().spentMicrousd, capped: capped.length > 0 };
  }

  let read = 0;
  for (let i = 0; i < REQUESTS; i++) read += usedAt(i);

  it("before: the engine's guess read the whole context once per tool call, and the cap stopped it", () => {
    const { snap, spent, capped } = play(research(false));
    expect(snap.tier).toBe("engine");
    // Every request but the text one charged PARALLEL reads of its context.
    expect(snap.inputTokens).toBeGreaterThanOrEqual(PARALLEL * (read - usedAt(REQUESTS - 1)));
    expect(spent).toBeGreaterThan(CAP);
    expect(capped).toBe(true);
  });

  it("after: each request is read once, from crabagent's own count, as it happens", () => {
    const { snap, spent, capped } = play(research(true));
    expect(snap).toMatchObject({ tier: "requests", inputTokens: read });
    expect(spent).toBe(tokensCost(read, 0, FALLBACK_PRICE));
    expect(capped).toBe(false);
  });

  it("a final total lower than the deltas replaces them, so the stored cost is that of the stored tokens", () => {
    const total = { inputTokens: Math.floor(read / 2), outputTokens: 2_033 };
    const events = research(true);
    events.push({ kind: "usage", ...total, mode: "total" });
    const { snap, spent, capped } = play(events);
    expect(tokensCost(total.inputTokens, total.outputTokens, FALLBACK_PRICE)).toBeLessThan(
      tokensCost(read, 0, FALLBACK_PRICE),
    );
    expect(snap).toMatchObject({ tier: "tokens", ...total });
    expect(spent).toBe(tokensCost(total.inputTokens, total.outputTokens, FALLBACK_PRICE));
    expect(snap.costMicrousd).toBe(spent);
    expect(capped).toBe(false);
  });

  it("a cap reached on the deltas stays reached when a lower total comes in", () => {
    const capAt = tokensCost(read, 0, FALLBACK_PRICE); // the deltas reach it exactly
    const e = createCostEstimator({ models: [], model: "kimi-k3" });
    const capped: number[] = [];
    const m = createRunMeter({ capMicrousd: capAt, onCap: (s) => capped.push(s.spentMicrousd) });
    const total = { inputTokens: Math.floor(read / 2), outputTokens: 0 };
    const events = research(true);
    events.push({ kind: "usage", ...total, mode: "total" });
    for (const ev of events) {
      e.observe(ev);
      const snap = e.snapshot();
      m.setOwn(snap.costMicrousd, snap.estimated, snap.tier);
    }
    expect(m.state()).toMatchObject({
      capped: true,
      ownMicrousd: tokensCost(total.inputTokens, 0, FALLBACK_PRICE),
    });
    expect(capped).toEqual([capAt]);
  });
});
