// The models Cursor offers. cursor-agent 2026.11 lists the account's models with `--list-models`
// ("Available models", a blank line, then `<id> - <name>` lines, then a tip). The harness reads
// that list live (see `listLiveModels` in harness.ts) and merges it with the curated entries
// below by id; when the CLI cannot list (too old, signed out, offline) the curated list is used.
//
// Curated: one sensible effort per family, ids checked against the live list of 2026-11-10.
// Prices: the providers' public API list prices per million tokens, in micro-USD. Cursor reports
// no cost, so the engine estimates with these; they are an API-equivalent figure, not what a
// Cursor subscription bills. Only Anthropic prices are verified (Anthropic's model table, cached
// 2026-11-03). The others are left unpriced on purpose: the engine then estimates with the most
// expensive price listed, which overstates rather than understates. Context windows: 1M where
// Cursor's own name says 1M; otherwise left out (the engine then has no ceiling of its own).
import type { HarnessModel } from "@polvo/kernel";

const PRICED_AT = "2026-11-11";
const usd = (n: number) => Math.round(n * 1_000_000);
const price = (input: number, output: number): NonNullable<HarnessModel["price"]> => ({
  inputMicrousdPerMTok: usd(input),
  outputMicrousdPerMTok: usd(output),
  pricedAt: PRICED_AT,
});
const M1 = 1_000_000;

export const CURSOR_MODELS: HarnessModel[] = [
  // Cursor's own pick per request. Unpriced: it may be any model.
  { id: "auto", name: "Auto (Cursor picks)", tier: "balanced" },
  // Cursor's in-house coding model. Price not published as an API list price: unpriced.
  { id: "composer-2.5", name: "Composer 2.5", tier: "fast" },
  {
    id: "claude-opus-5-5-high",
    name: "Claude Opus 5.5 1M High",
    tier: "deep",
    contextWindowTokens: M1,
    price: price(4, 20),
  },
  {
    id: "claude-opus-5-5-medium",
    name: "Claude Opus 5.5 1M",
    tier: "deep",
    contextWindowTokens: M1,
    price: price(4, 20),
  },
  {
    id: "claude-fable-5-thinking-high",
    name: "Claude Fable 5 1M Thinking (no ZDR)",
    tier: "deep",
    contextWindowTokens: M1,
    price: price(10, 50),
  },
  // Cursor's name gives no context size for Sonnet 5.5 and Haiku 5.5: left out.
  {
    id: "claude-sonnet-5-5-high",
    name: "Claude Sonnet 5.5 High",
    tier: "balanced",
    price: price(2, 10),
  },
  // $0.10 / $0.50 is Anthropic's price for prompts up to 100K tokens ($0.50 / $2.50 beyond).
  {
    id: "claude-haiku-5-5-medium",
    name: "Claude Haiku 5.5 Medium",
    tier: "fast",
    price: price(0.1, 0.5),
  },
  // OpenAI, xAI, Google: prices not verified, unpriced (see the header).
  { id: "gpt-5.6-sol-high", name: "GPT-5.6 Sol 1M High", tier: "deep", contextWindowTokens: M1 },
  { id: "gpt-5.3-codex", name: "Codex 5.3", tier: "balanced" },
  { id: "grok-4.7-high", name: "Grok 4.7 High", tier: "balanced" },
  { id: "gemini-3.1-pro", name: "Gemini 3.1 Pro", tier: "balanced" },
];

/**
 * A hint for the router and the picker: Cursor's own pick. Without `--model` the CLI uses the
 * account's default, so the adapter still passes nothing when neither the request nor the
 * plugin setting names a model.
 */
export const CURSOR_DEFAULT_MODEL = "auto";

/**
 * Ids of the 2025 stub that Cursor no longer serves ("NonRetriableError: Provider Error" on
 * 2026.11.10). A run that names one runs on `auto` instead, with a notice, even when the live list
 * cannot be read.
 */
