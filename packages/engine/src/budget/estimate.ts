// A run's cost, in three tiers (architecture 4.3, HAR-4, N-3):
//
//   1. reported   the harness sent `cost` events            estimated = what the events say
//   2. tokens     `usage` events and no cost: tokens × price estimated = true
//                 (cache reads and writes the harness splits out at their own price, #359)
//   3. engine     neither: context growth × price × factor  estimated = true
//
// Tier 2 has two ranks. While only `usage` deltas (one per model request) have come, it is
// `requests`; once the harness sends its `total`, it is `tokens`. The total replaces the deltas and
// may come in lower, so the meter must rank it above them for the stored cost to be that of the
// stored tokens (#402).
//
// Tier 3 keeps a running character count of everything that entered the conversation (prompt,
// instructions, skills, assistant text, tool inputs and summaries). At each turn the whole context
// is read again, so input tokens grow by running ÷ 4. Output tokens are assistant characters ÷ 4.
// Time is not used: a run waiting on tests or an approval spends time and no tokens. Until the
// harness shows the model at work (any event but `conversation` and `error`), nothing was read: a
// run refused or failed before it started costs nothing.
//
// Money is integer micro-USD; every conversion rounds up, so an estimate errs high.
import type { HarnessEvent, HarnessModel } from "@polvo/kernel";

export const CHARS_PER_TOKEN = 4;

export interface Price {
  inputMicrousdPerMTok: number;
  outputMicrousdPerMTok: number;
  /** Cache reads; absent: the input price. */
  cacheReadMicrousdPerMTok?: number;
  /** Cache writes; absent: the input price. */
  cacheWriteMicrousdPerMTok?: number;
}

/** The part of a run's input tokens read from and written to the provider's prompt cache. */
export interface CachedTokens {
  readTokens: number;
  writeTokens: number;
}

const NO_CACHE: CachedTokens = { readTokens: 0, writeTokens: 0 };

/**
 * Used when the harness lists no price at all. Deliberately high (a top-tier model's list price)
 * so an unpriced harness reaches its cap early rather than late.
 */
export const FALLBACK_PRICE: Price = {
  inputMicrousdPerMTok: 15_000_000,
  outputMicrousdPerMTok: 75_000_000,
};

export type PriceSource = "model" | "most_expensive" | "fallback";

/** The model's price; else the most expensive the harness lists; else {@link FALLBACK_PRICE}. */
export function priceFor(
  models: readonly HarnessModel[],
  modelId: string | null | undefined,
): { price: Price; source: PriceSource } {
  const own = models.find((m) => m.id === modelId)?.price;
  if (own) return { price: own, source: "model" };
  let top: Price | undefined;
  for (const m of models) {
    if (!m.price) continue;
    const sum = (p: Price) => p.inputMicrousdPerMTok + p.outputMicrousdPerMTok;
    if (!top || sum(m.price) > sum(top)) top = m.price;
  }
  return top
    ? { price: top, source: "most_expensive" }
    : { price: FALLBACK_PRICE, source: "fallback" };
}

/**
 * Tokens × price, rounded up to a whole micro-USD. `cached` is the part of `inputTokens` that was
 * a cache read or write (#359): each at its own price, the input price where the model has none.
 */
export function tokensCost(
  inputTokens: number,
  outputTokens: number,
  price: Price,
  factor = 1,
  cached: CachedTokens = NO_CACHE,
): number {
  const read = Math.min(cached.readTokens, inputTokens);
  const write = Math.min(cached.writeTokens, inputTokens - read);
  const plain = inputTokens - read - write;
  const raw =
    (plain * price.inputMicrousdPerMTok +
      read * (price.cacheReadMicrousdPerMTok ?? price.inputMicrousdPerMTok) +
      write * (price.cacheWriteMicrousdPerMTok ?? price.inputMicrousdPerMTok) +
      outputTokens * price.outputMicrousdPerMTok) /
    1_000_000;
  return Math.max(0, Math.ceil(raw * factor));
}

/** `requests` is tier 2 from `usage` deltas only; `tokens` is tier 2 once a `total` came. */
export type CostTier = "reported" | "tokens" | "requests" | "engine";

