/**
 * The two web tools every agent has (`everyAgent`), served through the tool proxy like any app
 * tool, so they work inside a sandbox whose network is closed to curl:
 *
 * - `search_web`: Tavily search. Titles, links, short snippets and dates; optionally Tavily's own
 *   short answer.
 * - `ask_web`: a question answered from the live web by Perplexity Sonar Pro, through OpenRouter,
 *   with the sources it cites.
 *
 * Both are `read` (no approval), and their output reaches the model as untrusted content. A missing
 * key, a refused key or a provider error is an answer the agent can relay (`ok: false`), not a
 * thrown error. Keys stay inside `WebKeys.use` and only ever go in an Authorization header.
 */
import { defineTool, type SpaceRef, type ToolCallContext, type ToolDef } from "@polvo/kernel";
import { z } from "zod";

import { clip, openRouterCitations, readCapped, usdToMicrousd, type FetchLike } from "./http.js";

export const TAVILY_URL = "https://api.tavily.com/search";
export const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
export const SONAR_MODEL = "perplexity/sonar-pro";

/** Tavily: a basic search is one credit, about $0.008 on pay-as-you-go. */
export const TAVILY_CREDIT_MICROUSD = 8_000;
/** Sonar Pro: request fee plus tokens, typically $0.01 to $0.03. The budget check uses this. */
export const SONAR_ESTIMATE_MICROUSD = 30_000;

export const LIMITS = {
  snippetChars: 500,
  titleChars: 200,
  tavilyAnswerChars: 1_000,
  answerChars: 6_000,
  citations: 20,
  responseBytes: 2_000_000,
  searchTimeoutMs: 30_000,
  askTimeoutMs: 90_000,
  sonarMaxTokens: 1_200,
} as const;

export type WebProvider = "tavily" | "openrouter";

/**
 * The agent whose run or voice call called a web tool. Absent when the owner or a plugin called it.
 * `anyAgent`: no run, only the question "could some agent use a key" (a readiness check): keys
 * granted to any agent count too.
 */
export type WebKeyCaller =
  | {
      agentId: string;
      /**
       * The run's (or the call's) granted credential ids: a key granted to the agent is used only
       * when listed here.
       */
      credentialIds: readonly string[];
    }
  | { anyAgent: true };

/** Where the keys come from (the composition root: a saved key in the space, else the env). */
export interface WebKeys {
  /**
   * Runs `fn` with the provider's key, or answers `{ found: false }` when none is set. `caller` is
   * the calling agent: a source may hold keys only that agent may use.
   */
  use<T>(
    space: SpaceRef,
    provider: WebProvider,
    fn: (key: string) => Promise<T>,
    caller?: WebKeyCaller,
  ): Promise<{ found: true; value: T } | { found: false }>;
}

export interface WebToolsDeps {
  keys: WebKeys;
  fetch?: FetchLike;
}

export const NOT_SET_UP = {
  tavily:
    "Web search is not set up: add a Tavily key in Settings › Keys & logins (or set POLVO_TAVILY_API_KEY). Tell the owner; until then, work from what you were given.",
  openrouter:
    "Asking the web is not set up: add an OpenRouter key in Settings › Keys & logins (or set POLVO_OPENROUTER_API_KEY). Tell the owner; until then, work from what you were given.",
} as const;

const failed = z.strictObject({ ok: z.literal(false), message: z.string() });

const searchResult = z.strictObject({
  title: z.string(),
  url: z.string(),
  snippet: z.string(),
  published: z.string().optional(),
});

const searchOutput = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    query: z.string(),
    answer: z.string().optional(),
    results: z.array(searchResult),
  }),
  failed,
]);

const askOutput = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    answer: z.string(),
    citations: z.array(z.strictObject({ url: z.string(), title: z.string().optional() })),
    model: z.string(),
  }),
  failed,
]);

type Failed = z.infer<typeof failed>;

/** What a provider's HTTP status means, in words an agent can pass on. */
function httpProblem(provider: string, status: number): string {
  if (status === 401 || status === 403)
    return `${provider} refused the key (HTTP ${status}). The owner should check it in Settings › Keys & logins.`;
  if (status === 402 || status === 432 || status === 433)
    return `${provider} says the account is out of credit (HTTP ${status}). Tell the owner.`;
  if (status === 429) return `${provider} is rate-limiting requests (HTTP 429). Wait a minute and try once more.`;
  if (status >= 500) return `${provider} had an error (HTTP ${status}). Try once more later.`;
  return `${provider} could not answer this request (HTTP ${status}).`;
}

const errorName = (err: unknown) => (err instanceof Error ? err.name : "error");

