// The model list of each provider (#766): ids, names and token prices, for the model field's
// suggestions. One source per provider (`SOURCES`). A public list is cached per provider for all
// spaces. A list that needs the key (OpenAI) is read with the stored key, lent by the caller for
// the request only, and cached per key (`cacheKey`); the key is never in the result or a log.
import { isRecord, MODEL_ID } from "@polvo/base";
import type { ModelCatalog, ModelCatalogProvider } from "@polvo/shared";

type Item = ModelCatalog["items"][number];
type Price = NonNullable<Item["price"]>;

interface Source {
  url: string;
  /** True: the list needs the provider's key as the bearer. */
  keyed: boolean;
  /** Whether a model of the list can run (an OpenCode list also holds embedding and image models). */
  runs?: (model: Record<string, unknown>) => boolean;
  /** The model's price, in microdollars per million tokens. */
  price?: (model: Record<string, unknown>) => Price | undefined;
}

/** Lends the stored key to `fn` for one request. */
export type KeyLender = (fn: (key: string) => Promise<ModelCatalog>) => Promise<ModelCatalog>;
export interface CatalogKey {
  /** Names the key and its version: another key, or a changed one, gets its own list. */
  cacheKey: string;
  lend: KeyLender;
}

const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 5_000;
const TTL_MS = 15 * 60_000;
const RETRY_MS = 30_000;
const MAX_KEYED = 64;
const MAX_USD_PER_MTOK = 10_000;
const UNAVAILABLE: ModelCatalog = { available: false, items: [] };

/** USD per million tokens to microdollars; out of range or not a number: none. */
function perMTok(usd: unknown): number | undefined {
  return typeof usd === "number" && Number.isFinite(usd) && usd >= 0 && usd <= MAX_USD_PER_MTOK
    ? Math.round(usd * 1_000_000)
    : undefined;
}

function priceOf(input: number | undefined, output: number | undefined, read?: number, write?: number): Price | undefined {
  if (input === undefined || output === undefined) return undefined;
  return {
    inputMicrousdPerMTok: input,
    outputMicrousdPerMTok: output,
    ...(read !== undefined ? { cacheReadMicrousdPerMTok: read } : {}),
    ...(read !== undefined && write !== undefined ? { cacheWriteMicrousdPerMTok: write } : {}),
  };
}

/** OpenRouter: `pricing`, USD per token as strings. */
function openRouterPrice(model: Record<string, unknown>): Price | undefined {
  const p = model.pricing;
  if (!isRecord(p)) return undefined;
  const rate = (v: unknown) => (typeof v === "string" && v.trim() ? perMTok(Number(v) * 1_000_000) : undefined);
  return priceOf(rate(p.prompt), rate(p.completion), rate(p.input_cache_read), rate(p.input_cache_write));
}

/**
 * OpenCode (Go and the Console): `cost.text`, USD per million tokens. A cache write priced per
 * cache length (`{"30m": .., "12h": ..}`) takes the lowest, the shortest cache's. Context-length
 * overrides are not read: the base price only.
 */
function openCodePrice(model: Record<string, unknown>): Price | undefined {
  const text = isRecord(model.cost) ? model.cost.text : undefined;
  if (!isRecord(text) || !isRecord(text.input) || !isRecord(text.output)) return undefined;
  const cache = isRecord(text.input.cache) ? text.input.cache : {};
  const write = isRecord(cache.write)
    ? Math.min(...Object.values(cache.write).filter((v): v is number => typeof v === "number"))
    : cache.write;
  return priceOf(perMTok(text.input.price), perMTok(text.output.price), perMTok(cache.read), perMTok(write));
}

/**
 * OpenCode: a chat model on Chat Completions, the only wire crabagent speaks to OpenCode and the
 * only route of the model proxy. A model with no `api` or `type` is kept.
 */
function openCodeRuns(model: Record<string, unknown>): boolean {
  if (model.type !== undefined && model.type !== "chat") return false;
  return !isRecord(model.api) || "chat-completions" in model.api;
}

/** OpenAI's list has no model type: drop by id what an agent cannot chat with. */
const OPENAI_NOT_CHAT = /embedding|whisper|tts|dall-e|moderation|image|audio|realtime|transcribe|search/;

