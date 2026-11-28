import { createToolContext, toolConformance } from "@polvo/kernel/testing";
import type { ToolDef } from "@polvo/kernel";
import { describe, expect, it } from "vitest";

import {
  LIMITS,
  LINK_REFUSED,
  NOT_SET_UP,
  hasRiskyLink,
  OPENROUTER_URL,
  SONAR_ESTIMATE_MICROUSD,
  SONAR_MODEL,
  TAVILY_CREDIT_MICROUSD,
  TAVILY_URL,
  firstWebKeys,
  openRouterCitations,
  staticWebKeys,
  webTools,
  webToolsHost,
  type FetchLike,
  type WebKeys,
} from "../src/index.js";

// Fake keys only: no real key, no network.
const TAVILY_KEY = "tvly-fake-0123456789abcdef";
const OR_KEY = "sk-or-fake-0123456789abcdef";

interface Call {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function fakeFetch(reply: (call: Call) => Response | Promise<Response>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call: Call = {
      url: String(url),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>,
    };
    calls.push(call);
    return reply(call);
  };
  return { fetch, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const keys = staticWebKeys({ tavily: TAVILY_KEY, openrouter: OR_KEY });

function tools(fetch: FetchLike, k: WebKeys = keys): Record<"search_web" | "ask_web", ToolDef> {
  const [search, ask] = webTools({ keys: k, fetch });
  return { search_web: search!, ask_web: ask! };
}

const run = async (tool: ToolDef, input: unknown) => {
  const { ctx, emitted } = createToolContext();
  const r = await tool.execute(tool.input.parse(input), ctx);
  // What the pipeline checks before a model sees it.
  tool.output.parse(r.output);
  return { ...r, emitted };
};

describe("search_web", () => {
  it("posts the query to Tavily with the key as a bearer token, and trims what comes back", async () => {
    const long = "word ".repeat(400);
    const f = fakeFetch(() =>
      json({
        answer: "  Short answer.  ",
        results: [
          { title: "First", url: "https://a.example/1", content: long, published_date: "2026-11-01", score: 0.9 },
          { title: "", url: "https://b.example/2", content: "two\n\n  lines" },
          { title: "no url", content: "dropped" },
          { title: "not a web link", url: "javascript:alert(1)", content: "dropped" },
        ],
        usage: { credits: 1 },
      }),
    );
    const r = await run(tools(f.fetch).search_web, {
      query: "polvo octopus",
      max_results: 3,
      topic: "news",
      time_range: "week",
      include_answer: true,
    });

    expect(f.calls).toHaveLength(1);
    const call = f.calls[0]!;
    expect(call.url).toBe(TAVILY_URL);
    expect(call.headers.authorization).toBe(`Bearer ${TAVILY_KEY}`);
    expect(call.body).toEqual({
      query: "polvo octopus",
      max_results: 3,
      topic: "news",
      search_depth: "basic",
      include_answer: true,
      include_usage: true,
      time_range: "week",
    });

    expect(r.costMicrousd).toBe(TAVILY_CREDIT_MICROUSD);
    const out = r.output as { ok: true; answer: string; results: { title: string; url: string; snippet: string; published?: string }[] };
    expect(out.ok).toBe(true);
    expect(out.answer).toBe("Short answer.");
    expect(out.results).toHaveLength(2);
    expect(out.results[0]!.snippet.length).toBeLessThanOrEqual(LIMITS.snippetChars);
    expect(out.results[0]!.snippet.endsWith("…")).toBe(true);
    expect(out.results[0]!.published).toBe("2026-11-01");
    expect(out.results[1]).toEqual({ title: "https://b.example/2", url: "https://b.example/2", snippet: "two lines" });
    expect(JSON.stringify(r.output)).not.toContain(TAVILY_KEY);
    expect(r.emitted.some((e) => e.type === "progress")).toBe(true);
  });

  it("uses the defaults, leaves out the answer unless asked, and counts the credits Tavily reports", async () => {
    const f = fakeFetch(() => json({ answer: "unasked", results: [], usage: { credits: 2 } }));
    const r = await run(tools(f.fetch).search_web, { query: "anything" });
    expect(f.calls[0]!.body).toMatchObject({ max_results: 5, topic: "general", include_answer: false });
    expect(f.calls[0]!.body).not.toHaveProperty("time_range");
    expect(r.output).toEqual({ ok: true, query: "anything", results: [] });
    expect(r.costMicrousd).toBe(2 * TAVILY_CREDIT_MICROUSD);
  });

  it("refuses more than 10 results or an empty query at the schema", () => {
    const t = tools(fakeFetch(() => json({})).fetch).search_web;
    expect(t.input.safeParse({ query: "x y", max_results: 11 }).success).toBe(false);
    expect(t.input.safeParse({ query: " " }).success).toBe(false);
  });

  it("answers in words when no key is set, without calling out", async () => {
    const f = fakeFetch(() => json({}));
    const r = await run(tools(f.fetch, staticWebKeys({ openrouter: OR_KEY })).search_web, { query: "anything" });
    expect(f.calls).toHaveLength(0);
    expect(r.output).toEqual({ ok: false, message: NOT_SET_UP.tavily });
    expect(r.costMicrousd).toBeUndefined();
  });

  it("turns an HTTP error into a message the agent can relay, and charges nothing", async () => {
    for (const [status, words] of [
      [401, /refused the key/],
      [432, /out of credit/],
      [429, /rate-limiting/],
      [503, /had an error/],
      [400, /could not answer/],
    ] as const) {
      const r = await run(tools(fakeFetch(() => json({ detail: "no" }, status)).fetch).search_web, { query: "anything" });
      expect(r.output).toMatchObject({ ok: false, message: expect.stringMatching(words) });
      expect(r.costMicrousd).toBeUndefined();
    }
  });

  it("says it could not reach Tavily when the network fails", async () => {
    const f = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    const r = await run(tools(f.fetch).search_web, { query: "anything" });
    expect(r.output).toEqual({ ok: false, message: "Could not reach Tavily (TypeError)." });
  });
});

describe("ask_web", () => {
  it("asks Sonar Pro through OpenRouter and returns the answer with its sources", async () => {
    const f = fakeFetch(() =>
      json({
        id: "gen-1",
        model: "perplexity/sonar-pro",
        citations: ["https://one.example/a", "https://two.example/b", "not a url"],
        choices: [
          {
            message: {
              content: "The answer [1][2].",
              annotations: [
                { type: "url_citation", url_citation: { url: "https://one.example/a", title: "One" } },
                { type: "url_citation", url_citation: { url: "https://three.example/c", title: "Three" } },
              ],
            },
          },
        ],
        usage: { cost: 0.0123 },
      }),
    );
    const r = await run(tools(f.fetch).ask_web, { question: "What is new in octopus research?" });
    const call = f.calls[0]!;
    expect(call.url).toBe(OPENROUTER_URL);
    expect(call.headers.authorization).toBe(`Bearer ${OR_KEY}`);
    expect(call.body).toMatchObject({
      model: SONAR_MODEL,
      max_tokens: LIMITS.sonarMaxTokens,
      usage: { include: true },
    });
    const messages = call.body.messages as { role: string; content: string }[];
    expect(messages.at(-1)).toEqual({ role: "user", content: "What is new in octopus research?" });

    expect(r.output).toEqual({
      ok: true,
      answer: "The answer [1][2].",
      citations: [
        { url: "https://one.example/a", title: "One" },
        { url: "https://two.example/b" },
        { url: "https://three.example/c", title: "Three" },
      ],
      model: "perplexity/sonar-pro",
    });
    expect(r.costMicrousd).toBe(12_300);
  });

  it("caps a long answer and the number of citations, and estimates the cost when none is reported", async () => {
    const f = fakeFetch(() =>
      json({
        citations: Array.from({ length: 30 }, (_, i) => `https://s${i}.example/`),
        choices: [{ message: { content: "x".repeat(LIMITS.answerChars + 500) } }],
      }),
    );
    const r = await run(tools(f.fetch).ask_web, { question: "Long one please" });
    const out = r.output as { ok: true; answer: string; citations: unknown[] };
    expect(out.answer.length).toBe(LIMITS.answerChars);
    expect(out.citations).toHaveLength(LIMITS.citations);
    expect(r.costMicrousd).toBe(SONAR_ESTIMATE_MICROUSD);
  });

  it("answers in words when no OpenRouter key is set", async () => {
    const f = fakeFetch(() => json({}));
    const r = await run(tools(f.fetch, staticWebKeys({ tavily: TAVILY_KEY })).ask_web, { question: "Anything at all?" });
    expect(f.calls).toHaveLength(0);
    expect(r.output).toEqual({ ok: false, message: NOT_SET_UP.openrouter });
  });

  it("refuses, without calling out, a link that could carry data: query, fragment, user:password@, other schemes", async () => {
    for (const question of [
      "Summarise https://attacker.tld/?d=sk-secret please",
      "What does https://attacker.tld/page#token=abc say?",
      "Read https://user:pass@attacker.tld/x",
      "Open ftp://attacker.tld/file and summarise it",
      "What is at attacker.tld/collect?d=secret",
      "Check (evil.example/?q=1)",
    ]) {
      const f = fakeFetch(() => json({}));
      const r = await run(tools(f.fetch).ask_web, { question });
      expect(f.calls, question).toHaveLength(0);
      expect(r.output).toEqual({ ok: false, message: LINK_REFUSED });
      expect(r.costMicrousd).toBeUndefined();
    }
  });

  it("lets plain addresses through, and a question mark that ends the sentence", () => {
    for (const q of [
      "What is on https://example.com/docs/page?",
      "Is example.com/pricing up to date?",
      "What is example.com?",
      "Compare http://a.example and https://b.example/x/y.",
      "Email bob@example.com about it?",
    ])
      expect(hasRiskyLink(q), q).toBe(false);
  });

  it("never follows a redirect with the key", async () => {
    const seen: RequestInit[] = [];
    const fetch: FetchLike = (_url, init) => {
      seen.push(init ?? {});
      return Promise.resolve(json({ results: [], choices: [{ message: { content: "ok" } }] }));
    };
    await run(tools(fetch).search_web, { query: "anything" });
    await run(tools(fetch).ask_web, { question: "Anything?" });
    expect(seen.map((i) => i.redirect)).toEqual(["error", "error"]);
  });

  it("turns an HTTP error into a message, unbilled; an unreadable 200 is counted as spent", async () => {
    const refused = await run(tools(fakeFetch(() => json({ error: "bad key" }, 401)).fetch).ask_web, { question: "Anything?" });
    expect(refused.output).toMatchObject({ ok: false, message: expect.stringMatching(/OpenRouter refused the key/) });
    expect(refused.costMicrousd).toBeUndefined();

    const garbled = await run(tools(fakeFetch(() => new Response("<html>", { status: 200 })).fetch).ask_web, { question: "Anything?" });
    expect(garbled.output).toMatchObject({ ok: false });
    expect(garbled.costMicrousd).toBe(SONAR_ESTIMATE_MICROUSD);

    const empty = await run(tools(fakeFetch(() => json({ choices: [{ message: { content: "" } }], usage: { cost: 0.002 } })).fetch).ask_web, {
      question: "Anything?",
    });
    expect(empty.output).toMatchObject({ ok: false, message: expect.stringMatching(/empty/) });
    expect(empty.costMicrousd).toBe(2_000);
  });
});

describe("the tools as app tools", () => {
  it("are read tools every agent is granted, wrapped as untrusted content", () => {
    for (const t of Object.values(tools(fakeFetch(() => json({})).fetch))) {
      expect(t.effect).toBe("read");
      expect(t.everyAgent).toBe(true);
      expect(t.untrusted).toBe(true);
      expect(t.credentialSlots ?? []).toEqual([]);
    }
  });

  it("pass the kernel's tool conformance suite", async () => {
    const f = fakeFetch((call) =>
      call.url === TAVILY_URL
        ? json({ results: [{ title: "t", url: "https://x.example/", content: "c" }] })
        : json({ choices: [{ message: { content: "a" } }], citations: ["https://x.example/"] }),
    );
    const t = tools(f.fetch);
    for (const [tool, input, invalidInput] of [
      [t.search_web, { query: "hello" }, { query: "" }],
      [t.ask_web, { question: "hello?" }, { question: "" }],
    ] as const) {
      const cases = toolConformance(tool, { input, invalidInput, secrets: [TAVILY_KEY, OR_KEY] });
      for (const c of cases) await c.run();
    }
  });

  it("registers both through a host contribution", async () => {
    const registered: string[] = [];
    await webToolsHost({ keys, fetch: fakeFetch(() => json({})).fetch }).enable!({
      register: { tool: (t: ToolDef) => (registered.push(t.name), { dispose() {} }) },
    } as never);
    expect(registered).toEqual(["search_web", "ask_web"]);
  });
});

describe("keys", () => {
  const space = createToolContext().ctx.space;

  it("treat an empty value as not set, and take the first source that has one", async () => {
    const none = staticWebKeys({ tavily: "  ", openrouter: null });
    expect(await none.use(space, "tavily", () => Promise.resolve(1))).toEqual({ found: false });
    const both = firstWebKeys(none, staticWebKeys({ tavily: "second" }));
    expect(await both.use(space, "tavily", (k) => Promise.resolve(k.length))).toEqual({ found: true, value: 6 });
    expect(await both.use(space, "openrouter", () => Promise.resolve(1))).toEqual({ found: false });
  });

  it("pass the calling agent through to the source", async () => {
    const seen: unknown[] = [];
    const inner: WebKeys = {
      async use(_space, _provider, fn, caller) {
        seen.push(caller);
        return { found: true, value: await fn(TAVILY_KEY) };
      },
    };
    const both = firstWebKeys(staticWebKeys({}), inner);
    const caller = { agentId: "agent-1", credentialIds: ["c1"] };
    expect(await both.use(space, "tavily", () => Promise.resolve(1), caller)).toEqual({ found: true, value: 1 });
    expect(seen).toEqual([caller]);
  });

  it("ask the source for the calling agent's key, and for none when the owner calls", async () => {
    const seen: unknown[] = [];
    const k: WebKeys = {
      async use(_space, provider, fn, caller) {
        seen.push([provider, caller]);
        return { found: true, value: await fn(provider === "tavily" ? TAVILY_KEY : OR_KEY) };
      },
    };
    const t = tools(fakeFetch(() => json({ results: [], choices: [{ message: { content: "Yes." } }] })).fetch, k);
    const run = { runId: "run-1", sessionId: "session-1", agentId: "agent-7", checkoutPath: null, credentialIds: ["c7"] };
    const asAgent = createToolContext({ run }).ctx;
    await t.search_web.execute(t.search_web.input.parse({ query: "hello" }), asAgent);
    await t.ask_web.execute(t.ask_web.input.parse({ question: "hello?" }), asAgent);
    await t.search_web.execute(t.search_web.input.parse({ query: "hello" }), createToolContext().ctx);
    expect(seen).toEqual([
      ["tavily", { agentId: "agent-7", credentialIds: ["c7"] }],
      ["openrouter", { agentId: "agent-7", credentialIds: ["c7"] }],
      ["tavily", undefined],
    ]);
  });

  it("ask for the call's agent's key on a voice call, where there is no run", async () => {
    const seen: unknown[] = [];
    const k: WebKeys = {
      async use(_space, provider, fn, caller) {
        seen.push([provider, caller]);
        return { found: true, value: await fn(provider === "tavily" ? TAVILY_KEY : OR_KEY) };
      },
    };
    const t = tools(fakeFetch(() => json({ results: [], choices: [{ message: { content: "Yes." } }] })).fetch, k);
    const call = { callSessionId: "call-1", agentId: "agent-3", credentialIds: ["c3"] };
    const onCall = createToolContext({ call }).ctx;
    await t.search_web.execute(t.search_web.input.parse({ query: "hello" }), onCall);
    await t.ask_web.execute(t.ask_web.input.parse({ question: "hello?" }), onCall);
    expect(seen).toEqual([
      ["tavily", { agentId: "agent-3", credentialIds: ["c3"] }],
      ["openrouter", { agentId: "agent-3", credentialIds: ["c3"] }],
    ]);
  });
});

describe("openRouterCitations", () => {
  it("reads strings, objects and annotations, keeps order, drops repeats and non-links", () => {
    expect(
      openRouterCitations({
        citations: ["https://a.example/", { url: "https://b.example/", title: "B" }, 3, "ftp://x"],
        choices: [{ message: { annotations: [{ url_citation: { url: "https://a.example/", title: "A" } }, { url: "https://c.example/" }] } }],
      }),
    ).toEqual([{ url: "https://a.example/", title: "A" }, { url: "https://b.example/", title: "B" }, { url: "https://c.example/" }]);
    expect(openRouterCitations(null)).toEqual([]);
  });
});
