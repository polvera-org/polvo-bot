import { describe, expect, it } from "vitest";
import {
  PROMPT_CAP,
  buildRouterMessage,
  createAssist,
  createRouter,
  parseFirstJsonObject,
  routerConfigFromEnv,
  type Candidate,
  type RouterInput,
} from "../src/index.js";

const C: Candidate[] = [
  { harness: "claude", model: "haiku", name: "Haiku", tier: "fast" },
  { harness: "claude", model: "opus", name: "Opus", tier: "deep" },
  { harness: "cursor", model: "auto", name: "Cursor", tier: "balanced", note: "ide" },
];
const DEFAULT = C[1] as Candidate;
const input = (over: Partial<RouterInput> = {}): RouterInput => ({
  prompt: "fix the typo in README",
  agent: { name: "Scout", description: "small fixes" },
  candidates: C,
  hasWorkspace: true,
  hasAttachments: false,
  ...over,
});

const ok = (content: string, cost?: number): Response =>
  new Response(JSON.stringify({ choices: [{ message: { content } }], usage: cost === undefined ? {} : { cost } }), { status: 200 });

interface Call {
  url: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}
function fake(handlers: ((c: Call, signal: AbortSignal | undefined) => Promise<Response> | Response)[]) {
  const calls: Call[] = [];
  const f = ((url: string, init: RequestInit) => {
    const c: Call = {
      url,
      body: JSON.parse(init.body as string) as Record<string, unknown>,
      headers: init.headers as Record<string, string>,
    };
    calls.push(c);
    const h = handlers[Math.min(calls.length - 1, handlers.length - 1)]!;
    return Promise.resolve(h(c, init.signal ?? undefined));
  }) as unknown as typeof fetch;
  return { f, calls };
}
const hang = (_c: Call, signal?: AbortSignal): Promise<Response> =>
  new Promise((_res, rej) => signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));

