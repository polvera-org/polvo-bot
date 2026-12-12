export * from "./route.js";
export * from "./assist.js";
export * from "./stream.js";
export { DEFAULT_BASE_URL, DEFAULT_FALLBACK, DEFAULT_PRIMARY, parseFirstJsonObject, usdToMicrousd } from "./client.js";
export type { Attempt, FetchLike } from "./client.js";

/** Reads the router settings from an env-like object the caller passes in (never from process.env). */
export function routerConfigFromEnv(env: Record<string, string | undefined>): {
  apiKey: string | null;
  primary?: string;
  fallback?: string;
} {
  const key = env.POLVO_OPENROUTER_API_KEY?.trim();
  const cfg: { apiKey: string | null; primary?: string; fallback?: string } = { apiKey: key ? key : null };
  if (env.POLVO_ROUTER_MODEL?.trim()) cfg.primary = env.POLVO_ROUTER_MODEL.trim();
  if (env.POLVO_ROUTER_FALLBACK?.trim()) cfg.fallback = env.POLVO_ROUTER_FALLBACK.trim();
  return cfg;
}

export * from "./quality-judge.js";
