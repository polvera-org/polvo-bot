// The model providers a pi run may use in v1: API keys only, each reached through the engine's
// model proxy (`withUpstreamAuth`), so the key stays host-side. Their upstream routes are fixed
// paths the proxy's exact route allowlist can name; a provider whose URLs carry a parameter
// (Gemini's REST API) waits until the proxy matches patterns, or is reached through OpenRouter.
//
// What pi 1.8.0 sends, checked against a loopback fake with `models.json` pointing at it
// (2026-12-07, no provider reached):
//   anthropic   baseUrl <proxy>      POST /v1/messages?beta=true   x-api-key: <token>
//   openai      baseUrl <proxy>/v1   POST /v1/responses            authorization: Bearer <token>
//   openrouter  baseUrl <proxy>/v1   POST /v1/chat/completions     authorization: Bearer <token>
//               (only for a model on `openai-completions`: pi's catalog puts OpenRouter's Claude
//               models on `anthropic-messages`, which would post to <baseUrl>/v1/messages)
import type { UpstreamAuth } from "@polvo/kernel";

export const PI_PROVIDER_IDS = ["anthropic", "openai", "openrouter"] as const;
export type PiProviderId = (typeof PI_PROVIDER_IDS)[number];

/** pi's wire APIs a v1 provider uses (`api` in models.json). */
export type PiApi = "anthropic-messages" | "openai-responses" | "openai-completions";

/** The path pi 1.8.0 adds to a provider's `baseUrl` for each API (checked, as above). */
export const PI_API_PATHS: Readonly<Record<PiApi, string>> = {
  "anthropic-messages": "/v1/messages",
  "openai-responses": "/responses",
  "openai-completions": "/chat/completions",
};

export interface PiProvider {
  id: PiProviderId;
  name: string;
  /** The upstream the proxy forwards to. */
  baseUrl: string;
  /** The proxy's allowlist for this provider: every route a run needs, nothing else. */
  routes: readonly string[];
  /** The API pi's own catalog uses for this provider's models. */
  api: PiApi;
  /** Added to the proxy URL in models.json, so pi's path lands on a route. */
  proxyPath: "" | "/v1";
  /**
   * Whether models.json declares the run's models itself, on `api`. Only where pi's catalog has
   * models on an API the routes do not cover (OpenRouter). Elsewhere pi's catalog entries are
   * kept, with their per-model settings (thinking format, adaptive thinking, ...).
   */
  declareModels: boolean;
  /**
   * pi `compat` settings for the provider in models.json, where pi would otherwise detect them
   * from the upstream's host name, which the proxy URL hides.
   */
  compat?: Readonly<Record<string, unknown>>;
  /** The variable pi reads the key from when it talks to the provider directly. */
  envKey: string;
  /** The headers the proxy adds for `secret`. */
  headers(secret: string): Record<string, string>;
  /**
   * The headers that carry `secret` (the provider's key, or the model proxy's run token, which the
   * proxy takes as either) on pi's own requests: polvo's gate sets them over models.json's
   * placeholder key (#367).
   */
  keyHeaders(secret: string): Record<string, string>;
}

const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });

export const PI_PROVIDERS: Readonly<Record<PiProviderId, PiProvider>> = {
  anthropic: {
    id: "anthropic",
    name: "Anthropic",
    baseUrl: "https://api.anthropic.com",
    routes: ["POST /v1/messages", "POST /v1/messages/count_tokens"],
    api: "anthropic-messages",
    proxyPath: "",
    declareModels: false,
    envKey: "ANTHROPIC_API_KEY",
    headers: (secret) => ({ "x-api-key": secret }),
    keyHeaders: (secret) => ({ "x-api-key": secret }),
  },
  openai: {
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com",
    routes: ["POST /v1/responses", "POST /v1/chat/completions"],
    api: "openai-responses",
    proxyPath: "/v1",
    declareModels: false,
    envKey: "OPENAI_API_KEY",
    headers: bearer,
    keyHeaders: bearer,
  },
  openrouter: {
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api",
    routes: ["POST /v1/chat/completions"],
    api: "openai-completions",
    proxyPath: "/v1",
    declareModels: true,
    compat: { thinkingFormat: "openrouter" },
    envKey: "OPENROUTER_API_KEY",
    headers: bearer,
    // Both: a run without the proxy keeps pi's catalog, whose OpenRouter Claude models are on
    // `anthropic-messages`, sending the key as x-api-key (checked); the others send a bearer.
    keyHeaders: (secret) => ({ ...bearer(secret), "x-api-key": secret }),
  },
};

/** The hosts pi itself must reach (the harness's `modelHosts`). */
export const PI_MODEL_HOSTS: readonly string[] = [
  "api.anthropic.com",
  "api.openai.com",
  "openrouter.ai",
];

/**
 * The variable that carried the proxy's per-run token in pi's env before #367. Nothing sets it
 * now; the gate still drops it from pi's env, with the providers' key variables.
 */
export const PI_PROXY_TOKEN_ENV = "POLVO_MODEL_PROXY_TOKEN";

/**
 * The key models.json gives pi: not a secret. pi 1.8.0 sends nothing without a non-empty key
 * ("No API key found", checked), and polvo's gate replaces it with the run's credential on every
 * request (`keyHeaders`). A request without the gate goes out with this and is refused.
 */
export const PI_KEY_PLACEHOLDER = "polvo-gate-sets-the-key";

/** What the gate sets on pi's requests, written to the run's key file (`{ headers }`). */
export function keyHeadersOf(provider: PiProviderId, secret: string): Record<string, string> {
  return PI_PROVIDERS[provider].keyHeaders(secret);
}

export function isPiProvider(id: string): id is PiProviderId {
  return (PI_PROVIDER_IDS as readonly string[]).includes(id);
}

/**
 * S-01: what the engine's model proxy adds host-side for `secret`: the provider's upstream, its
 * auth header and its routes, each call a fresh copy. Null without a key: nothing to proxy.
 */
export function upstreamAuthOf(provider: PiProviderId, secret: string): UpstreamAuth | null {
  if (!secret.trim()) return null;
  const p = PI_PROVIDERS[provider];
  return { baseUrl: p.baseUrl, headers: p.headers(secret), routes: [...p.routes] };
}

/** The key in its variable: only for `pi auth check` in the health check, which runs no command. */
export function directEnvOf(provider: PiProviderId, secret: string): Record<string, string> {
  return { [PI_PROVIDERS[provider].envKey]: secret };
}
