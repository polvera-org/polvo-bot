// The model list of each provider (#766), without a database: the source URL, how each list is
// read, the cache per provider and per key, and that a stored key goes only to the provider.
import { afterEach, describe, expect, it, vi } from "vitest";

import { MODEL_CATALOG_PROVIDERS } from "@polvo/shared";

import { createModelCatalog, isKeyedProvider } from "../src/modules/plugins/model-catalog.js";

const KEY = `sk-test-${"k".repeat(40)}`;
const lendKey = (key = KEY) => <T>(fn: (key: string) => Promise<T>) => fn(key);

/** One model of OpenCode's lists (Go and the Console), as `GET .../v1/models` gives it. */
function openCodeModel(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    object: "model",
    name: `${id} name`,
    type: "chat",
    api: { "chat-completions": { base_url: "https://opencode.ai/inference/go/openai/v1" } },
    cost: { text: { input: { price: 2, cache: { read: 0.2, write: 2 } }, output: { price: 10 } } },
    ...extra,
  };
}

let fetcher: { mockRestore(): void } | undefined;
afterEach(() => {
  fetcher?.mockRestore();
  fetcher = undefined;
  vi.restoreAllMocks();
});
const answer = (body: unknown) => {
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(Response.json(body)));
  fetcher = spy;
  return spy;
};

