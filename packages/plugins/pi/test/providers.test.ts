import { describe, expect, it } from "vitest";

import { PI_DEFAULT_MODELS, PI_MODELS, modelsJsonFor, piModelRef } from "../src/models.js";
import {
  PI_API_PATHS,
  PI_MODEL_HOSTS,
  PI_PROVIDER_IDS,
  PI_PROVIDERS,
  PI_PROXY_TOKEN_ENV,
  directEnvOf,
  isPiProvider,
  upstreamAuthOf,
  type PiProviderId,
} from "../src/providers.js";

const PROXY = "http://127.0.0.1:4423";

interface ModelsJson {
  providers: Record<
    string,
    {
      baseUrl: string;
      apiKey: string;
      compat?: Record<string, unknown>;
      models?: {
        id: string;
        name: string;
        api: string;
        contextWindow?: number;
        input?: string[];
        reasoning?: boolean;
      }[];
    }
  >;
}
const parse = (text: string) => JSON.parse(text) as ModelsJson;

describe("providers", () => {
  it("are the three API-key providers of v1, each on the host the egress allowlist names", () => {
    expect([...PI_PROVIDER_IDS]).toEqual(["anthropic", "openai", "openrouter"]);
    expect([...PI_MODEL_HOSTS]).toEqual(["api.anthropic.com", "api.openai.com", "openrouter.ai"]);
    for (const id of PI_PROVIDER_IDS)
      expect(PI_MODEL_HOSTS).toContain(new URL(PI_PROVIDERS[id].baseUrl).hostname);
  });

  it("isPiProvider takes only those ids", () => {
    expect(PI_PROVIDER_IDS.every(isPiProvider)).toBe(true);
    for (const x of ["google", "Anthropic", "", "openai ", "__proto__", "constructor"])
      expect(isPiProvider(x)).toBe(false);
  });

  it("anthropic: the key as x-api-key, the Messages routes only", () => {
    expect(upstreamAuthOf("anthropic", "sk-ant-api03-k")).toEqual({
      baseUrl: "https://api.anthropic.com",
      headers: { "x-api-key": "sk-ant-api03-k" },
      routes: ["POST /v1/messages", "POST /v1/messages/count_tokens"],
    });
  });

  it("openai: a bearer key, Responses and Chat Completions", () => {
    expect(upstreamAuthOf("openai", "sk-proj-k")).toEqual({
      baseUrl: "https://api.openai.com",
      headers: { authorization: "Bearer sk-proj-k" },
      routes: ["POST /v1/responses", "POST /v1/chat/completions"],
    });
  });

  it("openrouter: a bearer key under /api, Chat Completions only", () => {
    expect(upstreamAuthOf("openrouter", "sk-or-v1-k")).toEqual({
      baseUrl: "https://openrouter.ai/api",
      headers: { authorization: "Bearer sk-or-v1-k" },
      routes: ["POST /v1/chat/completions"],
    });
  });

  it("no key, nothing to proxy: null", () => {
    for (const id of PI_PROVIDER_IDS) {
      expect(upstreamAuthOf(id, "")).toBeNull();
      expect(upstreamAuthOf(id, "   ")).toBeNull();
    }
  });

  it("a caller's copy of the routes never changes the provider's", () => {
    const a = upstreamAuthOf("anthropic", "k")!;
    a.routes.push("POST /v1/files");
    a.headers["x-api-key"] = "other";
    expect(upstreamAuthOf("anthropic", "k")!.routes).toEqual([
      "POST /v1/messages",
      "POST /v1/messages/count_tokens",
    ]);
  });

  it("direct env: the provider's own variable, nothing else", () => {
    expect(directEnvOf("anthropic", "a")).toEqual({ ANTHROPIC_API_KEY: "a" });
    expect(directEnvOf("openai", "o")).toEqual({ OPENAI_API_KEY: "o" });
    expect(directEnvOf("openrouter", "r")).toEqual({ OPENROUTER_API_KEY: "r" });
  });
});

