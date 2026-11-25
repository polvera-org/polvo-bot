// The models polvo offers on Antigravity. agy 1.5.17 takes a model as the `model` config option,
// whose values are bare ids (`gemini-3.8-flash`); the thinking level is a separate option
// (`thought_level`), left at agy's default (`high`) here. The ids are the option values agy
// listed on 2026-11-25 (spike 3); agy names more (other Gemini 4 variants, orchestrators, an
// open-weights model) that were not tried and are not offered.
//
// Unpriced on purpose: agy reports no cost, an OAuth sign-in is a Google plan, not per-token
// billing, and Google publishes no API price for these ids. The engine estimates (capability
// `cost: "none"`). No context window: agy's `usage_update` carries the size (1,048,576 seen).
import type { HarnessModel } from "@polvo/kernel";

/** agy's own default when no model is set (and after a `session/load`, spike 2). */
export const ANTIGRAVITY_DEFAULT_MODEL = "gemini-4-neon";

export const ANTIGRAVITY_MODELS: HarnessModel[] = [
  { id: "gemini-4-neon", name: "Gemini 4 Neon", tier: "deep" },
  // The model every spike turn ran on.
  { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash", tier: "fast" },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", tier: "balanced" },
  { id: "claude-opus-5-5", name: "Claude Opus 5.5", tier: "deep" },
];
