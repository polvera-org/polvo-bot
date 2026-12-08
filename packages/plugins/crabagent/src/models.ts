// The models crabagent is offered with, per provider. crabagent takes any well-formed model id
// (`session/set_config_option` echoes it verbatim: full ids, no aliases) and the provider decides
// whether it exists, so these lists are suggestions the owner replaces with the plugin's `models`
// setting. The Anthropic ids are the ones crabagent itself lists (`KNOWN_MODELS`); the OpenRouter
// ids are the two crabagent's documentation reports checked live against OpenRouter; the OpenAI
// ids are from OpenAI's pricing page, not checked against an account; the OpenCode id is an
// example only (crabagent's `opencode` preset is built from docs and not verified).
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
import type { HarnessModel } from "@polvo/kernel";

export const CRABAGENT_PROVIDERS = ["opencode", "openrouter", "openai-compatible", "openai", "anthropic"] as const;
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

export const CRABAGENT_PROVIDER_MODELS: Record<CrabagentProvider, HarnessModel[]> = {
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

/** A model id as a provider takes it: no space, no control character, not empty. */
const MODEL_ID = /^[\w.:/@+-]{1,200}$/;

/** Where an owner's price came from, in `price.pricedAt`: the setting has no date. */
const OWNER_PRICED = "plugin setting";
/**
 * The price of a model with neither a list price nor the owner's: the engine's `FALLBACK_PRICE`
 * ($15 in, $75 out per million tokens), deliberately high so its budget stops early, not late.
 */
const UNPRICED: Price = { inputMicrousdPerMTok: 15_000_000, outputMicrousdPerMTok: 75_000_000, pricedAt: "no price known" };

/** USD per million tokens, plain decimal. Above this it is a typo, not a price. */
const USD = /^\d{1,5}(?:\.\d{1,6})?$/;
const MAX_USD = 10_000;

const linesOf = (value: unknown): string[] =>
  typeof value === "string" ? value.split(/[\n;]/).map((s) => s.trim()).filter(Boolean) : [];

/** One `id = input / output [/ cache read [/ cache write]]` line, or null. */
function priceLine(line: string): [string, Price] | null {
  const eq = line.indexOf("=");
  if (eq < 0) return null;
  const id = line.slice(0, eq).trim();
  const parts = line.slice(eq + 1).split("/").map((s) => s.trim());
  if (!MODEL_ID.test(id) || parts.length < 2 || parts.length > 4) return null;
  if (!parts.every((p) => USD.test(p) && Number(p) <= MAX_USD)) return null;
  const [input, output, read, write] = parts.map(Number);
  return [
    id,
    {
      inputMicrousdPerMTok: microusd(input!),
      outputMicrousdPerMTok: microusd(output!),
      ...(read !== undefined ? { cacheReadMicrousdPerMTok: microusd(read) } : {}),
      ...(write !== undefined ? { cacheWriteMicrousdPerMTok: microusd(write) } : {}),
      pricedAt: OWNER_PRICED,
    },
  ];
}

/**
 * The `modelPrices` setting: one `model = input / output [/ cache read [/ cache write]]` per line
 * (or separated by `;`), in USD per million tokens. The last line for an id counts; a line that is
 * not one is dropped (`modelPriceProblems` says which).
 */
export function modelPricesFromSetting(value: unknown): Map<string, Price> {
  const prices = new Map<string, Price>();
  for (const line of linesOf(value)) {
    const read = priceLine(line);
    if (read) prices.set(read[0], read[1]);
  }
  return prices;
}

/** What the owner should fix in `modelPrices`: lines not read, prices for a model not in `models`. */
export function modelPriceProblems(value: unknown, models: readonly HarnessModel[]): string[] {
  const out: string[] = [];
  const ids = new Set(models.map((m) => m.id));
  for (const line of linesOf(value)) {
    const read = priceLine(line);
    if (!read) out.push(`Model prices: "${line}" is not "model = input / output" in USD per million tokens.`);
    else if (!ids.has(read[0])) out.push(`Model prices: "${read[0]}" is not one of the models, so its price is not used.`);
  }
  return out;
}

/**
 * The `models` setting: ids separated by commas or line breaks, in the owner's order, each once.
 * An id that is not a model id's shape is dropped. Empty: the provider's own list. `prices` (the
 * `modelPrices` setting) replaces a listed model's price and prices an id the owner typed; an id
 * with neither gets `UNPRICED`, never a cheaper listed model's price.
 */
export function modelsFromSetting(value: unknown, provider: CrabagentProvider, prices?: unknown): HarnessModel[] {
  const ids = typeof value === "string" ? value.split(/[\n,]/).map((s) => s.trim()) : [];
  const own = [...new Set(ids.filter((id) => MODEL_ID.test(id)))];
  const owner = modelPricesFromSetting(prices);
  const priced = (m: HarnessModel): HarnessModel => ({ ...m, price: { ...(owner.get(m.id) ?? m.price ?? UNPRICED) } });
  if (own.length === 0) return CRABAGENT_PROVIDER_MODELS[provider].map(priced);
  const known = new Map(CRABAGENT_PROVIDER_MODELS[provider].map((m) => [m.id, m]));
  return own.map((id) => priced(known.get(id) ?? { id, name: id, tier: "balanced" as const }));
}
