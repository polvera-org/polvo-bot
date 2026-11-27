// The streaming client against a local fake SSE server (node:http, real fetch). No test calls a
// model: each handler plays OpenRouter's side of one request.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { sleep } from "@polvo/base";
import { afterEach, describe, expect, it } from "vitest";

import { createStreamChat, type StreamChatRequest, type StreamEvent } from "../src/index.js";

const KEY = "sk-or-test-0123456789abcdef";

interface Seen {
  body: Record<string, unknown>;
  headers: IncomingMessage["headers"];
}
type Handler = (res: ServerResponse, seen: Seen) => unknown;

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

async function fakeOpenRouter(handlers: Handler[]) {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => (raw += c.toString()));
    req.on("end", () => {
      const s: Seen = { body: JSON.parse(raw) as Record<string, unknown>, headers: req.headers };
      seen.push(s);
      const h = handlers[Math.min(seen.length - 1, handlers.length - 1)]!;
      void Promise.resolve(h(res, s));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/api/v1`, seen };
}

const open = (res: ServerResponse) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(": OPENROUTER PROCESSING\n\n");
};
const data = (json: unknown) => `data: ${JSON.stringify(json)}\n\n`;
const text = (content: string) => data({ choices: [{ delta: { content } }] });
const usage = (cost: number, prompt = 10, completion = 3) =>
  data({ choices: [], usage: { prompt_tokens: prompt, completion_tokens: completion, cost } });

/** A whole reply: words, usage, [DONE]. */
const reply =
  (words: string[], cost = 0.000042): Handler =>
  async (res) => {
    open(res);
    for (const w of words) {
      res.write(text(w));
      await sleep(2);
    }
    res.write(usage(cost));
    res.end("data: [DONE]\n\n");
  };
/** Opens the stream and never says anything. */
const hang: Handler = (res) => open(res);

async function collect(it: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}
const req = (over: Partial<StreamChatRequest> = {}): StreamChatRequest => ({
  apiKey: KEY,
  model: "fast/primary",
  messages: [
    { role: "system", content: "Be brief." },
    { role: "user", content: "hello" },
  ],
  ...over,
});
const last = (events: StreamEvent[]) => events.at(-1)!;
const texts = (events: StreamEvent[]) =>
  events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("");

describe("createStreamChat", () => {
  it("streams text, then usage and done, with reasoning off and latency-first routing", async () => {
    const or = await fakeOpenRouter([reply(["Hi ", "there", "."])]);
    const events = await collect(
      createStreamChat({ baseUrl: or.baseUrl }).stream(
        req({ tools: [{ name: "show_page", description: "Show", parameters: { type: "object" } }] }),
      ),
    );
    expect(events.filter((e) => e.type === "text").map((e) => e.type === "text" && e.delta)).toEqual([
      "Hi ",
      "there",
      ".",
    ]);
    expect(events.find((e) => e.type === "usage")).toEqual({
      type: "usage",
      model: "fast/primary",
      inputTokens: 10,
      outputTokens: 3,
      costMicrousd: 42,
    });
    expect(last(events)).toEqual({
      type: "done",
      model: "fast/primary",
      text: "Hi there.",
      toolCalls: [],
      costMicrousd: 42,
      usageKnown: true,
      attempts: [{ model: "fast/primary", outcome: "ok" }],
    });
    const sent = or.seen[0]!;
    expect(sent.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sent.body).toMatchObject({
      model: "fast/primary",
      stream: true,
      reasoning: { effort: "none" },
      provider: { sort: "latency" },
      usage: { include: true },
      tools: [{ type: "function", function: { name: "show_page", description: "Show", parameters: { type: "object" } } }],
    });
  });

  it("sends no reasoning setting when reasoning is on, and no tools when there are none", async () => {
    const or = await fakeOpenRouter([reply(["ok"])]);
    await collect(createStreamChat({ baseUrl: or.baseUrl }).stream(req({ reasoning: true })));
    expect(or.seen[0]!.body).not.toHaveProperty("reasoning");
    expect(or.seen[0]!.body).not.toHaveProperty("tools");
  });

  it("puts tool calls together from pieces split across chunks and mid-line", async () => {
    const or = await fakeOpenRouter([
      async (res) => {
        open(res);
        const parts = [
          text("Putting that on your screen."),
          data({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_a", function: { name: "show_", arguments: "" } }] } }] }),
          data({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "page", arguments: '{"title":' } }] } }] }),
          data({ choices: [{ delta: { tool_calls: [{ index: 1, id: "call_b", function: { name: "ask_agent" } }] } }] }),
          data({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"A page"}' } }] } }] }),
          data({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
          usage(0.00001),
          "data: [DONE]\n\n",
        ].join("");
        // cut the stream at awkward places, including inside a line
        for (let i = 0; i < parts.length; i += 37) {
          res.write(parts.slice(i, i + 37));
          await sleep(1);
        }
        res.end();
      },
    ]);
    const events = await collect(createStreamChat({ baseUrl: or.baseUrl }).stream(req()));
    const calls = events.filter((e) => e.type === "tool_call");
    expect(calls).toEqual([
      { type: "tool_call", call: { id: "call_a", name: "show_page", arguments: '{"title":"A page"}' } },
      { type: "tool_call", call: { id: "call_b", name: "ask_agent", arguments: "{}" } },
    ]);
    const done = last(events);
    expect(done.type).toBe("done");
    expect(done.type === "done" && done.text).toBe("Putting that on your screen.");
    expect(done.type === "done" && done.toolCalls).toHaveLength(2);
    expect(done.type === "done" && done.costMicrousd).toBe(10);
  });

  it("tries the fallback model when the primary fails before it says anything; both costs count", async () => {
    const or = await fakeOpenRouter([
      (res) => res.writeHead(502).end("upstream down"),
      reply(["from ", "fallback"], 0.000007),
    ]);
    const events = await collect(
      createStreamChat({ baseUrl: or.baseUrl }).stream(req({ fallbackModel: "fast/fallback" })),
    );
    expect(or.seen.map((s) => s.body.model)).toEqual(["fast/primary", "fast/fallback"]);
    expect(texts(events)).toBe("from fallback");
    expect(last(events)).toMatchObject({
      type: "done",
      model: "fast/fallback",
      costMicrousd: 7,
      attempts: [
        { model: "fast/primary", outcome: "http" },
        { model: "fast/fallback", outcome: "ok" },
      ],
    });
  });

  it("drops a primary that says nothing within the first-token limit and asks the fallback", async () => {
    const or = await fakeOpenRouter([hang, reply(["late but here"])]);
    const events = await collect(
      createStreamChat({ baseUrl: or.baseUrl, firstTokenTimeoutMs: 60 }).stream(
        req({ fallbackModel: "fast/fallback" }),
      ),
    );
    expect(last(events)).toMatchObject({
      type: "done",
      model: "fast/fallback",
      attempts: [
        { model: "fast/primary", outcome: "timeout" },
        { model: "fast/fallback", outcome: "ok" },
      ],
    });
  });

  it("does not retry once the primary has spoken; a provider error mid-stream ends the turn", async () => {
    const or = await fakeOpenRouter([
      (res) => {
        open(res);
        res.write(text("Half a "));
        res.end(data({ error: { message: "provider overloaded" } }));
      },
      reply(["never"]),
    ]);
    const events = await collect(
      createStreamChat({ baseUrl: or.baseUrl }).stream(req({ fallbackModel: "fast/fallback" })),
    );
    expect(or.seen).toHaveLength(1);
    expect(texts(events)).toBe("Half a ");
    expect(last(events)).toMatchObject({ type: "error", code: "provider", detail: "provider overloaded" });
  });

  it("ends with timeout when the whole turn runs past its limit", async () => {
    const or = await fakeOpenRouter([
      async (res) => {
        open(res);
        res.write(text("Let me"));
        await sleep(1000);
        res.end();
      },
    ]);
    const t0 = Date.now();
    const events = await collect(
      createStreamChat({ baseUrl: or.baseUrl, timeoutMs: 80 }).stream(req({ fallbackModel: "fast/fallback" })),
    );
    expect(Date.now() - t0).toBeLessThan(900);
    expect(or.seen).toHaveLength(1);
    expect(last(events)).toMatchObject({
      type: "error",
      code: "timeout",
      attempts: [{ model: "fast/primary", outcome: "timeout" }],
    });
  });

  it("stops at once when the caller aborts, without trying the fallback", async () => {
    const or = await fakeOpenRouter([
      (res) => {
        open(res);
        res.write(text("Sure, "));
      },
      reply(["never"]),
    ]);
    const stop = new AbortController();
    const events: StreamEvent[] = [];
    for await (const e of createStreamChat({ baseUrl: or.baseUrl }).stream(
      req({ fallbackModel: "fast/fallback", signal: stop.signal }),
    )) {
      events.push(e);
      if (e.type === "text") stop.abort();
    }
    expect(or.seen).toHaveLength(1);
    expect(last(events)).toMatchObject({
      type: "error",
      code: "aborted",
      costMicrousd: 0,
      usageKnown: false,
      attempts: [{ model: "fast/primary", outcome: "aborted" }],
    });
  });

  it("stops the request when the consumer leaves early", async () => {
    let closed = false;
    const or = await fakeOpenRouter([
      (res) => {
        open(res);
        res.write(text("one "));
        res.on("close", () => (closed = true));
      },
    ]);
    for await (const e of createStreamChat({ baseUrl: or.baseUrl }).stream(req())) {
      if (e.type === "text") break;
    }
    for (let i = 0; i < 50 && !closed; i++) await sleep(10);
    expect(closed).toBe(true);
  });

  it("an already aborted signal makes no request", async () => {
    const or = await fakeOpenRouter([reply(["x"])]);
    const stop = new AbortController();
    stop.abort();
    const events = await collect(createStreamChat({ baseUrl: or.baseUrl }).stream(req({ signal: stop.signal })));
    expect(events).toHaveLength(1);
    expect(last(events)).toMatchObject({ type: "error", code: "aborted" });
    expect(or.seen).toHaveLength(0);
  });

  it("no key: one no_key error and no request", async () => {
    const or = await fakeOpenRouter([reply(["x"])]);
    for (const apiKey of [null, "", "   "]) {
      const events = await collect(createStreamChat({ baseUrl: or.baseUrl }).stream(req({ apiKey })));
      expect(events).toEqual([
        expect.objectContaining({ type: "error", code: "no_key", costMicrousd: 0 }),
      ]);
    }
    expect(or.seen).toHaveLength(0);
  });

  it("an empty answer is a failure the fallback can fix", async () => {
    const or = await fakeOpenRouter([
      (res) => {
        open(res);
        res.end("data: [DONE]\n\n");
      },
      reply(["filled in"]),
    ]);
    const events = await collect(
      createStreamChat({ baseUrl: or.baseUrl }).stream(req({ fallbackModel: "fast/fallback" })),
    );
    expect(last(events)).toMatchObject({
      type: "done",
      attempts: [
        { model: "fast/primary", outcome: "empty" },
        { model: "fast/fallback", outcome: "ok" },
      ],
    });
  });

  it("switches reasoning off the second way when the first is refused, and remembers it", async () => {
    const or = await fakeOpenRouter([
      (res) => res.writeHead(400).end('{"error":{"message":"reasoning effort none is not supported"}}'),
      reply(["one"]),
      reply(["two"]),
    ]);
    const client = createStreamChat({ baseUrl: or.baseUrl });
    expect(texts(await collect(client.stream(req())))).toBe("one");
    expect(texts(await collect(client.stream(req())))).toBe("two");
    expect(or.seen.map((s) => s.body.reasoning)).toEqual([
      { effort: "none" },
      { enabled: false },
      { enabled: false },
    ]);
  });

  it("never puts the key in an event, even when the provider echoes it", async () => {
    const or = await fakeOpenRouter([
      (res) => res.writeHead(401).end(`invalid key ${KEY}`),
      (res) => {
        open(res);
        res.end(data({ error: { message: `bad auth Bearer ${KEY}` } }));
      },
    ]);
    const events = await collect(
      createStreamChat({ baseUrl: or.baseUrl }).stream(req({ fallbackModel: "fast/fallback" })),
    );
    expect(last(events)).toMatchObject({ type: "error", code: "provider" });
    expect(JSON.stringify(events)).not.toContain(KEY);
    expect(JSON.stringify(events)).toContain("[redacted]");
  });

  it("passes every outgoing text through the redactor", async () => {
    const or = await fakeOpenRouter([reply(["ok"])]);
    const redact = (t: string) => t.replaceAll("hunter2", "[redacted]");
    await collect(
      createStreamChat({ baseUrl: or.baseUrl, redact }).stream(
        req({
          messages: [
            { role: "user", content: "my password is hunter2" },
            {
              role: "assistant",
              content: null,
              toolCalls: [{ id: "c1", name: "note", arguments: '{"text":"hunter2"}' }],
            },
            { role: "tool", toolCallId: "c1", content: "saved hunter2" },
          ],
        }),
      ),
    );
    const body = JSON.stringify(or.seen[0]!.body);
    expect(body).not.toContain("hunter2");
    expect(or.seen[0]!.body.messages).toEqual([
      { role: "user", content: "my password is [redacted]" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "c1", type: "function", function: { name: "note", arguments: '{"text":"[redacted]"}' } }],
      },
      { role: "tool", tool_call_id: "c1", content: "saved [redacted]" },
    ]);
  });
});