describe("route", () => {
  it("happy path: primary pick, cost in micro-USD", async () => {
    const { f, calls } = fake([() => ok('{"choice":0,"reason":"tiny edit"}', 0.000123)]);
    const d = await createRouter({ apiKey: "k", fetch: f }).route(input(), DEFAULT);
    expect(d.candidate).toBe(C[0]);
    expect(d.source).toBe("router");
    expect(d.reason).toBe("tiny edit");
    expect(d.costMicrousd).toBe(123);
    expect(d.modelUsed).toBe("cloudflare/clef-flash");
    expect(d.skipped).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(calls[0]!.headers.authorization).toBe("Bearer k");
    expect(calls[0]!.body.temperature).toBe(0);
    expect(calls[0]!.body.max_tokens).toBe(120);
    expect((calls[0]!.body.response_format as { type: string }).type).toBe("json_schema");
  });

  it("primary timeout then fallback; both costs add", async () => {
    const { f, calls } = fake([hang, () => ok('{"choice":2,"reason":"ide task"}', 0.00005)]);
    const d = await createRouter({ apiKey: "k", fetch: f, timeoutMs: 20 }).route(input(), DEFAULT);
    expect(d.source).toBe("fallback");
    expect(d.candidate).toBe(C[2]);
    expect(d.modelUsed).toBe("openai/gpt-6-luna-decisions");
    expect(d.attempts.map((a) => a.outcome)).toEqual(["timeout", "ok"]);
    expect(calls.map((c) => c.body.model)).toEqual(["cloudflare/clef-flash", "openai/gpt-6-luna-decisions"]);
    expect(d.costMicrousd).toBe(50);
  });

  it("a fetch that ignores the abort signal still times out", async () => {
    const { f } = fake([() => new Promise<Response>(() => undefined), () => ok('{"choice":1,"reason":"x"}')]);
    const d = await createRouter({ apiKey: "k", fetch: f, timeoutMs: 20 }).route(input(), DEFAULT);
    expect(d.source).toBe("fallback");
  });

  it("both fail: agent default, skipped, never throws", async () => {
    const { f } = fake([() => new Response("no", { status: 500 }), () => Promise.reject(new TypeError("boom"))]);
    const d = await createRouter({ apiKey: "k", fetch: f }).route(input(), DEFAULT);
    expect(d.source).toBe("agent_default");
    expect(d.candidate).toBe(DEFAULT);
    expect(d.skipped?.code).toBe("all_failed");
    expect(d.attempts.map((a) => a.outcome)).toEqual(["http", "network"]);
    expect(d.modelUsed).toBeNull();
  });

  it("invalid JSON on primary falls to fallback; tolerant parse extracts embedded object", async () => {
    const { f } = fake([() => ok("not json at all"), () => ok('Sure! {"choice":1,"reason":"deep \\"work\\" {x}"} done')]);
    const d = await createRouter({ apiKey: "k", fetch: f }).route(input(), DEFAULT);
    expect(d.source).toBe("fallback");
    expect(d.candidate).toBe(C[1]);
    expect(d.reason).toBe('deep "work" {x}');
  });

  it("pick outside the offered options is rejected", async () => {
    const { f } = fake([() => ok('{"choice":3,"reason":"x"}'), () => ok('{"choice":-1,"reason":"x"}')]);
    const d = await createRouter({ apiKey: "k", fetch: f }).route(input(), DEFAULT);
    expect(d.source).toBe("agent_default");
    expect(["choice out of range", "invalid answer"]).toContain(d.skipped?.detail);
    expect(d.attempts.map((a) => a.outcome)).toEqual(["invalid", "invalid"]);
  });

  it("cost of an invalid answer is still counted", async () => {
    const { f } = fake([() => ok('{"choice":9,"reason":"x"}', 0.000002), () => ok('{"choice":9}', 0.000003)]);
    const d = await createRouter({ apiKey: "k", fetch: f }).route(input(), DEFAULT);
    expect(d.costMicrousd).toBe(5);
  });

  it("no key: skipped immediately, no network call", async () => {
    for (const apiKey of [null, "", "  "]) {
      const { f, calls } = fake([() => ok("{}")]);
      const d = await createRouter({ apiKey, fetch: f }).route(input(), DEFAULT);
      expect(d.source).toBe("agent_default");
      expect(d.skipped).toEqual({ code: "no_key", detail: "no key" });
      expect(d.costMicrousd).toBe(0);
      expect(calls).toHaveLength(0);
    }
  });

  it("manual override: no request, even with a key", async () => {
    const { f, calls } = fake([() => ok("{}")]);
    const r = createRouter({ apiKey: "k", fetch: f });
    const d = await r.route(input(), DEFAULT, { harness: "cursor", model: "auto" });
    expect(d.source).toBe("owner");
    expect(d.candidate).toBe(C[2]);
    expect(d.costMicrousd).toBe(0);
    const d2 = await createRouter({ apiKey: null }).route(input(), DEFAULT, { harness: "x", model: "y" });
    expect(d2.candidate).toMatchObject({ harness: "x", model: "y" });
    expect(calls).toHaveLength(0);
  });

  it("caps the prompt and sends only the allowed shape", async () => {
    const { f, calls } = fake([() => ok('{"choice":0,"reason":"r"}')]);
    const evil = { ...input({ prompt: "a".repeat(10_000) }), history: ["SECRET-HISTORY"], env: { TOKEN: "SECRET-ENV" } } as RouterInput;
    (evil.candidates[0] as Candidate & { apiKey?: string }).apiKey = "SECRET-CAND";
    await createRouter({ apiKey: "k", fetch: f }).route(evil, DEFAULT);
    const sent = JSON.stringify(calls[0]!.body);
    expect(sent).not.toContain("SECRET");
    const user = (calls[0]!.body.messages as { role: string; content: string }[])[1]!.content;
    expect(user.split("First message:\n")[1]!.length).toBe(PROMPT_CAP);
    expect(buildRouterMessage(input({ prompt: "a".repeat(5000) })).length).toBeLessThan(PROMPT_CAP + 600);
  });

  it("redact runs before capping; reason capped at 140", async () => {
    const { f, calls } = fake([() => ok(JSON.stringify({ choice: 0, reason: "x".repeat(400) }))]);
    const d = await createRouter({ apiKey: "k", fetch: f, redact: (t) => t.replace(/sk-\w+/g, "[redacted]") }).route(
      input({ prompt: "use sk-abc123 please" }),
      DEFAULT,
    );
    expect(JSON.stringify(calls[0]!.body)).not.toContain("sk-abc123");
    expect(d.reason.length).toBe(140);
  });

  it("empty candidates and malformed input are skipped, not thrown", async () => {
    const { f, calls } = fake([() => ok("{}")]);
    const r = createRouter({ apiKey: "k", fetch: f });
    expect((await r.route(input({ candidates: [] }), DEFAULT)).skipped?.code).toBe("no_candidates");
    expect((await r.route({ prompt: 1 } as unknown as RouterInput, DEFAULT)).skipped?.code).toBe("invalid_input");
    expect(calls).toHaveLength(0);
  });

  it("uses configured models and base URL", async () => {
    const { f, calls } = fake([() => ok('{"choice":0,"reason":"r"}')]);
    await createRouter({ apiKey: "k", fetch: f, primary: "a/b", fallback: "c/d", baseUrl: "http://local/v1/" }).route(input(), DEFAULT);
    expect(calls[0]!.url).toBe("http://local/v1/chat/completions");
    expect(calls[0]!.body.model).toBe("a/b");
  });
});