const SOURCES: Record<ModelCatalogProvider, Source> = {
  openrouter: { url: "https://openrouter.ai/api/v1/models", keyed: false, price: openRouterPrice },
  // Public; crab's `/model` reads the same list (Sandcrab 0.5.0 `docs/crab.md`).
  "opencode-go": { url: "https://opencode.ai/inference/go/v1/models", keyed: false, runs: openCodeRuns, price: openCodePrice },
  opencode: { url: "https://opencode.ai/inference/openai/v1/models", keyed: false, runs: openCodeRuns, price: openCodePrice },
  subq: { url: "https://api.subq.ai/v1/models", keyed: false },
  // 401 without a key. Ids only, prices not given; the account's chat models only.
  openai: {
    url: "https://api.openai.com/v1/models",
    keyed: true,
    runs: (model) => typeof model.id === "string" && !OPENAI_NOT_CHAT.test(model.id),
  },
};

/** True: the provider's list needs its key, so the caller must find and lend it. */
export function isKeyedProvider(provider: ModelCatalogProvider): boolean {
  return SOURCES[provider].keyed;
}

/** The body as text, or null past `MAX_BYTES`. */
async function readCapped(body: ReadableStream<Uint8Array>): Promise<string | null> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return raw + decoder.decode();
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) return null;
    raw += decoder.decode(value, { stream: true });
  }
}

/** The list's models: a valid id, once, that can run, with its name and price. */
function itemsOf(source: Source, payload: unknown): Item[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) return [];
  const items: Item[] = [];
  const seen = new Set<string>();
  for (const model of payload.data as unknown[]) {
    if (!isRecord(model) || typeof model.id !== "string" || !MODEL_ID.test(model.id) || seen.has(model.id))
      continue;
    if (source.runs && !source.runs(model)) continue;
    seen.add(model.id);
    const price = source.price?.(model);
    items.push({
      id: model.id,
      name: typeof model.name === "string" && model.name.trim() ? model.name.slice(0, 200) : model.id,
      ...(price ? { price } : {}),
    });
  }
  return items;
}

async function fetchCatalog(source: Source, key?: string): Promise<ModelCatalog> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(source.url, {
      signal: controller.signal,
      redirect: "error",
      ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}),
    });
    if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_BYTES)
      return UNAVAILABLE;
    const raw = await readCapped(response.body);
    if (raw === null) return UNAVAILABLE;
    const items = itemsOf(source, JSON.parse(raw));
    return items.length ? { available: true, items } : UNAVAILABLE;
  } catch {
    // ignore: a missing catalog is an expected outcome and model IDs can still be entered manually.
    return UNAVAILABLE;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

interface Entry {
  cached: ModelCatalog;
  expiresAt: number;
  pending?: Promise<ModelCatalog>;
}

/**
 * `catalog(provider, key?)`: the provider's list. A keyed provider with no key gives no list and
 * sends no request. A key given for a public list is not used.
 */
export function createModelCatalog(opts: { maxKeyed?: number } = {}) {
  const maxKeyed = opts.maxKeyed ?? MAX_KEYED;
  const lists = new Map<string, Entry>();
  const keyed = new Map<string, Entry>();

  function read(entries: Map<string, Entry>, id: string, load: () => Promise<ModelCatalog>): Promise<ModelCatalog> {
    let entry = entries.get(id);
    if (entry && Date.now() < entry.expiresAt) return Promise.resolve(entry.cached);
    if (!entry) {
      entry = { cached: UNAVAILABLE, expiresAt: 0 };
      entries.set(id, entry);
      if (entries === keyed && keyed.size > maxKeyed) keyed.delete(keyed.keys().next().value!);
    }
    const e = entry;
    e.pending ??= load().then((result) => {
      e.cached = result;
      e.expiresAt = Date.now() + (result.available ? TTL_MS : RETRY_MS);
      e.pending = undefined;
      return result;
    });
    return e.pending;
  }

  return function catalog(provider: ModelCatalogProvider, key?: CatalogKey): Promise<ModelCatalog> {
    const source = SOURCES[provider];
    if (!source.keyed) return read(lists, provider, () => fetchCatalog(source));
    if (!key) return Promise.resolve(UNAVAILABLE);
    return read(keyed, `${provider}\0${key.cacheKey}`, () =>
      key.lend((k) => fetchCatalog(source, k)).catch(() => {
        // ignore: a key the store cannot lend, or a result its leak guard refuses, is no list.
        return UNAVAILABLE;
      }),
    );
  };
}
