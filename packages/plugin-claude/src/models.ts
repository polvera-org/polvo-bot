// Models the Claude Code CLI accepts. `--model` takes an alias (`fable`, `opus`, `sonnet`,
// `haiku`) or a full id; we list full ids so a stored pick does not move when an alias does.
// Verified on CLI 2.1.322: `--model haiku` and `--model claude-haiku-5-5` both ran
// `claude-haiku-5-5`, and the result's `modelUsage[model].contextWindow` was 1 000 000.
// Prices are Anthropic's list prices per million tokens (2026-11-03), in micro-USD.
import type { HarnessModel } from "@polvo/kernel";

const PRICED_AT = "2026-11-03";
const usd = (n: number) => Math.round(n * 1_000_000);

export const CLAUDE_MODELS: HarnessModel[] = [
  {
    id: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    tier: "balanced",
    contextWindowTokens: 1_000_000,
    price: { inputMicrousdPerMTok: usd(2), outputMicrousdPerMTok: usd(10), pricedAt: PRICED_AT },
  },
  {
    id: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    tier: "deep",
    contextWindowTokens: 1_000_000,
    price: { inputMicrousdPerMTok: usd(4), outputMicrousdPerMTok: usd(20), pricedAt: PRICED_AT },
  },
  {
    id: "claude-fable-5-2",
    name: "Claude Fable 5.2",
    tier: "deep",
    contextWindowTokens: 1_000_000,
    price: { inputMicrousdPerMTok: usd(8), outputMicrousdPerMTok: usd(40), pricedAt: PRICED_AT },
  },
  {
    id: "claude-haiku-5-5",
    name: "Claude Haiku 5.5",
    tier: "fast",
    contextWindowTokens: 1_000_000,
    price: { inputMicrousdPerMTok: usd(0.1), outputMicrousdPerMTok: usd(0.5), pricedAt: PRICED_AT },
  },
];

/** Aliases the CLI resolves itself. A stored alias still works; it is passed through as is. */
export const CLAUDE_MODEL_ALIASES: Readonly<Record<string, string>> = {
  sonnet: "claude-sonnet-5-5",
  opus: "claude-opus-5-5",
  fable: "claude-fable-5-2",
  haiku: "claude-haiku-5-5",
};

/**
 * The model polvo suggests when an agent names none. Without `--model` the CLI uses the
 * account's own default, which differs by plan, so the adapter passes nothing in that case and
 * this is only a hint for the router and the picker.
 */
export const CLAUDE_DEFAULT_MODEL = "claude-sonnet-5-5";

/** The context window of a model id or alias, or null when it is not one we list. */
export function contextWindowOf(model: string | null | undefined): number | null {
  if (!model) return null;
  const id = CLAUDE_MODEL_ALIASES[model] ?? model;
  return CLAUDE_MODELS.find((m) => m.id === id)?.contextWindowTokens ?? null;
}