export interface CostSnapshot {
  costMicrousd: number;
  /** Carried to `usage` events, `runs.cost_estimated` and the "est." label. */
  estimated: boolean;
  tier: CostTier;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface CostEstimator {
  /** Text that entered the conversation from the host: prompt, instructions, skill bodies. */
  seed(text: string): void;
  observe(ev: HarnessEvent): void;
  priceUsage(ev: Extract<HarnessEvent, { kind: "usage" }>): number;
  snapshot(): CostSnapshot;
}

export interface CostEstimatorOptions {
  models: readonly HarnessModel[];
  model: string | null | undefined;
  /** The harness plugin's "estimate factor" setting. Applies to tier 3 only. Default 1. */
  estimateFactor?: number;
}

const cachedOf = (ev: Extract<HarnessEvent, { kind: "usage" }>): CachedTokens => ({
  readTokens: ev.cacheReadTokens ?? 0,
  writeTokens: ev.cacheWriteTokens ?? 0,
});

export function createCostEstimator(o: CostEstimatorOptions): CostEstimator {
  const { price } = priceFor(o.models, o.model);
  const factor = o.estimateFactor && o.estimateFactor > 0 ? o.estimateFactor : 1;

  // Tier 1.
  let reported: number | null = null;
  let reportedEstimated = false;
  // Tier 2.
  let usageIn: number | null = null;
  let usageOut = 0;
  let usageCached: CachedTokens = NO_CACHE; // the part of usageIn the harness split out
  let usageTotal = false; // the harness sent its own total, not only per-request deltas
  // Tier 3.
  let running = 0; // characters now in the context
  let inputChars = 0; // characters read across all turns
  let outputChars = 0;
  const textSeen = new Map<string, number>(); // messageId -> characters counted
  let turns = 0;
  let maxTurn = 0;
  let working = false; // the model was seen at work: the prompt was read

  const add = (chars: number) => {
    running += chars;
  };

  return {
    seed(text) {
      add(text.length);
    },

    observe(ev) {
      if (ev.kind !== "conversation" && ev.kind !== "error") working = true;
      switch (ev.kind) {
        case "cost":
          reported = ev.mode === "total" ? ev.microusd : (reported ?? 0) + ev.microusd;
          reportedEstimated ||= ev.estimated;
          break;
        case "usage":
          if (ev.mode === "total") {
            usageIn = ev.inputTokens;
            usageOut = ev.outputTokens;
            usageCached = cachedOf(ev);
            usageTotal = true;
          } else {
            const cached = cachedOf(ev);
            usageIn = (usageIn ?? 0) + ev.inputTokens;
            usageOut += ev.outputTokens;
            usageCached = {
              readTokens: usageCached.readTokens + cached.readTokens,
              writeTokens: usageCached.writeTokens + cached.writeTokens,
            };
          }
          break;
        case "text": {
          const seen = textSeen.get(ev.messageId) ?? 0;
          // A delta appends; a whole message replaces what its deltas already counted.
          const extra = ev.delta ? ev.text.length : Math.max(0, ev.text.length - seen);
          textSeen.set(ev.messageId, ev.delta ? seen + extra : Math.max(seen, ev.text.length));
          add(extra);
          outputChars += extra;
          break;
        }
        case "tool": {
          // An update repeats what its call already said, mostly: counting it would count twice.
          if (ev.phase === "update") break;
          let chars = ev.summary.length;
          if (ev.input !== undefined) {
            try {
              chars += JSON.stringify(ev.input)?.length ?? 0;
            } catch {
              // ignore: unserializable input, so only the summary is counted
            }
          }
          add(chars);
          break;
        }
        case "turn":
          if (ev.n > maxTurn) {
            turns += ev.n - maxTurn;
            for (let i = maxTurn; i < ev.n; i++) inputChars += running;
            maxTurn = ev.n;
          }
          break;
        case "context":
          // The harness knows its context size better than a character count does.
          running = ev.usedTokens * CHARS_PER_TOKEN;
          break;
        default:
          break;
      }
    },

    priceUsage(ev) {
      return tokensCost(ev.inputTokens, ev.outputTokens, price, 1, cachedOf(ev));
    },

    snapshot() {
      const cache = { cacheReadTokens: usageCached.readTokens, cacheWriteTokens: usageCached.writeTokens };
      if (reported !== null) {
        return {
          costMicrousd: Math.max(0, Math.round(reported)),
          estimated: reportedEstimated,
          ...cache,
          tier: "reported",
          turns,
          inputTokens: usageIn ?? 0,
          outputTokens: usageOut,
        };
      }
      if (usageIn !== null) {
        return {
          costMicrousd: tokensCost(usageIn, usageOut, price, 1, usageCached),
          estimated: true,
          ...cache,
          tier: usageTotal ? "tokens" : "requests",
          turns,
          inputTokens: usageIn,
          outputTokens: usageOut,
        };
      }
      // No turn event yet: the context has still been read once, if the model was at work at all.
      const read = turns > 0 ? inputChars : working ? running : 0;
      const inputTokens = Math.ceil(read / CHARS_PER_TOKEN);
      const outputTokens = Math.ceil(outputChars / CHARS_PER_TOKEN);
      return {
        costMicrousd: tokensCost(inputTokens, outputTokens, price, factor),
        estimated: true,
        ...cache,
        tier: "engine",
        turns,
        inputTokens,
        outputTokens,
      };
    },
  };
}
