// The models crabagent is offered with, per provider. crabagent takes any well-formed model id
// (`session/set_config_option` echoes it verbatim: full ids, no aliases) and the provider decides
// whether it exists, so these lists are suggestions the owner replaces with the plugin's `models`
// setting. The Anthropic ids are the ones crabagent itself lists (`KNOWN_MODELS`); the OpenRouter
// ids are the two crabagent's documentation reports checked live against OpenRouter; the OpenCode id
// is an example only (crabagent's `opencode` preset is built from docs and not verified). Unpriced: crabagent gives the cost of a run itself (Anthropic's list
// prices, what OpenRouter says it billed), and for any other provider the engine estimates.
import type { HarnessModel } from "@polvo/kernel";

export const CRABAGENT_PROVIDERS = ["opencode", "openrouter", "openai-compatible", "openai", "anthropic"] as const;
export type CrabagentProvider = (typeof CRABAGENT_PROVIDERS)[number];

/** The default: the provider crabagent was checked live against. */
export const CRABAGENT_DEFAULT_PROVIDER: CrabagentProvider = "openrouter";

export const CRABAGENT_PROVIDER_MODELS: Record<CrabagentProvider, HarnessModel[]> = {
  opencode: [{ id: "kimi-k3", name: "Kimi K3", tier: "balanced" }],
  openrouter: [
    { id: "openai/gpt-5.4-nano", name: "GPT-5.4 nano (OpenRouter)", tier: "fast" },
    { id: "anthropic/claude-haiku-5.5", name: "Claude Haiku 5.5 (OpenRouter)", tier: "fast" },
  ],
  // No list: the server behind the base URL has its own ids.
  "openai-compatible": [],
  // The OpenAI API over Responses. No list: the ids were not checked against the account's.
  openai: [],
  anthropic: [
    { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", tier: "balanced" },
    { id: "claude-opus-5-5", name: "Claude Opus 5.5", tier: "deep" },
    { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", tier: "fast" },
    { id: "claude-fable-5-2", name: "Claude Fable 5.2", tier: "deep" },
  ],
};

/** A model id as a provider takes it: no space, no control character, not empty. */
const MODEL_ID = /^[\w.:/@+-]{1,200}$/;

/**
 * The `models` setting: ids separated by commas or line breaks, in the owner's order, each once.
 * An id that is not a model id's shape is dropped. Empty: the provider's own list.
 */
export function modelsFromSetting(value: unknown, provider: CrabagentProvider): HarnessModel[] {
  const ids = typeof value === "string" ? value.split(/[\n,]/).map((s) => s.trim()) : [];
  const own = [...new Set(ids.filter((id) => MODEL_ID.test(id)))];
  if (own.length === 0) return CRABAGENT_PROVIDER_MODELS[provider].map((m) => ({ ...m }));
  const known = new Map(CRABAGENT_PROVIDER_MODELS[provider].map((m) => [m.id, m]));
  return own.map((id) => ({ ...(known.get(id) ?? { id, name: id, tier: "balanced" as const }) }));
}