/** POSTs JSON with the key as a bearer token and reads a capped JSON body. Never throws on HTTP. */
async function postJson(
  doFetch: FetchLike,
  url: string,
  key: string,
  body: unknown,
  o: { provider: string; timeoutMs: number; signal: AbortSignal; headers?: Record<string, string> },
): Promise<{ ok: true; json: unknown } | { ok: false; message: string; billed: boolean }> {
  const timeout = AbortSignal.timeout(o.timeoutMs);
  let res: Response;
  try {
    res = await doFetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...o.headers },
      body: JSON.stringify(body),
      // The key rides in a header: never follow a redirect to wherever a provider points.
      redirect: "error",
      signal: AbortSignal.any([o.signal, timeout]),
    });
  } catch (err) {
    if (o.signal.aborted) throw err;
    if (timeout.aborted) return { ok: false, message: `${o.provider} did not answer in time. Try once more.`, billed: false };
    return { ok: false, message: `Could not reach ${o.provider} (${errorName(err)}).`, billed: false };
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined); // ignore: the HTTP status is the answer; this only drops the body
    return { ok: false, message: httpProblem(o.provider, res.status), billed: false };
  }
  try {
    return { ok: true, json: JSON.parse(await readCapped(res, LIMITS.responseBytes)) as unknown };
  } catch (err) {
    if (o.signal.aborted) throw err;
    return { ok: false, message: `${o.provider} sent an answer that could not be read.`, billed: true };
  }
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

const isHttpUrl = (v: unknown): v is string => typeof v === "string" && /^https?:\/\/\S+$/i.test(v);

/**
 * Sonar fetches pages a question names, so injected text could make an agent ask for
 * `https://attacker.tld/?d=<secret>` and leak data in the request. A question is refused when a link
 * in it carries a query string, a fragment, a user:password@ part or a scheme other than http(s).
 * Plain addresses (scheme, host, path) stay allowed.
 *
 * Accepted risk, on purpose: data can still leave through path segments, or through the question
 * text itself, which Perplexity (and Tavily, for search_web) receive. Both tools are read-only, and
 * the owner accepted web tools that are always on.
 */
const SCHEMED_URL = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`]+/gi;
const BARE_URL = /(?:^|[\s(<"'`])((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?[/?#][^\s<>"'`]*)/gi;
const TRAILING = /[.,;:!?)\]}]+$/;

export const LINK_REFUSED =
  "Ask about a page by its plain address, without ?… parameters, #… fragments or user:password@ parts, and only with http(s) links. Then ask again.";

/** True when a link in `text` could carry data out (see above). */
export function hasRiskyLink(text: string): boolean {
  for (const m of text.matchAll(SCHEMED_URL)) {
    const raw = m[0].replace(TRAILING, "");
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      // ignore: a link we cannot parse is refused as risky
      return true;
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") return true;
    if (u.username || u.password || raw.includes("?") || raw.includes("#")) return true;
  }
  for (const m of text.matchAll(BARE_URL)) {
    const raw = m[1]!.replace(TRAILING, "");
    if (raw.includes("?") || raw.includes("#")) return true;
  }
  return false;
}

/** Keeps paragraphs, trims the ends, cuts at `max` characters. */
function clipAnswer(text: string, max: number): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