export const RETIRED_MODELS: ReadonlySet<string> = new Set([
  "sonnet-4",
  "sonnet-4-thinking",
  "gpt-5",
]);

/**
 * Anthropic list prices for families the curated list does not carry, so their long-tail ids
 * (every effort level is the same model at the same per-token price) are priced too. Source:
 * Anthropic's model table, cached 2026-11-03.
 */
const FAMILY_PRICES: Record<string, NonNullable<HarnessModel["price"]>> = {
  "claude-fable-5-2": price(8, 40),
  "claude-fable-5-1": price(10, 50),
  "claude-opus-5": price(5, 25),
  "claude-opus-4-8": price(5, 25),
  "claude-opus-4-7": price(5, 25),
  "claude-sonnet-5": price(2, 10),
};

const EFFORT = /-(?:none|minimal|low|medium|high|xhigh|extra-high|max)$/;

/**
 * The model behind an id, without effort, thinking or speed: `claude-opus-5-5-xhigh-fast` and
 * `claude-opus-5-5-high` are both `claude-opus-5-5`.
 */
export function modelFamily(id: string): string {
  let f = id.replace(/-fast$/, "");
  for (let i = 0; i < 2; i++) f = f.replace(EFFORT, "").replace(/-thinking$/, "");
  return f;
}

/** A router hint from the id alone, for ids the curated list does not know. */
export function guessTier(id: string): HarnessModel["tier"] {
  const s = id.toLowerCase();
  if (/haiku|mini|nano|flash|composer/.test(s)) return "fast";
  if (/opus|fable|mythos|-max(?:-fast)?$|xhigh|extra-high|thinking/.test(s)) return "deep";
  if (/-(?:low|none|minimal)(?:-fast)?$/.test(s)) return "fast";
  return "balanced";
}

// ANSI escapes and the zero-width characters the CLI leaves in some names.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g;
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g;
const LINE = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s+-\s+(.+)$/;

/** `<id> - <name>` lines from `cursor-agent --list-models`; headers, tips and blanks are skipped. */
export function parseModelList(stdout: string): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.replace(ANSI, "").replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
    const m = LINE.exec(line);
    if (!m) continue;
    const id = m[1]!;
    const name = m[2]!.replace(/\s*\(default\)$/i, "").trim();
    if (!name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name });
  }
  return out;
}

/**
 * The live list with the curated metadata. Curated models the account has come first, in curated
 * order and with their curated entry; the rest follow in the CLI's order, named as the CLI names
 * them, with a guessed tier, the context window of a curated sibling (or 1M when the name says
 * so) and a price only when the same model is priced at standard speed (`-fast` is billed at a
 * premium, so it stays unpriced). An empty live list gives the curated list.
 */
export function mergeModels(
  live: { id: string; name: string }[],
  curated: HarnessModel[] = CURSOR_MODELS,
): HarnessModel[] {
  if (live.length === 0) return curated.map((m) => ({ ...m }));
  const liveIds = new Set(live.map((m) => m.id));
  const curatedIds = new Set(curated.map((m) => m.id));
  const byFamily = new Map<string, HarnessModel>();
  for (const m of curated) if (!byFamily.has(modelFamily(m.id))) byFamily.set(modelFamily(m.id), m);
  const head = curated.filter((m) => liveIds.has(m.id)).map((m) => ({ ...m }));
  const tail = live
    .filter((m) => !curatedIds.has(m.id))
    .map((m): HarnessModel => {
      const family = modelFamily(m.id);
      const sibling = byFamily.get(family);
      const context = sibling?.contextWindowTokens ?? (/\b1M\b/.test(m.name) ? M1 : undefined);
      const familyPrice = sibling?.price ?? FAMILY_PRICES[family];
      const fast = /-fast$/.test(m.id);
      return {
        id: m.id,
        name: m.name,
        tier: guessTier(m.id),
        ...(context ? { contextWindowTokens: context } : {}),
        ...(familyPrice && !fast ? { price: { ...familyPrice } } : {}),
      };
    });
  return [...head, ...tail];
}
