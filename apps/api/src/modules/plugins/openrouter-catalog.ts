// A shared cache of public model IDs and token prices. No space credentials enter the request.
import { isRecord, MODEL_ID } from "@polvo/base";
import type { ModelCatalog } from "@polvo/shared";

const MODELS_URL = "https://openrouter.ai/api/v1/models";
const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 5_000;
const TTL_MS = 15 * 60_000;
const RETRY_MS = 30_000;
const UNAVAILABLE: ModelCatalog = { available: false, items: [] };

function rate(value: unknown): number | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const usd = Number(value) * 1_000_000;
  return Number.isFinite(usd) && usd >= 0 && usd <= 10_000
    ? Math.round(usd * 1_000_000)
    : undefined;
}

function priceOf(value: unknown): ModelCatalog["items"][number]["price"] {
  if (!isRecord(value)) return undefined;
  const inputMicrousdPerMTok = rate(value.prompt);
  const outputMicrousdPerMTok = rate(value.completion);
  if (inputMicrousdPerMTok === undefined || outputMicrousdPerMTok === undefined) return undefined;
  const cacheReadMicrousdPerMTok = rate(value.input_cache_read);
  const cacheWriteMicrousdPerMTok = rate(value.input_cache_write);
  return {
    inputMicrousdPerMTok,
    outputMicrousdPerMTok,
    ...(cacheReadMicrousdPerMTok !== undefined ? { cacheReadMicrousdPerMTok } : {}),
    ...(cacheReadMicrousdPerMTok !== undefined && cacheWriteMicrousdPerMTok !== undefined ? { cacheWriteMicrousdPerMTok } : {}),
  };
}

async function fetchCatalog(): Promise<ModelCatalog> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(MODELS_URL, { signal: controller.signal, redirect: "error" });
    if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_BYTES)
      return UNAVAILABLE;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let raw = "";
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) return UNAVAILABLE;
      raw += decoder.decode(value, { stream: true });
    }
    const payload: unknown = JSON.parse(raw + decoder.decode());
    if (!isRecord(payload) || !Array.isArray(payload.data)) return UNAVAILABLE;
    const items: ModelCatalog["items"] = [];
    const seen = new Set<string>();
    for (const model of payload.data as unknown[]) {
      if (!isRecord(model) || typeof model.id !== "string" || !MODEL_ID.test(model.id) || seen.has(model.id))
        continue;
      seen.add(model.id);
      const price = priceOf(model.pricing);
      items.push({
        id: model.id,
        name: typeof model.name === "string" && model.name.trim() ? model.name.slice(0, 200) : model.id,
        ...(price ? { price } : {}),
      });
    }
    return items.length ? { available: true, items } : UNAVAILABLE;
  } catch {
    // ignore: a missing catalog is an expected outcome and model IDs can still be entered manually.
    return UNAVAILABLE;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export function createOpenRouterCatalog() {
  let cached = UNAVAILABLE;
  let expiresAt = 0;
  let pending: Promise<ModelCatalog> | undefined;
  return function catalog(): Promise<ModelCatalog> {
    if (Date.now() < expiresAt) return Promise.resolve(cached);
    pending ??= fetchCatalog().then((result) => {
      cached = result;
      expiresAt = Date.now() + (result.available ? TTL_MS : RETRY_MS);
      pending = undefined;
      return result;
    });
    return pending;
  };
}
