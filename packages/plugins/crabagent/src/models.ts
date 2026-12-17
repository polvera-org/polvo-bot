// The models crabagent is offered with, per provider. crabagent takes any well-formed model id
// (`session/set_config_option` echoes it verbatim: full ids, no aliases) and the provider decides
// whether it exists, so these lists are suggestions the owner replaces with the plugin's `models`
// setting. The Anthropic ids are the ones crabagent itself lists (`KNOWN_MODELS`); the OpenRouter
// ids are the two crabagent's documentation reports checked live against OpenRouter; the OpenAI
// ids are from OpenAI's pricing page, not checked against an account; the OpenCode Console id is
// an example only. OpenCode Go's id is crab's own default for `opencode-go` (Sandcrab 0.5.0).
//
// Prices (#359): crabagent gives the cost of a run itself for Anthropic (its own list prices) and
// OpenRouter (what OpenRouter says it billed), and only while every request of the session has
// one. Otherwise the engine estimates the cost from the run's tokens and these prices: USD per
// million tokens from each provider's public pricing page, read on CRABAGENT_PRICED_AT, at the
// base tier. OpenAI's models cost twice as much for input past 272K tokens in one request, and
// Haiku 5.5 five times past 100K: the estimate does not see a request's size, and comes in low
// there. Cache writes are at the shortest cache's price (OpenAI 30 minutes, Anthropic 5).
// A model with no price here or in the owner's `modelPrices` gets `UNPRICED`, the engine's high
// fallback ($15 in, $75 out), so the engine's rule (`priceFor`: the most expensive model of the
// list) never estimates it at a cheap listed neighbour's price and its budget stops early.
//
// Context (#644): a model may carry its true context window (`contextWindowTokens`), which polvo
// passes to crabagent, since crabagent assumes 128000 tokens for a model it does not know, and a
// compaction target (`compactAtPct`): the share of the window, after crabagent's 20000-token
// reserve for the answer, at which it compacts the conversation. The owner's `modelContext` lines
// set either per model; the plugin's `compactAt` is the target of a model without one; an agent's
// own target wins over both (`profile.ts`).
import { MODEL_ID, modelIdsFromSetting, modelPriceLines, modelPricesFromSetting, parseModelPriceLine } from "@polvo/base";

import type { HarnessModel } from "@polvo/kernel";

export { modelPricesFromSetting };

export const CRABAGENT_PROVIDERS = ["opencode-go", "opencode", "subq", "openrouter", "openai-compatible", "openai", "anthropic"] as const;
export type CrabagentProvider = (typeof CRABAGENT_PROVIDERS)[number];

/** The default: the provider crabagent was checked live against. */
export const CRABAGENT_DEFAULT_PROVIDER: CrabagentProvider = "openrouter";

/** When the list prices below were read from the providers' pages. */
export const CRABAGENT_PRICED_AT = "2026-12-08";

type Price = NonNullable<HarnessModel["price"]>;

const microusd = (usd: number): number => Math.round(usd * 1_000_000);

/** USD per million tokens: input, output, cache read, cache write. */
const listPrice = (input: number, output: number, cacheRead: number, cacheWrite?: number): Price => ({
  inputMicrousdPerMTok: microusd(input),
  outputMicrousdPerMTok: microusd(output),
  cacheReadMicrousdPerMTok: microusd(cacheRead),
  ...(cacheWrite !== undefined ? { cacheWriteMicrousdPerMTok: microusd(cacheWrite) } : {}),
  pricedAt: CRABAGENT_PRICED_AT,
});

// SubQ lists Savant 1.4 and its alias as free during the public preview.
const SUBQ_PREVIEW_PRICE: Price = { ...listPrice(0, 0, 0), pricedAt: "2026-12-11" };

/**
 * OpenCode Go's list: `GET https://opencode.ai/inference/go/v1/models`, public, read 2026-12-17.
 * Go is a plan with usage limits; its list still gives a USD price per model (`cost.text`), the
 * base tier. polvo estimates a run at that price.
 */
const GO_PRICED_AT = "2026-12-17";

/** SubQ Savant 1.4's context window: "4M tokens" (docs.subq.ai models page, read 2026-12-15). */
export const SUBQ_SAVANT_WINDOW = 4_000_000;

/**
 * crabagent's own compaction target when none is passed: Sandcrab v0.4.2 `DEFAULT_COMPACT_AT_PCT`
 * (`crates/sandcrab-agent/src/engine/context.rs`), a percent of the window less the reserve.
 */
