// The models crabagent is offered with and their prices (#359): the list prices the engine's
// estimate uses where crabagent gives no cost, and the owner's own prices from the plugin setting.
import { describe, expect, it } from "vitest";

import { harnessModelSchema } from "@polvo/kernel";

import {
  CRABAGENT_DEFAULT_COMPACT_AT,
  CRABAGENT_PRICED_AT,
  CRABAGENT_PROVIDER_MODELS,
  CRABAGENT_PROVIDERS,
  compactAtPct,
  modelContextFromSetting,
  modelContextProblems,
  modelPriceProblems,
  modelPricesFromSetting,
  modelsFromSetting,
} from "../src/models.js";

const usd = (n: number) => Math.round(n * 1_000_000);
/** A model with neither a list price nor the owner's: the engine's high fallback. */
const UNPRICED = { inputMicrousdPerMTok: usd(15), outputMicrousdPerMTok: usd(75), pricedAt: "no price known" };

describe("list prices", () => {
  it("every listed model has a dated price, cache reads below input, and is a valid harness model", () => {
    for (const provider of CRABAGENT_PROVIDERS) {
      for (const m of CRABAGENT_PROVIDER_MODELS[provider]) {
        expect(harnessModelSchema.parse(m)).toEqual(m);
        expect(m.price, m.id).toBeDefined();
        if (provider === "subq") {
          expect(m.price).toEqual({
            inputMicrousdPerMTok: 0,
            outputMicrousdPerMTok: 0,
            cacheReadMicrousdPerMTok: 0,
            pricedAt: "2026-12-11",
          });
          continue;
        }
        // Go's price is read from its own model list, on its own date (#766).
        expect(m.price!.pricedAt).toBe(provider === "opencode-go" ? "2026-12-17" : CRABAGENT_PRICED_AT);
        expect(m.price!.cacheReadMicrousdPerMTok, m.id).toBeLessThan(m.price!.inputMicrousdPerMTok);
      }
    }
  });

  it("OpenAI has a list now, its default first, at OpenAI's list prices", () => {
    expect(CRABAGENT_PROVIDER_MODELS.openai.map((m) => m.id)).toEqual(["gpt-6.2-sol", "gpt-6-luna", "gpt-6.2-astra"]);
    expect(CRABAGENT_PROVIDER_MODELS.openai[0]!.price).toEqual({
      inputMicrousdPerMTok: usd(2),
      outputMicrousdPerMTok: usd(10),
      cacheReadMicrousdPerMTok: usd(0.1),
      cacheWriteMicrousdPerMTok: usd(2.5),
      pricedAt: CRABAGENT_PRICED_AT,
    });
  });

  it("OpenCode Go lists crab's default model, at the price and window of Go's own model list (#766)", () => {
    const [first, ...rest] = modelsFromSetting("", "opencode-go");
    expect(rest).toEqual([]);
    expect(first).toMatchObject({
      id: "kimi-k3.1-pro",
      contextWindowTokens: 1_048_576,
      price: {
        inputMicrousdPerMTok: 2_000_000,
        outputMicrousdPerMTok: 10_000_000,
        cacheReadMicrousdPerMTok: 200_000,
        cacheWriteMicrousdPerMTok: 2_000_000,
        pricedAt: "2026-12-17",
      },
    });
  });

  it("an OpenAI-compatible server has no list, so nothing is priced for it", () => {
    expect(CRABAGENT_PROVIDER_MODELS["openai-compatible"]).toEqual([]);
  });

  it("a listed id the owner names keeps its price; one the owner typed has none", () => {
    const models = modelsFromSetting("gpt-6-luna, my-finetune", "openai");
    expect(models[0]!.price).toEqual(CRABAGENT_PROVIDER_MODELS.openai[1]!.price);
    // No known price: the typed id carries the high stand-in, marked as such, not a listed one.
    expect(models[1]).toEqual({
      id: "my-finetune",
      name: "my-finetune",
      tier: "balanced",
      price: UNPRICED,
      compactAtPct: CRABAGENT_DEFAULT_COMPACT_AT,
    });
  });

  // The engine's `priceFor` prices a model by its own price first, so a model that carries one is
  // never estimated at a neighbour's: every model the setting gives must carry one.
  it("an unpriced id next to a cheap listed one is priced at $15 / $75, not at the cheap price", () => {
    const models = modelsFromSetting("gpt-6-luna, unknown-x", "openai");
    expect(models.every((m) => m.price !== undefined)).toBe(true);
    expect(models[1]!.price).toEqual({ inputMicrousdPerMTok: usd(15), outputMicrousdPerMTok: usd(75), pricedAt: "no price known" });
    expect(models[0]!.price).toEqual(CRABAGENT_PROVIDER_MODELS.openai[1]!.price);
    // OpenRouter without `runCostUsd`: an Opus-class id beside nano is not priced at nano's price.
    const routed = modelsFromSetting("openai/gpt-5.4-nano, anthropic/claude-opus-x", "openrouter");
    expect(routed[1]!.price).toEqual(UNPRICED);
    expect(harnessModelSchema.parse(routed[1])).toEqual(routed[1]);
    // An OpenAI-compatible server with no prices at all: every id at the same high price.
    expect(modelsFromSetting("local-a, local-b", "openai-compatible").map((m) => m.price)).toEqual([UNPRICED, UNPRICED]);
  });
});