describe("each provider's model list", () => {
  it("OpenCode Go: Go's own public list, chat models on Chat Completions only, priced in USD per million tokens", async () => {
    const f = answer({
      object: "list",
      data: [
        openCodeModel("kimi-k3.1-pro"),
        openCodeModel("glm-5.4", {
          cost: { text: { input: { price: 0.2, cache: { read: 0.02, write: { "30m": 0.25, "12h": 0.5 } } }, output: { price: 1.2 } } },
        }),
        openCodeModel("free-one", { cost: { text: { input: { price: 0 }, output: { price: 0 } } } }),
        openCodeModel("no-cost", { cost: {} }),
        openCodeModel("gpt-6-luna", { api: { responses: {} } }),
        openCodeModel("claude-haiku-5-5", { api: { messages: {} } }),
        openCodeModel("embed-1", { type: "embedding" }),
        openCodeModel("too-dear", { cost: { text: { input: { price: 20_000 }, output: { price: 1 } } } }),
        openCodeModel("bad id"),
      ],
    });
    const result = await createModelCatalog()("opencode-go");
    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledWith("https://opencode.ai/inference/go/v1/models", expect.objectContaining({ redirect: "error" }));
    // Public: no key is sent.
    expect(JSON.stringify(f.mock.calls[0]![1])).not.toMatch(/authorization/i);
    expect(result).toEqual({
      available: true,
      items: [
        {
          id: "kimi-k3.1-pro",
          name: "kimi-k3.1-pro name",
          price: { inputMicrousdPerMTok: 2_000_000, outputMicrousdPerMTok: 10_000_000, cacheReadMicrousdPerMTok: 200_000, cacheWriteMicrousdPerMTok: 2_000_000 },
        },
        // The shortest cache's write price, as the plugins' own lists take it.
        {
          id: "glm-5.4",
          name: "glm-5.4 name",
          price: { inputMicrousdPerMTok: 200_000, outputMicrousdPerMTok: 1_200_000, cacheReadMicrousdPerMTok: 20_000, cacheWriteMicrousdPerMTok: 250_000 },
        },
        { id: "free-one", name: "free-one name", price: { inputMicrousdPerMTok: 0, outputMicrousdPerMTok: 0 } },
        { id: "no-cost", name: "no-cost name" },
        { id: "too-dear", name: "too-dear name" },
      ],
    });
  });

  it("OpenCode Console: the Console's public list, read the same way", async () => {
    const f = answer({ data: [openCodeModel("kimi-k3")] });
    expect((await createModelCatalog()("opencode")).items.map((m) => m.id)).toEqual(["kimi-k3"]);
    expect(f).toHaveBeenCalledWith("https://opencode.ai/inference/openai/v1/models", expect.objectContaining({ redirect: "error" }));
  });

  it("OpenRouter: openrouter.ai's public list, priced in USD per token", async () => {
    const f = answer({
      data: [
        { id: "vendor/model", name: "Vendor Model", pricing: { prompt: "0.000000125", completion: "0.000002" } },
        { id: "vendor/unknown", name: "Unknown Price", pricing: { prompt: "-1", completion: "0" } },
        { id: "bad id", name: "Invalid" },
      ],
    });
    expect(await createModelCatalog()("openrouter")).toEqual({
      available: true,
      items: [
        { id: "vendor/model", name: "Vendor Model", price: { inputMicrousdPerMTok: 125_000, outputMicrousdPerMTok: 2_000_000 } },
        { id: "vendor/unknown", name: "Unknown Price" },
      ],
    });
    expect(f).toHaveBeenCalledWith("https://openrouter.ai/api/v1/models", expect.objectContaining({ redirect: "error" }));
  });

  it("SubQ: its public list, ids and names, no prices", async () => {
    const f = answer({ data: [{ id: "subq-savant-1.4", name: "SubQ Savant 1.4" }, { id: "subq-x" }] });
    expect(await createModelCatalog()("subq")).toEqual({
      available: true,
      items: [{ id: "subq-savant-1.4", name: "SubQ Savant 1.4" }, { id: "subq-x", name: "subq-x" }],
    });
    expect(f).toHaveBeenCalledWith("https://api.subq.ai/v1/models", expect.objectContaining({ redirect: "error" }));
  });

  it("OpenAI: its list needs the key, so with no stored key there is no list and no request", async () => {
    const f = answer({ data: [{ id: "gpt-6.2-sol" }] });
    expect(await createModelCatalog()("openai")).toEqual({ available: false, items: [] });
    expect(f).not.toHaveBeenCalled();
  });

  it("OpenAI: the stored key goes to api.openai.com as the bearer, and nowhere in the result", async () => {
    const f = answer({ data: [{ id: "gpt-6.2-sol", object: "model" }] });
    const result = await createModelCatalog()("openai", { cacheKey: "space/plugin/cred@1", lend: lendKey() });
    expect(result).toEqual({ available: true, items: [{ id: "gpt-6.2-sol", name: "gpt-6.2-sol" }] });
    expect(f).toHaveBeenCalledWith(
      "https://api.openai.com/v1/models",
      expect.objectContaining({ redirect: "error", headers: { authorization: `Bearer ${KEY}` } }),
    );
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it("OpenAI: only models an agent can chat with; embedding, audio, image and search models are dropped", async () => {
    const dropped = [
      "text-embedding-3-small", "whisper-1", "tts-1-hd", "dall-e-3", "omni-moderation-latest",
      "gpt-image-1", "gpt-audio", "gpt-realtime", "gpt-4o-transcribe", "gpt-4o-search-preview",
    ];
    answer({ data: [{ id: "gpt-6.2-sol" }, ...dropped.map((id) => ({ id })), { id: "gpt-6-luna" }] });
    const result = await createModelCatalog()("openai", { cacheKey: "a", lend: lendKey() });
    expect(result.items.map((m) => m.id)).toEqual(["gpt-6.2-sol", "gpt-6-luna"]);
  });

  it("names the providers whose list needs the key: OpenAI only", () => {
    expect(MODEL_CATALOG_PROVIDERS.filter(isKeyedProvider)).toEqual(["openai"]);
  });

  it("a public list ignores a key it is given", async () => {
    const f = answer({ data: [{ id: "subq-x" }] });
    await createModelCatalog()("subq", { cacheKey: "k", lend: lendKey() });
    expect(JSON.stringify(f.mock.calls[0]![1])).not.toContain(KEY);
  });
});

describe("the cache", () => {
  it("keeps one list per provider: a second provider fetches its own, not the first one's", async () => {
    const f = vi.spyOn(globalThis, "fetch").mockImplementation((url) =>
      Promise.resolve(Response.json({ data: [{ id: (url as string).includes("subq") ? "subq-x" : "vendor/model" }] })),
    );
    fetcher = f;
    const catalog = createModelCatalog();
    expect((await catalog("openrouter")).items.map((m) => m.id)).toEqual(["vendor/model"]);
    expect((await catalog("subq")).items.map((m) => m.id)).toEqual(["subq-x"]);
    expect((await catalog("openrouter")).items.map((m) => m.id)).toEqual(["vendor/model"]);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("shares one request between readers, retries a failure after 30 s and refreshes a list after 15 min", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const f = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementation(() => Promise.resolve(Response.json({ data: [{ id: "vendor/model" }] })));
    fetcher = f;
    const catalog = createModelCatalog();
    expect(await catalog("openrouter")).toEqual({ available: false, items: [] });
    clock.mockReturnValue(1_000_000 + 29_000);
    expect((await catalog("openrouter")).available).toBe(false);
    expect(f).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(1_000_000 + 31_000);
    const both = await Promise.all([catalog("openrouter"), catalog("openrouter")]);
    expect(both.map((c) => c.available)).toEqual([true, true]);
    expect(f).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(1_000_000 + 31_000 + 14 * 60_000);
    await catalog("openrouter");
    expect(f).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(1_000_000 + 31_000 + 16 * 60_000);
    await catalog("openrouter");
    expect(f).toHaveBeenCalledTimes(3);
  });

  it("keeps a keyed list per key: another key (another space, or a changed key) fetches its own", async () => {
    const f = answer({ data: [{ id: "gpt-6.2-sol" }] });
    const catalog = createModelCatalog();
    await catalog("openai", { cacheKey: "a", lend: lendKey() });
    await catalog("openai", { cacheKey: "a", lend: lendKey() });
    expect(f).toHaveBeenCalledTimes(1);
    await catalog("openai", { cacheKey: "b", lend: lendKey(`${KEY}-b`) });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("holds a bounded number of keyed lists, dropping the oldest", async () => {
    const f = answer({ data: [{ id: "gpt-6.2-sol" }] });
    const catalog = createModelCatalog({ maxKeyed: 2 });
    for (const k of ["a", "b", "c"]) await catalog("openai", { cacheKey: k, lend: lendKey() });
    expect(f).toHaveBeenCalledTimes(3);
    await catalog("openai", { cacheKey: "c", lend: lendKey() });
    expect(f).toHaveBeenCalledTimes(3);
    await catalog("openai", { cacheKey: "a", lend: lendKey() });
    expect(f).toHaveBeenCalledTimes(4);
  });
});

describe("a list that cannot be read is no list", () => {
  it.each([
    ["a redirect, refused", () => Promise.reject(new TypeError("fetch failed: redirect mode is set to error"))],
    ["a non-JSON body", () => Promise.resolve(new Response("<html>"))],
    ["no data array", () => Promise.resolve(Response.json({ models: [] }))],
    ["no valid id", () => Promise.resolve(Response.json({ data: [{ id: "bad id" }, { name: "x" }] }))],
    ["a declared size over the cap", () => Promise.resolve(new Response("{}", { headers: { "content-length": String(9 * 1024 * 1024) } }))],
    ["a body over the cap", () => Promise.resolve(new Response(new Uint8Array(9 * 1024 * 1024).fill(32)))],
  ])("%s", async (_, impl) => {
    fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(impl);
    expect(await createModelCatalog()("subq")).toEqual({ available: false, items: [] });
  });

  it("a key the store refuses to lend, or a result the store refuses, is no list", async () => {
    answer({ data: [{ id: "gpt-6.2-sol" }] });
    const refused = () => Promise.reject(new Error("credential refused"));
    expect(await createModelCatalog()("openai", { cacheKey: "a", lend: refused })).toEqual({ available: false, items: [] });
  });

  it("gives up after the time limit", async () => {
    vi.useFakeTimers();
    try {
      fetcher = vi.spyOn(globalThis, "fetch").mockImplementation((_, init) =>
        new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))),
      );
      const pending = createModelCatalog()("subq");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toEqual({ available: false, items: [] });
    } finally {
      vi.useRealTimers();
    }
  });
});
