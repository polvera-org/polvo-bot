// The fake fast model plays scripted turns the way the host's stream sends them, so a talker can be
// tested with no network: words, then tool calls, usage and done; errors and aborts end the same way.
import { describe, expect, it } from "vitest";

import type { FastModelEvent, FastModelRequest } from "../src/index.js";
import { FAKE_FAST_MODEL_REPLY, createFakeFastModel, testSpace } from "../src/testing/index.js";

const space = testSpace();
const req = (over: Partial<FastModelRequest> = {}): FastModelRequest => ({
  agentId: "agent-1",
  model: "fast/model",
  reasoning: false,
  messages: [{ role: "user", content: "hello" }],
  ...over,
});

async function collect(it: AsyncIterable<FastModelEvent>): Promise<FastModelEvent[]> {
  const out: FastModelEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe("createFakeFastModel", () => {
  it("answers with a plain line, word by word, by default", async () => {
    const fake = createFakeFastModel();
    const events = await collect(fake.stream(space, req()));
    const words = events.flatMap((e) => (e.type === "text" ? [e.delta] : []));
    expect(words.length).toBeGreaterThan(1);
    expect(words.join("")).toBe(FAKE_FAST_MODEL_REPLY);
    expect(events.at(-1)).toMatchObject({ type: "done", text: FAKE_FAST_MODEL_REPLY, toolCalls: [] });
  });

  it("plays queued turns first, then asks reply; tool calls come whole, after the text", async () => {
    const fake = createFakeFastModel({
      turns: [
        {
          text: "Putting that on your screen.",
          toolCalls: [{ name: "show_page", arguments: { title: "A page" } }],
          costMicrousd: 12,
        },
      ],
      reply: (r) => ({ text: `You said ${r.messages.length} thing.` }),
    });
    const first = await collect(fake.stream(space, req({ tools: [{ name: "show_page", description: "", parameters: {} }] })));
    expect(first.map((e) => e.type)).toEqual([...Array<string>(5).fill("text"), "usage", "tool_call", "done"]);
    expect(first.at(-1)).toMatchObject({
      type: "done",
      costMicrousd: 12,
      toolCalls: [{ name: "show_page", arguments: '{"title":"A page"}' }],
    });
    const second = await collect(fake.stream(space, req()));
    expect(second.at(-1)).toMatchObject({ type: "done", text: "You said 1 thing." });
    expect(fake.calls.map((c) => c.agentId)).toEqual(["agent-1", "agent-1"]);
    expect(fake.calls[0]).toMatchObject({ spaceId: space.id, model: "fast/model" });
  });

  it("ends with the scripted error, after any text", async () => {
    const fake = createFakeFastModel();
    fake.push({ text: "Half a", error: { code: "provider" } });
    const events = await collect(fake.stream(space, req()));
    expect(events.at(-1)).toMatchObject({ type: "error", code: "provider" });
    expect(events.filter((e) => e.type === "text")).toHaveLength(2);
  });

  it("stops with aborted when the signal fires", async () => {
    const fake = createFakeFastModel({ wordMs: 5 });
    const stop = new AbortController();
    const events: FastModelEvent[] = [];
    for await (const e of fake.stream(space, req({ signal: stop.signal }))) {
      events.push(e);
      if (e.type === "text") stop.abort();
    }
    expect(events.filter((e) => e.type === "text")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "error", code: "aborted" });
  });

  it("reports no key through ready and the stream once switched off", async () => {
    const fake = createFakeFastModel();
    await expect(fake.ready(space, {})).resolves.toEqual({ ok: true });
    fake.setReady("No OpenRouter key is set.");
    await expect(fake.ready(space, { agentId: "a" })).resolves.toEqual({
      ok: false,
      code: "no_key",
      message: "No OpenRouter key is set.",
    });
    expect(await collect(fake.stream(space, req()))).toEqual([
      expect.objectContaining({ type: "error", code: "no_key" }),
    ]);
  });
});