describe("PI_MODELS", () => {
  it("every provider has a fast, a balanced and a deep model, priced and with a context window", () => {
    for (const id of PI_PROVIDER_IDS) {
      const models = PI_MODELS[id];
      expect(new Set(models.map((m) => m.tier))).toEqual(new Set(["fast", "balanced", "deep"]));
      expect(new Set(models.map((m) => m.id)).size).toBe(models.length);
      for (const m of models) {
        expect(m.price, m.id).toBeDefined();
        expect(m.price!.inputMicrousdPerMTok, m.id).toBeGreaterThan(0);
        expect(m.price!.outputMicrousdPerMTok, m.id).toBeGreaterThan(m.price!.inputMicrousdPerMTok);
        expect(m.price!.pricedAt, m.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(m.contextWindowTokens, m.id).toBeGreaterThanOrEqual(200_000);
      }
      expect(models.map((m) => m.id)).toContain(PI_DEFAULT_MODELS[id]);
    }
  });

  it("prices are micro-USD per million tokens (pi 1.8.0's catalog: Sonnet 5.5 at $2 in, $10 out)", () => {
    const sonnet = PI_MODELS.anthropic.find((m) => m.id === "claude-sonnet-5-5");
    expect(sonnet?.price).toMatchObject({
      inputMicrousdPerMTok: 2_000_000,
      outputMicrousdPerMTok: 10_000_000,
    });
    expect(sonnet?.contextWindowTokens).toBe(1_000_000);
  });

  it("piModelRef is pi's `--model provider/id`", () => {
    expect(piModelRef("anthropic", "claude-sonnet-5-5")).toBe("anthropic/claude-sonnet-5-5");
    expect(piModelRef("openrouter", "openai/gpt-6.2-sol")).toBe("openrouter/openai/gpt-6.2-sol");
  });
});

describe("modelsJsonFor", () => {
  it("points the built-in provider at the proxy, with the token read from the env at request time", () => {
    const json = parse(modelsJsonFor("anthropic", PROXY, PI_MODELS.anthropic));
    expect(Object.keys(json.providers)).toEqual(["anthropic"]);
    // pi 1.8.0 adds /v1/messages itself; the token goes as x-api-key (checked on a loopback fake).
    expect(json.providers.anthropic).toEqual({ baseUrl: PROXY, apiKey: `$${PI_PROXY_TOKEN_ENV}` });
    expect(PI_PROXY_TOKEN_ENV).toBe("POLVO_MODEL_PROXY_TOKEN");
  });

  it("openai: the proxy's /v1, pi's own catalog entries kept", () => {
    const json = parse(modelsJsonFor("openai", PROXY, PI_MODELS.openai));
    expect(json.providers.openai).toEqual({
      baseUrl: `${PROXY}/v1`,
      apiKey: "$POLVO_MODEL_PROXY_TOKEN",
    });
  });

  it("openrouter: every model declared on Chat Completions, the only route the proxy opens", () => {
    const json = parse(modelsJsonFor("openrouter", `${PROXY}/`, PI_MODELS.openrouter));
    const p = json.providers.openrouter!;
    expect(p.baseUrl).toBe(`${PROXY}/v1`);
    expect(p.apiKey).toBe("$POLVO_MODEL_PROXY_TOKEN");
    expect(p.compat).toEqual({ thinkingFormat: "openrouter" });
    expect(p.models?.map((m) => m.id)).toEqual(PI_MODELS.openrouter.map((m) => m.id));
    for (const m of p.models ?? []) {
      expect(m.api).toBe("openai-completions");
      expect(m.contextWindow).toBe(
        PI_MODELS.openrouter.find((x) => x.id === m.id)?.contextWindowTokens,
      );
      expect(m.input).toEqual(["text", "image"]);
      expect(m.reasoning).toBe(true);
    }
  });

  it("a trailing slash on the proxy URL is dropped", () => {
    expect(parse(modelsJsonFor("anthropic", `${PROXY}/`, [])).providers.anthropic?.baseUrl).toBe(
      PROXY,
    );
  });

  it("refuses a proxy URL that is not http(s), or carries a query or credentials", () => {
    for (const bad of [
      "",
      "file:///x",
      "127.0.0.1:4423",
      `${PROXY}?a=1`,
      "http://u:p@127.0.0.1:1",
      `${PROXY}#x`,
    ])
      expect(() => modelsJsonFor("anthropic", bad, []), bad).toThrow(/proxy/);
  });

  it("every request pi sends through the proxy lands on one of the provider's routes", () => {
    const route = (id: PiProviderId, api: keyof typeof PI_API_PATHS): string => {
      const p = parse(modelsJsonFor(id, PROXY, PI_MODELS[id])).providers[id]!;
      return `POST ${new URL(p.baseUrl).pathname.replace(/\/$/, "")}${PI_API_PATHS[api]}`;
    };
    for (const id of PI_PROVIDER_IDS) {
      const routes = upstreamAuthOf(id, "k")!.routes;
      const declared = parse(modelsJsonFor(id, PROXY, PI_MODELS[id])).providers[id]!.models;
      const apis = declared
        ? declared.map((m) => m.api as keyof typeof PI_API_PATHS)
        : [PI_PROVIDERS[id].api];
      for (const api of apis) expect(routes, `${id} ${api}`).toContain(route(id, api));
    }
  });
});