export function webTools(deps: WebToolsDeps): ToolDef[] {
  const doFetch = deps.fetch ?? fetch;

  const search = defineTool({
    name: "search_web",
    title: "Search the web",
    description:
      "Searches the web (Tavily) and returns the top results: title, link, a short snippet and the date when known. " +
      "Use it for anything on the web instead of curl. Run several different searches for a real question, prefer primary sources, " +
      "and cite the links and dates you use. Set topic to news for recent events.",
    input: z.strictObject({
      query: z.string().trim().min(2).max(400).describe("What to search for, as you would type it into a search engine."),
      max_results: z.number().int().min(1).max(10).default(5).describe("How many results, 1 to 10. Default 5."),
      topic: z.enum(["general", "news"]).default("general").describe("`news` for recent events, else `general`."),
      time_range: z
        .enum(["day", "week", "month", "year"])
        .optional()
        .describe("Only results from the last day, week, month or year."),
      include_answer: z.boolean().default(false).describe("Also return a short answer written from the results."),
    }),
    output: searchOutput,
    effect: "read",
    everyAgent: true,
    untrusted: true,
    estimateCost: () => TAVILY_CREDIT_MICROUSD,
    async execute(input, ctx) {
      ctx.emit({ type: "progress", message: `Searching the web: ${clip(input.query, 80)}` });
      const r = await withKey(deps.keys, ctx, "tavily", (key) =>
        postJson(
          doFetch,
          TAVILY_URL,
          key,
          {
            query: input.query,
            max_results: input.max_results,
            topic: input.topic,
            search_depth: "basic",
            include_answer: input.include_answer,
            include_usage: true,
            ...(input.time_range ? { time_range: input.time_range } : {}),
          },
          { provider: "Tavily", timeoutMs: LIMITS.searchTimeoutMs, signal: ctx.signal },
        ),
      );
      if ("missing" in r) return { output: r.missing };
      if (!r.ok) return { output: { ok: false as const, message: r.message } };
      const body = (r.json ?? {}) as Record<string, unknown>;
      const credits = Number((body.usage as { credits?: unknown } | undefined)?.credits);
      const costMicrousd = (Number.isFinite(credits) && credits >= 0 ? credits : 1) * TAVILY_CREDIT_MICROUSD;
      const results = (Array.isArray(body.results) ? (body.results as Record<string, unknown>[]) : [])
        .filter((x) => x && isHttpUrl(x.url))
        .slice(0, input.max_results)
        .map((x) => {
          const published = str(x.published_date).trim();
          return {
            title: clip(str(x.title) || str(x.url), LIMITS.titleChars),
            url: str(x.url),
            snippet: clip(str(x.content), LIMITS.snippetChars),
            ...(published ? { published } : {}),
          };
        });
      const answer = clipAnswer(str(body.answer), LIMITS.tavilyAnswerChars);
      return {
        output: { ok: true as const, query: input.query, ...(input.include_answer && answer ? { answer } : {}), results },
        costMicrousd,
      };
    },
  });

  const ask = defineTool({
    name: "ask_web",
    title: "Ask the web",
    description:
      "Asks a question that is answered from the live web (Perplexity Sonar Pro) and returns the answer with the sources it cites. " +
      "Use it for a direct factual question or a quick overview; use search_web to find and compare sources yourself. " +
      "Check what matters against the cited sources, and give their links and dates.",
    input: z.strictObject({
      question: z.string().trim().min(3).max(2_000).describe("The question, in full sentences, with any context that narrows it."),
    }),
    output: askOutput,
    effect: "read",
    everyAgent: true,
    untrusted: true,
    estimateCost: () => SONAR_ESTIMATE_MICROUSD,
    async execute(input, ctx) {
      if (hasRiskyLink(input.question)) return { output: { ok: false as const, message: LINK_REFUSED } };
      ctx.emit({ type: "progress", message: `Asking the web: ${clip(input.question, 80)}` });
      const r = await withKey(deps.keys, ctx, "openrouter", (key) =>
        postJson(
          doFetch,
          OPENROUTER_URL,
          key,
          {
            model: SONAR_MODEL,
            messages: [
              {
                role: "system",
                content:
                  "Answer from current web sources. Be concise and specific, give dates for time-sensitive facts, and say when sources disagree or are missing.",
              },
              { role: "user", content: input.question },
            ],
            max_tokens: LIMITS.sonarMaxTokens,
            usage: { include: true },
          },
          { provider: "OpenRouter", timeoutMs: LIMITS.askTimeoutMs, signal: ctx.signal, headers: { "X-Title": "polvo" } },
        ),
      );
      if ("missing" in r) return { output: r.missing };
      if (!r.ok)
        return {
          output: { ok: false as const, message: r.message },
          ...(r.billed ? { costMicrousd: SONAR_ESTIMATE_MICROUSD } : {}),
        };
      const body = (r.json ?? {}) as Record<string, unknown>;
      const costMicrousd = usdToMicrousd((body.usage as { cost?: unknown } | undefined)?.cost) || SONAR_ESTIMATE_MICROUSD;
      const choice = (body.choices as { message?: { content?: unknown } }[] | undefined)?.[0];
      const answer = clipAnswer(str(choice?.message?.content), LIMITS.answerChars);
      if (!answer)
        return { output: { ok: false as const, message: "The web answer came back empty. Try rephrasing, or use search_web." }, costMicrousd };
      return {
        output: {
          ok: true as const,
          answer,
          citations: openRouterCitations(body).slice(0, LIMITS.citations),
          model: str(body.model) || SONAR_MODEL,
        },
        costMicrousd,
      };
    },
  });

  return [search, ask];
}

/** The agent a web tool runs for: its run's, or on a voice call the call's agent (no run there). */
function callerOf(ctx: Pick<ToolCallContext, "run" | "call">): WebKeyCaller | undefined {
  const by = ctx.run ?? ctx.call;
  return by ? { agentId: by.agentId, credentialIds: by.credentialIds } : undefined;
}

/** Reads the key on every call, so a key saved or granted mid-conversation works on the next one. */
async function withKey<T>(
  keys: WebKeys,
  ctx: Pick<ToolCallContext, "space" | "run" | "call">,
  provider: WebProvider,
  fn: (key: string) => Promise<T>,
): Promise<T | { missing: Failed }> {
  const r = await keys.use(
    ctx.space,
    provider,
    fn,
    callerOf(ctx),
  );
  return r.found ? r.value : { missing: { ok: false, message: NOT_SET_UP[provider] } };
}
