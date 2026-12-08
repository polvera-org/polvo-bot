// The models polvo offers per provider, and the models.json that sends a run's model traffic
// through the proxy. Ids, prices and context windows are pi 1.8.0's own catalog
// (`@earendil-works/pi-ai` `dist/providers/data/<provider>.json`, read 2026-12-07). pi reports no
// cost polvo trusts (`capabilities.cost: "none"`), so the engine prices each run's `usage` with
// these. Prices are the base tier: OpenAI's models and Haiku 5.5 cost more past a long input
// (272K and 100K tokens), which the estimate does not see.
import type { HarnessModel } from "@polvo/kernel";

import { PiError } from "./errors.js";
import { PI_KEY_PLACEHOLDER, PI_PROVIDERS, type PiProviderId } from "./providers.js";

const PRICED_AT = "2026-12-07";
const usd = (input: number, output: number): NonNullable<HarnessModel["price"]> => ({
  inputMicrousdPerMTok: Math.round(input * 1_000_000),
  outputMicrousdPerMTok: Math.round(output * 1_000_000),
  pricedAt: PRICED_AT,
});

export const PI_MODELS: Readonly<Record<PiProviderId, readonly HarnessModel[]>> = {
  anthropic: [
    {
      id: "claude-fable-5-2",
      name: "Claude Fable 5.2",
      tier: "deep",
      price: usd(8, 40),
      contextWindowTokens: 1_000_000,
    },
    {
      id: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      tier: "deep",
      price: usd(4, 20),
      contextWindowTokens: 1_000_000,
    },
    {
      id: "claude-sonnet-5-5",
      name: "Claude Sonnet 5.5",
      tier: "balanced",
      price: usd(2, 10),
      contextWindowTokens: 1_000_000,
    },
    {
      id: "claude-haiku-5-5",
      name: "Claude Haiku 5.5",
      tier: "fast",
      price: usd(0.1, 0.5),
      contextWindowTokens: 1_000_000,
    },
  ],
  openai: [
    {
      id: "gpt-6.2-astra",
      name: "GPT-6.2 Astra",
      tier: "deep",
      price: usd(8, 40),
      contextWindowTokens: 272_000,
    },
    {
      id: "gpt-6.2-sol",
      name: "GPT-6.2 Sol",
      tier: "balanced",
      price: usd(2, 10),
      contextWindowTokens: 272_000,
    },
    {
      id: "gpt-6-luna",
      name: "GPT-6 Luna",
      tier: "fast",
      price: usd(0.1, 0.5),
      contextWindowTokens: 272_000,
    },
  ],
  openrouter: [
    {
      id: "anthropic/claude-opus-5.5",
      name: "Claude Opus 5.5 (OpenRouter)",
      tier: "deep",
      price: usd(4, 20),
      contextWindowTokens: 1_000_000,
    },
    {
      id: "anthropic/claude-sonnet-5.5",
      name: "Claude Sonnet 5.5 (OpenRouter)",
      tier: "balanced",
      price: usd(2, 10),
      contextWindowTokens: 1_000_000,
    },
    {
      id: "openai/gpt-6.2-sol",
      name: "GPT-6.2 Sol (OpenRouter)",
      tier: "balanced",
      price: usd(2, 10),
      contextWindowTokens: 1_050_000,
    },
    {
      id: "openai/gpt-6-luna",
      name: "GPT-6 Luna (OpenRouter)",
      tier: "fast",
      price: usd(0.1, 0.5),
      contextWindowTokens: 1_050_000,
    },
  ],
};

/** The model a run of each provider gets when it names none. */
export const PI_DEFAULT_MODELS: Readonly<Record<PiProviderId, string>> = {
  anthropic: "claude-sonnet-5-5",
  openai: "gpt-6.2-sol",
  openrouter: "anthropic/claude-sonnet-5.5",
};

/** pi's `--model` value: `<provider>/<id>`. */
export function piModelRef(provider: PiProviderId, modelId: string): string {
  return `${provider}/${modelId}`;
}

/** The proxy URL without a trailing slash; refuses anything but a plain http(s) origin and path. */
function proxyBase(proxyUrl: string): string {
  let u: URL;
  try {
    u = new URL(proxyUrl);
  } catch (err) {
    throw new PiError("provider", "The model proxy's URL is not a URL.", { cause: err });
  }
  if (
    (u.protocol !== "http:" && u.protocol !== "https:") ||
    u.search ||
    u.hash ||
    u.username ||
    u.password
  )
    throw new PiError(
      "provider",
      "The model proxy's URL must be plain http(s), with no query or credentials.",
    );
  return `${u.origin}${u.pathname}`.replace(/\/+$/, "");
}

/**
 * pi's `<agent-dir>/models.json` for a run whose model traffic goes through the proxy. It changes
 * pi's built-in provider of the same id: its `baseUrl` becomes the proxy, and its key is a
 * placeholder (`PI_KEY_PLACEHOLDER`), never the proxy's per-run token: polvo's gate sets the token's
 * headers on each request (#367), so neither the file nor pi's env holds it. For OpenRouter every model is declared
 * on Chat Completions (`declareModels`), with the provider's `compat` (OpenRouter's thinking format,
 * which pi otherwise detects from the host name the proxy hides).
 */
export function modelsJsonFor(
  provider: PiProviderId,
  proxyUrl: string,
  models: readonly HarnessModel[],
): string {
  const p = PI_PROVIDERS[provider];
  const entry: Record<string, unknown> = {
    baseUrl: `${proxyBase(proxyUrl)}${p.proxyPath}`,
    apiKey: PI_KEY_PLACEHOLDER,
  };
  if (p.compat) entry.compat = { ...p.compat };
  if (p.declareModels)
    entry.models = models.map((m) => ({
      id: m.id,
      name: m.name,
      api: p.api,
      reasoning: true,
      input: ["text", "image"],
      ...(m.contextWindowTokens ? { contextWindow: m.contextWindowTokens } : {}),
    }));
  return JSON.stringify({ providers: { [provider]: entry } });
}

/**
 * pi's models.json for a run that talks to the provider itself (no proxy): pi's built-in provider
 * with the placeholder key, so the key never sits in pi's env; the gate sets it on each request.
 */
export function directModelsJsonFor(provider: PiProviderId): string {
  return JSON.stringify({ providers: { [provider]: { apiKey: PI_KEY_PLACEHOLDER } } });
}
