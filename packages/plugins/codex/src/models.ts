// The models Codex offers. The ids are the adapter's `model` config option values, which is what
// `session/set_config_option` takes and echoes: the list a ChatGPT login saw on the VPS on
// 25 November 2026 (spike 3, adapter 2.12.0, Codex 0.171.0). The adapter's default was
// `gpt-6.2-sol`. Reasoning effort is a separate option (`reasoning_effort`); polvo leaves it at
// the model's own default. Unpriced on purpose: OpenAI's list prices for these were not checked,
// and Codex reports no cost, so the engine estimates with the most expensive price it knows.
// Context windows are left out: `usage_update` reports the window itself (`size`).
import type { HarnessModel } from "@polvo/kernel";

export const CODEX_DEFAULT_MODEL = "gpt-6.2-sol";

export const CODEX_MODELS: HarnessModel[] = [
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", tier: "balanced" },
  { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", tier: "deep" },
  { id: "gpt-6.1-terra", name: "GPT-6.1 Terra", tier: "balanced" },
  { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", tier: "balanced" },
  { id: "gpt-6-astra", name: "GPT-6 Astra", tier: "deep" },
  { id: "gpt-6-sol", name: "GPT-6 Sol", tier: "balanced" },
  { id: "gpt-6-luna", name: "GPT-6 Luna", tier: "fast" },
  { id: "gpt-5.6-sol", name: "GPT-5.6 Sol", tier: "balanced" },
  { id: "gpt-5.6-terra", name: "GPT-5.6 Terra", tier: "balanced" },
  { id: "gpt-5.6-luna", name: "GPT-5.6 Luna", tier: "fast" },
];