describe("the owner's model prices", () => {
  it("reads `id = input / output [/ cache read [/ cache write]]` in USD per million tokens", () => {
    const prices = modelPricesFromSetting("a = 1 / 2\nb=0.5/2/0.05 ; c = 3 / 15 / 0.3 / 3.75\n\n");
    expect(Object.fromEntries(prices)).toEqual({
      a: { inputMicrousdPerMTok: usd(1), outputMicrousdPerMTok: usd(2), pricedAt: "plugin setting" },
      b: { inputMicrousdPerMTok: usd(0.5), outputMicrousdPerMTok: usd(2), cacheReadMicrousdPerMTok: usd(0.05), pricedAt: "plugin setting" },
      c: {
        inputMicrousdPerMTok: usd(3),
        outputMicrousdPerMTok: usd(15),
        cacheReadMicrousdPerMTok: usd(0.3),
        cacheWriteMicrousdPerMTok: usd(3.75),
        pricedAt: "plugin setting",
      },
    });
  });

  it("takes ids as the models setting does (`:`, `/`, `@`), a free model at 0, and the last line for an id", () => {
    const prices = modelPricesFromSetting("qwen3:8b = 0 / 0\nvendor/model@v2 = 1 / 1\nqwen3:8b = 0.1 / 0.2");
    expect(prices.get("qwen3:8b")).toMatchObject({ inputMicrousdPerMTok: usd(0.1), outputMicrousdPerMTok: usd(0.2) });
    expect(prices.get("vendor/model@v2")).toMatchObject({ inputMicrousdPerMTok: usd(1) });
  });

  it("drops a line it cannot read, and says which", () => {
    const value = "a = 1\nb = one / two\nc = -1 / 2\nd = 1 / 2 / 3 / 4 / 5\nbad id = 1 / 2\ne = 1e9 / 1\nok = 1 / 2";
    expect([...modelPricesFromSetting(value).keys()]).toEqual(["ok"]);
    expect(modelPriceProblems(value, [{ id: "ok", name: "ok", tier: "balanced" }])).toEqual([
      'Model prices: "a = 1" is not "model = input / output" in USD per million tokens.',
      'Model prices: "b = one / two" is not "model = input / output" in USD per million tokens.',
      'Model prices: "c = -1 / 2" is not "model = input / output" in USD per million tokens.',
      'Model prices: "d = 1 / 2 / 3 / 4 / 5" is not "model = input / output" in USD per million tokens.',
      'Model prices: "bad id = 1 / 2" is not "model = input / output" in USD per million tokens.',
      'Model prices: "e = 1e9 / 1" is not "model = input / output" in USD per million tokens.',
    ]);
  });

  it("says when a price names a model that is not in the list", () => {
    const models = modelsFromSetting("local-a", "openai-compatible");
    expect(modelPriceProblems("local-a = 1 / 2\nlocal-b = 1 / 2", models)).toEqual([
      'Model prices: "local-b" is not one of the models, so its price is not used.',
    ]);
    expect(modelPriceProblems(undefined, models)).toEqual([]);
  });

  it("replaces a listed price, and prices an id the owner typed", () => {
    const models = modelsFromSetting("gpt-6-luna, my-finetune", "openai", "gpt-6-luna = 0.05 / 0.25\nmy-finetune = 0.3 / 1.2 / 0.03");
    expect(models[0]!.price).toEqual({ inputMicrousdPerMTok: usd(0.05), outputMicrousdPerMTok: usd(0.25), pricedAt: "plugin setting" });
    expect(models[1]!.price).toMatchObject({ inputMicrousdPerMTok: usd(0.3), cacheReadMicrousdPerMTok: usd(0.03) });
    // The provider's own list is priced too when the models setting is empty.
    expect(modelsFromSetting("", "openai", "gpt-6.2-astra = 1 / 1")[2]!.price).toMatchObject({ inputMicrousdPerMTok: usd(1) });
  });
});

