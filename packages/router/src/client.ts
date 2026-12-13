// The one HTTP client: OpenRouter chat completions, fetch-based and injectable.
// Never throws: every outcome is a value. The API key is only ever put in the
// Authorization header; it is not logged, returned or included in errors.

export const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
export const DEFAULT_PRIMARY = "cloudflare/clef-flash";
export const DEFAULT_FALLBACK = "openai/gpt-6-luna-decisions";

export type FetchLike = typeof fetch;

export interface ChatRequest {
  apiKey: string;
  fetch: FetchLike;
  baseUrl: string;
  model: string;
  system: string;
  user: string;
  schemaName: string;
  schema: Record<string, unknown>;
  provider?: { order: string[]; allow_fallbacks: boolean };
  sessionId?: string;
  reasoning?: { effort: "low" | "medium" | "high" } | { enabled: false };
  temperature?: number | null;
  maxTokens: number;
  timeoutMs: number;
}

export type ChatFailure = "timeout" | "network" | "http" | "empty";

export type ChatUsage = { promptTokens: number; completionTokens: number; cachedTokens: number };

export type ChatResult =
  | { ok: true; content: string; costMicrousd: number; usage?: ChatUsage }
  | { ok: false; failure: ChatFailure; detail: string; costMicrousd: number };

/** USD (float, as OpenRouter reports it) to integer micro-USD. */
export function usdToMicrousd(usd: unknown): number {
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd <= 0) return 0;
  return Math.round(usd * 1_000_000);
}

export async function chat(r: ChatRequest): Promise<ChatResult> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      ctrl.abort();
      resolve("timeout");
    }, r.timeoutMs);
  });
  const url = `${r.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const body = {
    model: r.model,
    messages: [
      { role: "system", content: r.system },
      { role: "user", content: r.user },
    ],
    temperature: r.temperature === null ? undefined : (r.temperature ?? 0),
    provider: r.provider,
    session_id: r.sessionId,
    reasoning: r.reasoning,
    max_tokens: r.maxTokens,
    response_format: {
      type: "json_schema",
      json_schema: { name: r.schemaName, strict: true, schema: r.schema },
    },
    // asks OpenRouter to include usage.cost in the response
    usage: { include: true },
  };
  try {
    const run = (async (): Promise<ChatResult> => {
      let res: Response;
      try {
        res = await r.fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${r.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
      } catch (e) {
        if (ctrl.signal.aborted) return { ok: false, failure: "timeout", detail: "timeout", costMicrousd: 0 };
        return { ok: false, failure: "network", detail: errName(e), costMicrousd: 0 };
      }
      if (!res.ok) {
        return { ok: false, failure: "http", detail: `http ${res.status}`, costMicrousd: 0 };
      }
      let json: unknown;
      try {
        json = await res.json();
      } catch {
        // ignore: a body that is not JSON is the "empty" failure, reported as such
        return { ok: false, failure: "empty", detail: "response body is not JSON", costMicrousd: 0 };
      }
      const cost = usdToMicrousd(pick(json, ["usage", "cost"]));
      const content = pick(json, ["choices", 0, "message", "content"]);
      if (typeof content !== "string" || content.trim() === "") {
        return { ok: false, failure: "empty", detail: "no message content", costMicrousd: cost };
      }
      const usage = usageOf(json);
      return { ok: true, content, costMicrousd: cost, ...(usage ? { usage } : {}) };
    })();
    const winner = await Promise.race([run, timedOut]);
    if (winner === "timeout") {
      void run.catch(() => undefined); // ignore: the timeout is the answer; a late failure has no reader
      return { ok: false, failure: "timeout", detail: "timeout", costMicrousd: 0 };
    }
    return winner;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function usageOf(json: unknown): ChatUsage | undefined {
  const prompt = pick(json, ["usage", "prompt_tokens"]);
  const completion = pick(json, ["usage", "completion_tokens"]);
  const cached = pick(json, ["usage", "prompt_tokens_details", "cached_tokens"]);
  if (!isTokenCount(prompt) || !isTokenCount(completion)) return undefined;
  return { promptTokens: prompt, completionTokens: completion, cachedTokens: isTokenCount(cached) ? cached : 0 };
}

function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function errName(e: unknown): string {
  return e instanceof Error ? e.name : "error";
}

function pick(v: unknown, path: (string | number)[]): unknown {
  let cur: unknown = v;
  for (const k of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string | number, unknown>)[k];
  }
  return cur;
}

/** Tolerant parser: the whole string, else the first balanced `{...}` object. */
export function parseFirstJsonObject(text: string): unknown {
  const t = text.trim();
  try {
    const whole: unknown = JSON.parse(t);
    if (whole !== null && typeof whole === "object" && !Array.isArray(whole)) return whole;
  } catch {
    // ignore: not JSON as a whole, so look for an object inside it
  }
  let from = t.indexOf("{");
  while (from !== -1) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = from; i < t.length; i++) {
      const c = t[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(t.slice(from, i + 1)) as unknown;
          } catch {
            // ignore: balanced but not JSON; try the next "{"
            break;
          }
        }
      }
    }
    from = t.indexOf("{", from + 1);
  }
  return undefined;
}

export function clip(s: string, max: number): string {
  const one = s.length > max ? s.slice(0, max) : s;
  return one;
}

export interface ModelChainOptions {
  primary: string;
  fallback: string;
}

export interface Attempt {
  model: string;
  outcome: "ok" | ChatFailure | "invalid";
}