describe("helpers", () => {
  it("parseFirstJsonObject", () => {
    expect(parseFirstJsonObject('{"a":1}')).toEqual({ a: 1 });
    expect(parseFirstJsonObject('x {bad} y {"a":2}')).toEqual({ a: 2 });
    expect(parseFirstJsonObject("[1]")).toBeUndefined();
    expect(parseFirstJsonObject("none")).toBeUndefined();
  });
  it("routerConfigFromEnv reads only the object it is given", () => {
    expect(routerConfigFromEnv({})).toEqual({ apiKey: null });
    expect(
      routerConfigFromEnv({ POLVO_OPENROUTER_API_KEY: " k ", POLVO_ROUTER_MODEL: "m", POLVO_ROUTER_FALLBACK: "n" }),
    ).toEqual({ apiKey: "k", primary: "m", fallback: "n" });
  });
});

describe("assist", () => {
  it("no key: unavailable, no network call", async () => {
    const { f, calls } = fake([() => ok("{}")]);
    const a = createAssist({ apiKey: null, fetch: f });
    for (const r of [
      await a.draftInstructions({ role: "r", traits: [] }),
      await a.reviseInstructions({ instructions: "i", request: "shorter" }),
      await a.draftSkill({ name: "n", purpose: "p" }),
    ]) {
      expect(r).toMatchObject({ ok: false, reason: "unavailable" });
    }
    expect(calls).toHaveLength(0);
  });

  it("drafts, revises, and accounts cost", async () => {
    const { f, calls } = fake([() => ok('{"text":"You are Scout."}', 0.0004)]);
    const a = createAssist({ apiKey: "k", fetch: f });
    const d = await a.draftInstructions({ role: "Scout", traits: ["terse", "careful"], notes: "n" });
    expect(d).toMatchObject({ ok: true, text: "You are Scout.", costMicrousd: 400, modelUsed: "cloudflare/clef-flash" });
    const user = (calls[0]!.body.messages as { content: string }[])[1]!.content;
    expect(user).toContain("- terse");
    const r = await a.reviseInstructions({ instructions: "long text", request: "make it shorter" });
    expect(r.ok).toBe(true);
    const s = await a.draftSkill({ name: "Release", purpose: "ship" });
    expect(s.ok).toBe(true);
  });

  it("falls back, then reports failure with accumulated cost", async () => {
    const { f } = fake([hang, () => ok("garbage", 0.000001)]);
    const a = createAssist({ apiKey: "k", fetch: f, timeoutMs: 20 });
    const r = await a.draftInstructions({ role: "r", traits: [] });
    expect(r).toMatchObject({ ok: false, reason: "invalid_output", costMicrousd: 1 });
    const { f: f2 } = fake([hang]);
    const t = await createAssist({ apiKey: "k", fetch: f2, timeoutMs: 10 }).draftInstructions({ role: "r", traits: [] });
    expect(t).toMatchObject({ ok: false, reason: "timeout" });
  });

  it("caps long inputs and rejects empty ones", async () => {
    const { f, calls } = fake([() => ok('{"text":"x"}')]);
    const a = createAssist({ apiKey: "k", fetch: f });
    await a.reviseInstructions({ instructions: "z".repeat(50_000), request: "q" });
    const user = (calls[0]!.body.messages as { content: string }[])[1]!.content;
    expect(user.length).toBeLessThan(21_000);
    expect(await a.draftInstructions({ role: "", traits: [] })).toMatchObject({ ok: false, reason: "invalid_input" });
  });
});