export const CRABAGENT_DEFAULT_COMPACT_AT = 40;

/** A compaction target: a whole percent from 1 to 100 (a number, or text such as `40` or `40%`), else null. */
export function compactAtPct(v: unknown): number | null {
  const t = typeof v === "string" ? v.trim().replace(/\s*%$/, "") : null;
  const n = typeof v === "number" ? v : t && /^\d{1,3}$/.test(t) ? Number(t) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 100 ? n : null;
}

/** A context window in tokens: a whole number in a plausible range, else null. */
export function windowTokens(v: unknown): number | null {
  const t = typeof v === "string" ? v.trim() : null;
  const n = typeof v === "number" ? v : t && /^\d{4,8}$/.test(t) ? Number(t) : NaN;
  return Number.isInteger(n) && n >= 8000 && n <= 10_000_000 ? n : null;
}

export const CRABAGENT_PROVIDER_MODELS: Record<CrabagentProvider, HarnessModel[]> = {
  // Go's model list (GO_PRICED_AT): input, output, cache read, cache write; `limit.context`.
  "opencode-go": [
    {
      id: "kimi-k3.1-pro",
      name: "Kimi K3.1 Pro (OpenCode Go)",
      tier: "balanced",
      price: { ...listPrice(2, 10, 0.2, 2), pricedAt: GO_PRICED_AT },
      contextWindowTokens: 1_048_576,
    },
  ],
  // https://opencode.ai/docs/zen (Kimi K3: input, output, cached read, cached write).
  opencode: [{ id: "kimi-k3", name: "Kimi K3", tier: "balanced", price: listPrice(3, 15, 0.3, 3) }],
  // OpenRouter passes on the vendor's price, and some of its hosts charge less
  // (openrouter.ai/<id>): these are the vendors' own list prices, which err high, if at all.
  openrouter: [
    // https://developers.openai.com/api/docs/pricing (gpt-5.4-nano: no cache-write price).
    { id: "openai/gpt-5.4-nano", name: "GPT-5.4 nano (OpenRouter)", tier: "fast", price: listPrice(0.2, 1.25, 0.02) },
    // https://platform.claude.com/docs/en/about-claude/pricing (Haiku 5.5, prompts up to 100K).
    { id: "anthropic/claude-haiku-5.5", name: "Claude Haiku 5.5 (OpenRouter)", tier: "fast", price: listPrice(0.1, 0.5, 0.01, 0.125) },
  ],
  // https://docs.subq.ai/using-the-api/models/
  subq: [
    { id: "subq-savant-1.4", name: "SubQ Savant 1.4", tier: "balanced", price: SUBQ_PREVIEW_PRICE, contextWindowTokens: SUBQ_SAVANT_WINDOW },
    { id: "subq-savant-latest", name: "SubQ Savant latest", tier: "balanced", price: SUBQ_PREVIEW_PRICE, contextWindowTokens: SUBQ_SAVANT_WINDOW },
  ],
  // No list: the server behind the base URL has its own ids, and its own prices (`modelPrices`).
  "openai-compatible": [],
  // The OpenAI API over Responses. https://developers.openai.com/api/docs/pricing, standard tier,
  // short context (up to 272K input tokens).
  openai: [
    { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", tier: "balanced", price: listPrice(2, 10, 0.1, 2.5) },
    { id: "gpt-6-luna", name: "GPT-6 Luna", tier: "fast", price: listPrice(0.1, 0.5, 0.01, 0.125) },
    { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", tier: "deep", price: listPrice(8, 40, 0.4, 10) },
  ],
  // https://platform.claude.com/docs/en/about-claude/pricing (base input, output, cache hits,
  // 5-minute cache writes).
  anthropic: [
    { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", tier: "balanced", price: listPrice(2, 10, 0.1, 2.5) },
    { id: "claude-opus-5-5", name: "Claude Opus 5.5", tier: "deep", price: listPrice(4, 20, 0.2, 5) },
    { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", tier: "fast", price: listPrice(0.1, 0.5, 0.01, 0.125) },
    { id: "claude-fable-5-2", name: "Claude Fable 5.2", tier: "deep", price: listPrice(8, 40, 0.2, 10) },
  ],
};

/**
 * The price of a model with neither a list price nor the owner's: the engine's `FALLBACK_PRICE`
 * ($15 in, $75 out per million tokens), deliberately high so its budget stops early, not late.
 */
const UNPRICED: Price = { inputMicrousdPerMTok: 15_000_000, outputMicrousdPerMTok: 75_000_000, pricedAt: "no price known" };

/** What the owner should fix in `modelPrices`: lines not read, prices for a model not in `models`. */
export function modelPriceProblems(value: unknown, models: readonly HarnessModel[]): string[] {
  const out: string[] = [];
  const ids = new Set(models.map((m) => m.id));
  for (const line of modelPriceLines(value)) {
    const read = parseModelPriceLine(line);
    if (!read) out.push(`Model prices: "${line}" is not "model = input / output" in USD per million tokens.`);
    else if (!ids.has(read[0])) out.push(`Model prices: "${read[0]}" is not one of the models, so its price is not used.`);
  }
  return out;
}

/** What the owner gave a model in `modelContext`: its window, its target, or both. */
export interface ModelContext {
  contextWindowTokens?: number;
  compactAtPct?: number;
}

/** One `id = window / target%` line (either part alone, in either order), or null. */
export function parseModelContextLine(line: string): [string, ModelContext] | null {
  const eq = line.indexOf("=");
  if (eq < 0) return null;
  const id = line.slice(0, eq).trim();
  const parts = line.slice(eq + 1).split("/").map((p) => p.trim());
  if (!MODEL_ID.test(id) || parts.length > 2) return null;
  const out: ModelContext = {};
  for (const part of parts) {
    if (part.endsWith("%")) {
      const pct = compactAtPct(part);
      if (pct === null || out.compactAtPct !== undefined) return null;
      out.compactAtPct = pct;
    } else {
      const window = windowTokens(part);
      if (window === null || out.contextWindowTokens !== undefined) return null;
      out.contextWindowTokens = window;
    }
  }
  return [id, out];
}

/** The `modelContext` setting: lines separated by `;` or line breaks, the last line for an id winning. */
export function modelContextFromSetting(value: unknown): Map<string, ModelContext> {
  const out = new Map<string, ModelContext>();
  for (const line of modelPriceLines(value)) {
    const read = parseModelContextLine(line);
    if (read) out.set(read[0], read[1]);
  }
  return out;
}

/** What the owner should fix in `modelContext`: lines not read, lines for a model not in `models`. */
export function modelContextProblems(value: unknown, models: readonly HarnessModel[]): string[] {
  const out: string[] = [];
  const ids = new Set(models.map((m) => m.id));
  for (const line of modelPriceLines(value)) {
    const read = parseModelContextLine(line);
    if (!read)
      out.push(`Model context: "${line}" is not "model = window / target%" (window in tokens, target a whole percent from 1 to 100).`);
    else if (!ids.has(read[0])) out.push(`Model context: "${read[0]}" is not one of the models, so its line is not used.`);
  }
  return out;
}

/** The owner's context settings: `modelContext` lines, and the plugin's `compactAt` for a model with no target of its own. */
export interface ModelContextSettings {
  context?: unknown;
  compactAt?: number | null;
}

/**
 * The `models` setting: ids separated by commas or line breaks, in the owner's order, each once.
 * An id that is not a model id's shape is dropped. Empty: the provider's own list. `prices` (the
 * `modelPrices` setting) replaces a listed model's price and prices an id the owner typed; an id
 * with neither gets `UNPRICED`, never a cheaper listed model's price. Every model carries a
 * compaction target: its `modelContext` line's, else `compactAt`, else crabagent's own default;
 * and a window when its line or the list gives one.
 */
export function modelsFromSetting(
  value: unknown,
  provider: CrabagentProvider,
  prices?: unknown,
  context: ModelContextSettings = {},
): HarnessModel[] {
  const own = modelIdsFromSetting(value);
  const owner = modelPricesFromSetting(prices);
  const lines = modelContextFromSetting(context.context);
  const target = compactAtPct(context.compactAt) ?? CRABAGENT_DEFAULT_COMPACT_AT;
  const shaped = (m: HarnessModel): HarnessModel => {
    const line = lines.get(m.id) ?? {};
    const window = line.contextWindowTokens ?? m.contextWindowTokens;
    return {
      ...m,
      price: { ...(owner.get(m.id) ?? m.price ?? UNPRICED) },
      ...(window !== undefined ? { contextWindowTokens: window } : {}),
      compactAtPct: line.compactAtPct ?? m.compactAtPct ?? target,
    };
  };
  if (own.length === 0) return CRABAGENT_PROVIDER_MODELS[provider].map(shaped);
  const known = new Map(CRABAGENT_PROVIDER_MODELS[provider].map((m) => [m.id, m]));
  return own.map((id) => shaped(known.get(id) ?? { id, name: id, tier: "balanced" as const }));
}