describe("context windows and compaction targets (#644)", () => {
  it("the SubQ Savant models carry their true 4M-token window, not crabagent's 128000 fallback", () => {
    for (const m of CRABAGENT_PROVIDER_MODELS.subq) expect(m.contextWindowTokens, m.id).toBe(4_000_000);
    expect(modelsFromSetting(undefined, "subq").map((m) => [m.id, m.contextWindowTokens])).toEqual([
      ["subq-savant-1.4", 4_000_000],
      ["subq-savant-latest", 4_000_000],
    ]);
  });

  it("crabagent's own default is 40 % (Sandcrab v0.4.2 `DEFAULT_COMPACT_AT_PCT`), and every model carries a target", () => {
    expect(CRABAGENT_DEFAULT_COMPACT_AT).toBe(40);
    for (const provider of CRABAGENT_PROVIDERS)
      for (const m of modelsFromSetting(undefined, provider)) {
        expect(m.compactAtPct, m.id).toBe(CRABAGENT_DEFAULT_COMPACT_AT);
        expect(harnessModelSchema.parse(m)).toEqual(m);
      }
  });

  it("a target is a whole percent from 1 to 100; anything else is not one", () => {
    expect(compactAtPct(1)).toBe(1);
    expect(compactAtPct(100)).toBe(100);
    expect(compactAtPct(" 40 ")).toBe(40);
    expect(compactAtPct("40%")).toBe(40);
    for (const v of [0, 101, 40.5, -1, "0", "101", "4O", "", "40.5", null, undefined, Number.NaN, Infinity])
      expect(compactAtPct(v), String(v)).toBeNull();
  });

  it("reads `model = window / target%`, either part alone, and the last line for an id", () => {
    const read = modelContextFromSetting("a = 1000000 / 40%\nb = 25%; c = 200000\nc=300000 /90 %");
    expect(Object.fromEntries(read)).toEqual({
      a: { contextWindowTokens: 1_000_000, compactAtPct: 40 },
      b: { compactAtPct: 25 },
      c: { contextWindowTokens: 300_000, compactAtPct: 90 },
    });
  });

  it("drops a line it cannot read, and says which", () => {
    const value = "a = 0%\nb = 101%\nc = 12\nd = 40% / 50%\ne = 1 / 2 / 3\nbad id = 40%\nf =\nok = 40%";
    expect([...modelContextFromSetting(value).keys()]).toEqual(["ok"]);
    const shape = (line: string) =>
      `Model context: "${line}" is not "model = window / target%" (window in tokens, target a whole percent from 1 to 100).`;
    expect(modelContextProblems(value, [{ id: "ok", name: "ok", tier: "balanced" }])).toEqual(
      ["a = 0%", "b = 101%", "c = 12", "d = 40% / 50%", "e = 1 / 2 / 3", "bad id = 40%", "f ="].map(shape),
    );
    expect(modelContextProblems("gone = 40%", [{ id: "ok", name: "ok", tier: "balanced" }])).toEqual([
      'Model context: "gone" is not one of the models, so its line is not used.',
    ]);
  });

  it("a model's line wins over the list's window and the plugin's default target", () => {
    const models = modelsFromSetting("subq-savant-1.4, my-own", "subq", undefined, {
      context: "subq-savant-1.4 = 3500000 / 30%\nmy-own = 64000",
      compactAt: 55,
    });
    expect(models.map((m) => [m.id, m.contextWindowTokens, m.compactAtPct])).toEqual([
      ["subq-savant-1.4", 3_500_000, 30],
      ["my-own", 64_000, 55],
    ]);
    // The list itself is never changed.
    expect(CRABAGENT_PROVIDER_MODELS.subq[0]!.contextWindowTokens).toBe(4_000_000);
  });
});
