// Models `--model` accepts. cursor-agent 2025.09.12 has no command that lists them; these three
// are the examples its own `--help` gives ("e.g., gpt-5, sonnet-4, sonnet-4-thinking"), and
// `gpt-5` is the default its bundle ships. Newer versions have `--list-models` / `models`, which
// should replace this list once a signed-in CLI is available to check.
//
// Prices: the providers' public API list prices per million tokens (Anthropic Sonnet 4, OpenAI
// GPT-5), in micro-USD. Cursor reports no cost, so the engine estimates with these. They are an
// API-equivalent figure, not what a Cursor subscription bills. Context windows are the
// providers' published input limits, used only as a ceiling for the engine.
import type { HarnessModel } from "@polvo/kernel";

const PRICED_AT = "2025-09-12";
const usd = (n: number) => Math.round(n * 1_000_000);

export const CURSOR_MODELS: HarnessModel[] = [
  {
    id: "sonnet-4",
    name: "Claude Sonnet 4 (Cursor)",
    tier: "balanced",
    contextWindowTokens: 200_000,
    price: { inputMicrousdPerMTok: usd(3), outputMicrousdPerMTok: usd(15), pricedAt: PRICED_AT },
  },
  {
    id: "sonnet-4-thinking",
    name: "Claude Sonnet 4 thinking (Cursor)",
    tier: "deep",
    contextWindowTokens: 200_000,
    price: { inputMicrousdPerMTok: usd(3), outputMicrousdPerMTok: usd(15), pricedAt: PRICED_AT },
  },
  {
    id: "gpt-5",
    name: "GPT-5 (Cursor)",
    tier: "deep",
    contextWindowTokens: 272_000,
    price: {
      inputMicrousdPerMTok: usd(1.25),
      outputMicrousdPerMTok: usd(10),
      pricedAt: PRICED_AT,
    },
  },
];

/**
 * A hint for the router and the picker. Without `--model` the CLI uses the account's own pick,
 * so the adapter passes nothing when the request names no model.
 */
export const CURSOR_DEFAULT_MODEL = "sonnet-4";
