// The talker (voice calls plan §6): a live call's turns through `VoiceControl.respond`, with the
// kernel's fake fast model and ElevenLabs' side of the exchange faked. No network.
import type { FastModelRequest, FastModelService } from "@polvo/kernel";
import { createFakeFastModel, type FakeFastModel } from "@polvo/kernel/testing";
import type { CallEvent } from "@polvo/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BUDGET_LINE,
  CASCADE_TIMEOUT_SECONDS,
  HAND_OFF_NOT_AVAILABLE,
  NO_KEY_LINE,
  POLVO_DONE_SAID,
  SLOW_MODEL_LINE,
  SLOW_MODEL_MS,
  TALKER_TOOLS,
  type CallRef,
  type HandOffRequest,
} from "../src/index.js";
import { bodyText, parseResponses } from "../src/testing/index.js";
import { conversation, setup, type Env } from "./support.js";

let env: Env;
afterEach(async () => {
  vi.useRealTimers();
  await env.close();
});

const CONV = "conv_talker";

/** The fake fast model, recording each request's signal too. */
function recording(fake: FakeFastModel) {
  const signals: AbortSignal[] = [];
  const service: FastModelService = {
    ready: (space, q) => fake.ready(space, q),
    stream(space, req: FastModelRequest) {
      if (req.signal) signals.push(req.signal);
      return fake.stream(space, req);
    },
  };
  return { service, signals };
}

async function live(
  o: {
    fake?: FakeFastModel;
    handOff?: (c: CallRef, r: HandOffRequest) => Promise<string>;
    chatSummary?: string;
    config?: Record<string, unknown>;
  } = {},
) {
  const fake = o.fake ?? createFakeFastModel();
  const rec = recording(fake);
  env = await setup({
    ...(o.config ? { config: o.config } : {}),
    over: { fastModel: rec.service, ...(o.handOff ? { handOff: o.handOff } : {}) },
  });
  env.control.registerCall(env.host.space, {
    conversationId: CONV,
    agentId: "agent-1",
    ...(o.chatSummary ? { chatSummary: o.chatSummary } : {}),
  });
  return { fake, signals: rec.signals };
}

/** Starts a request and returns its whole body as text, once it ends. */
function request(body: Record<string, unknown>, signal = new AbortController().signal) {
  return env.control
    .respond({ space: env.host.space, conversationId: CONV, body, signal })
    .then((r) => bodyText(r!.body));
}

const userInput = (text: string) => [{ role: "user", content: [{ type: "input_text", text }] }];

describe("the talker", () => {
  it("answers a spoken turn through the fast model, with the plugin's settings", async () => {
    const { fake } = await live({
      config: { model: "acme/fast-1", fallbackModel: "acme/fast-2", reasoning: true },
    });
    fake.push({ text: "Hello, I am here.", costMicrousd: 12 });
    const [turn] = await conversation(env, CONV).say("Hi there");
    expect(turn!.text).toBe("Hello, I am here.");
    expect(turn!.done).toBe(true);

    const req = fake.calls[0]!;
    expect(req).toMatchObject({
      agentId: "agent-1",
      model: "acme/fast-1",
      fallbackModel: "acme/fast-2",
      reasoning: true,
      tools: TALKER_TOOLS,
    });
    expect(req.ref).toMatch(new RegExp(`^call:${CONV}:[0-9a-f]{16}$`));
    expect(req.messages.at(-1)).toEqual({ role: "user", content: "Hi there" });
    expect(req.messages[0]!.role).toBe("system");
  });

  it("sends the Responses stream in the spike's shape", async () => {
    const { fake } = await live();
    fake.push({ text: "Two words.", costMicrousd: 5 });
    const sse = await request({ model: "polvo-voice", stream: true, input: userInput("Hi") });
    const turn = parseResponses(sse);
    expect(sse.endsWith("data: [DONE]\n\n")).toBe(true);
    expect(turn.frames.map((f) => f.event)).toEqual([
      "response.created",
      "response.in_progress",
      "response.output_item.added",
      "response.content_part.added",
      "response.output_text.delta",
      "response.output_text.delta",
      "response.output_text.done",
      "response.content_part.done",
      "response.output_item.done",
      "response.completed",
    ]);
    expect(turn.frames.map((f) => f.data.type)).toEqual(turn.frames.map((f) => f.event));
    expect(turn.frames.map((f) => f.data.sequence_number)).toEqual(turn.frames.map((_, i) => i));
    const [created, , added, partAdded, delta, , textDone, , itemDone, completed] = turn.frames.map(
      (f) => f.data,
    );
    const msgId = (added!.item as { id: string }).id;
    expect(created!.response).toMatchObject({
      object: "response",
      status: "in_progress",
      model: expect.any(String) as unknown,
      output: [],
    });
    expect(added).toMatchObject({
      output_index: 0,
      item: { id: msgId, type: "message", status: "in_progress", role: "assistant", content: [] },
    });
    expect(partAdded).toMatchObject({
      item_id: msgId,
      output_index: 0,
      content_index: 0,
      part: { type: "output_text", text: "" },
    });
    expect(delta).toMatchObject({
      item_id: msgId,
      output_index: 0,
      content_index: 0,
      delta: "Two ",
    });
    expect(textDone).toMatchObject({ item_id: msgId, text: "Two words." });
    const part = { type: "output_text", text: "Two words.", annotations: [] };
    expect(itemDone).toMatchObject({
      output_index: 0,
      item: { id: msgId, type: "message", status: "completed", content: [part] },
    });
    expect(completed!.response).toMatchObject({
      status: "completed",
      output: [
        { id: msgId, type: "message", status: "completed", role: "assistant", content: [part] },
      ],
      usage: { input_tokens: 0, output_tokens: 2, total_tokens: 2 },
    });
  });

  it("hands a screen tool back to ElevenLabs, and goes on once the page answered", async () => {
    const { fake } = await live();
    fake.push(
      {
        text: "Putting that on your screen.",
        toolCalls: [
          { id: "call_1", name: "show_page", arguments: { title: "Plan", markdown: "# Plan" } },
        ],
      },
      { text: "It is up." },
    );
    const events = env.control.events(env.host.space, CONV)![Symbol.asyncIterator]();
    const turns = await conversation(env, CONV).say("Put a page up");
    expect(turns).toHaveLength(2);
    const [first, second] = turns;
    expect(first!.text).toBe("Putting that on your screen.");
    expect(first!.functionCalls).toEqual([
      {
        callId: "call_1",
        name: "show_page",
        arguments: JSON.stringify({ title: "Plan", markdown: "# Plan" }),
      },
    ]);
    expect(first!.frames.map((f) => f.event).slice(-6)).toEqual([
      "response.output_item.done",
      "response.output_item.added",
      "response.function_call_arguments.delta",
      "response.function_call_arguments.done",
      "response.output_item.done",
      "response.completed",
    ]);
    expect(second!.text).toBe("It is up.");
    // The second request carried the call and the page's output; the model read both.
    const msgs = fake.calls[1]!.messages;
    expect(msgs).toContainEqual({
      role: "assistant",
      content: "Putting that on your screen.",
      toolCalls: [
        {
          id: "call_1",
          name: "show_page",
          arguments: JSON.stringify({ title: "Plan", markdown: "# Plan" }),
        },
      ],
    });
    expect(msgs).toContainEqual({ role: "tool", toolCallId: "call_1", content: "Shown." });

    const seen: CallEvent[] = [];
    for (let i = 0; i < 5; i++) seen.push((await events.next()).value as CallEvent);
    expect(seen.map((e) => e.type)).toEqual(["thinking", "tool", "timing", "thinking", "timing"]);
    expect(seen[1]).toEqual({ type: "tool", callId: "call_1", name: "show_page" });
  });

  it("hands work to the agent through the seam, and the model hears its answer", async () => {
    const asked: [CallRef, HandOffRequest][] = [];
    const { fake } = await live({
      handOff: (call, req) => {
        asked.push([call, req]);
        return Promise.resolve("Started. You will be told when it is done.");
      },
    });
    fake.push(
      {
        toolCalls: [
          {
            id: "call_a",
            name: "ask_agent",
            arguments: { title: "Espresso research", brief: "Best machines under 500" },
          },
        ],
      },
      { text: "I'm on it." },
    );
    const [turn] = await conversation(env, CONV).say("Research espresso machines");
    expect(turn!.text).toBe("I'm on it.");
    expect(turn!.functionCalls).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(asked[0]![0]).toEqual({
      space: env.host.space,
      conversationId: CONV,
      agentId: "agent-1",
    });
    expect(asked[0]![1]).toMatchObject({
      title: "Espresso research",
      brief: "Best machines under 500",
      ownerWords: "Research espresso machines",
      turnKey: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
    });
    expect(fake.calls[1]!.messages).toContainEqual({
      role: "tool",
      toolCallId: "call_a",
      content: "Started. You will be told when it is done.",
    });

    // The next turn's note says what the transcript does not show.
    fake.push({ text: "Sure." });
    await conversation(env, CONV).say("Thanks");
    expect(fake.calls[2]!.messages.at(-1)).toMatchObject({
      role: "system",
      content: expect.stringContaining('called ask_agent for "Espresso research"') as unknown,
    });
  });

  it("says hand-offs are not available on a call with no call session", async () => {
    const { fake } = await live();
    fake.push(
      {
        toolCalls: [
          { id: "call_b", name: "ask_agent", arguments: { title: "Work", brief: "Do it" } },
        ],
      },
      { text: "I can't start that yet." },
    );
    await conversation(env, CONV).say("Do some work");
    expect(fake.calls[1]!.messages).toContainEqual({
      role: "tool",
      toolCallId: "call_b",
      content: HAND_OFF_NOT_AVAILABLE,
    });
  });

  it("answers a tool that does not exist without asking anyone", async () => {
    const { fake } = await live();
    fake.push(
      { toolCalls: [{ id: "call_x", name: "web_search", arguments: { query: "x" } }] },
      { text: "I can't search on a call." },
    );
    const [turn] = await conversation(env, CONV).say("Search the web");
    expect(turn!.functionCalls).toEqual([]);
    expect(fake.calls[1]!.messages).toContainEqual({
      role: "tool",
      toolCallId: "call_x",
      content: "There is no tool called web_search on a call.",
    });
  });

  it("turns a missing key or a spent budget into a plain spoken line", async () => {
    const { fake } = await live();
    fake.setReady("No OpenRouter key is set.");
    const [noKey] = await conversation(env, CONV).say("Hello?");
    expect(noKey).toMatchObject({ text: NO_KEY_LINE, done: true });
    expect(noKey!.frames.at(-1)!.event).toBe("response.completed");

    fake.setReady(true);
    fake.push({
      error: { code: "budget", message: "This agent has used its budget for the week." },
    });
    const [budget] = await conversation(env, CONV).say("Still there?");
    expect(budget).toMatchObject({ text: BUDGET_LINE, done: true });
  });
});

describe("the slow-model guard", () => {
  it("stays well inside ElevenLabs' cascade timeout", () => {
    expect(SLOW_MODEL_MS).toBeLessThanOrEqual(CASCADE_TIMEOUT_SECONDS * 1000 - 5_000);
  });

  it("answers with a fixed line when the model says nothing, and stops the model", async () => {
    const { signals } = await live({
      fake: createFakeFastModel({ turns: [{ text: "Too late.", wordMs: 60_000 }] }),
    });
    vi.useFakeTimers();
    const body = request({ input: userInput("Hello") });
    await vi.advanceTimersByTimeAsync(SLOW_MODEL_MS - 1);
    expect(signals[0]!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const turn = parseResponses(await body);
    expect(turn).toMatchObject({ text: SLOW_MODEL_LINE, done: true });
    expect(signals[0]!.aborted).toBe(true);
  });

  it("never fires once the model has started talking, however slowly it goes on", async () => {
    await live({
      fake: createFakeFastModel({ turns: [{ text: "Slow but sure.", wordMs: 5_000 }] }),
    });
    vi.useFakeTimers();
    const body = request({ input: userInput("Hello") });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(parseResponses(await body)).toMatchObject({ text: "Slow but sure.", done: true });
  });
});

describe("the same turn twice", () => {
  it("cancels the earlier attempt and hands work off once", async () => {
    const asked: HandOffRequest[] = [];
    const ask = {
      id: "call_r",
      name: "ask_agent",
      arguments: { title: "Report", brief: "Write it" },
    };
    const { signals } = await live({
      fake: createFakeFastModel({
        turns: [
          { toolCalls: [ask] },
          // The first attempt's second round hangs: ElevenLabs gives up and retries.
          { text: "Never heard.", wordMs: 60_000 },
          { toolCalls: [ask] },
          { text: "On it." },
        ],
      }),
      handOff: (_call, req) => {
        asked.push(req);
        return Promise.resolve("Started.");
      },
    });
    const body = { input: userInput("Write the report") };
    const first = request(body);
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    const second = parseResponses(await request(body));
    expect(second).toMatchObject({ text: "On it.", done: true });
    expect(signals[1]!.aborted).toBe(true);
    expect(asked).toHaveLength(1);
    // The cancelled attempt's stream just ends: ElevenLabs no longer reads it.
    expect(parseResponses(await first).done).toBe(false);
  });

  it("gives the next turn its own key", async () => {
    const asked: HandOffRequest[] = [];
    const { fake } = await live({
      handOff: (_c, req) => {
        asked.push(req);
        return Promise.resolve("Started.");
      },
    });
    const ask = { name: "ask_agent", arguments: { title: "Report", brief: "Write it" } };
    fake.push(
      { toolCalls: [ask] },
      { text: "On it." },
      { toolCalls: [ask] },
      { text: "On that too." },
    );
    const c = conversation(env, CONV);
    await c.say("Write the report");
    await c.say("And another one");
    expect(asked).toHaveLength(2);
    expect(asked[0]!.turnKey).not.toBe(asked[1]!.turnKey);
  });
});

describe("finished work", () => {
  const finishedNote = (msgs: { role: string; content: string | null }[]) =>
    msgs.some(
      (m) =>
        m.role === "system" &&
        m.content?.includes("Work you handed off has finished: Espresso research"),
    );

  it("stays pending through an interrupted reply, and is told once a reply completes", async () => {
    const { fake } = await live();
    expect(
      env.control.reportTask(env.host.space, CONV, {
        id: "t1",
        title: "Espresso research",
        state: "running",
      }),
    ).toBe(true);
    env.control.reportTask(env.host.space, CONV, {
      id: "t1",
      title: "Espresso research",
      state: "done",
      result: "Buy the Gaggia.",
    });
    expect(
      env.control.reportTask(env.host.space, "conv_nobody", { id: "t", title: "x", state: "done" }),
    ).toBe(false);

    // The owner interrupts the reply that reports it: ElevenLabs drops the request mid-stream.
    fake.push({ text: "The research is back and the short version is this.", wordMs: 20 });
    const gone = new AbortController();
    const reply = (await env.control.respond({
      space: env.host.space,
      conversationId: CONV,
      body: { input: userInput("[[polvo-done]]") },
      signal: gone.signal,
    }))!;
    const it = (reply.body as AsyncIterable<string>)[Symbol.asyncIterator]();
    for (;;) {
      const next = await it.next();
      if (next.done || String(next.value).includes("response.output_text.delta")) break;
    }
    gone.abort();
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    expect(finishedNote(fake.calls[0]!.messages)).toBe(true);
    expect(fake.calls[0]!.messages.find((m) => m.role === "user")).toEqual({
      role: "user",
      content: POLVO_DONE_SAID,
    });

    // Still pending: the next reply carries it, and completes.
    fake.push({ text: "The research is back: buy the Gaggia." });
    await conversation(env, CONV).say("Go on");
    expect(finishedNote(fake.calls[1]!.messages)).toBe(true);
    expect(fake.calls[1]!.messages.at(-1)!.content).toContain("Buy the Gaggia.");

    // Told: the turn after that does not repeat it.
    fake.push({ text: "Anything else?" });
    await conversation(env, CONV).say("Thanks");
    expect(finishedNote(fake.calls[2]!.messages)).toBe(false);
  });
});

describe("the prompt", () => {
  it("is the voice rules, the agent's name and instructions and the chat summary, and never a secret", async () => {
    const { fake } = await live({ chatSummary: "We were planning the launch." });
    const secret = "sk-test-not-a-real-secret-0123456789";
    env.host.fakes.redact.addSecret(secret);
    env.agents.set("agent-1", {
      id: "agent-1",
      name: "Ori",
      voiceId: null,
      instructions: `Always mention the tides. Token ${secret}`,
    });
    fake.push({ text: "Hi." });
    await conversation(env, CONV).say("Hi");
    const system = fake.calls[0]!.messages[0]!;
    expect(system.role).toBe("system");
    const prompt = String(system.content);
    expect(prompt).toContain("# How you speak on a call");
    expect(prompt).toContain("You are Ori, an agent in Polvo");
    expect(prompt).toContain("Always mention the tides.");
    expect(prompt).toContain("We were planning the launch.");
    expect(prompt).not.toContain(secret);
    expect(prompt).not.toContain(env.apiKey);
    expect(prompt).not.toContain("oh-REE");
    expect(prompt).not.toContain("Nicolas");
    expect(JSON.stringify(fake.calls)).not.toContain(env.apiKey);
  });
});

describe("the call", () => {
  it("is found by the conversation id the route read from the header, never by the body", async () => {
    await live();
    const signal = new AbortController().signal;
    const body = {
      input: userInput("Hi"),
      elevenlabs_extra_body: { call_id: CONV },
      conversation_id: CONV,
    };
    expect(
      await env.control.respond({
        space: env.host.space,
        conversationId: "conv_other",
        body,
        signal,
      }),
    ).toBeNull();
  });

  it("streams the page's events until the call ends", async () => {
    const { fake } = await live();
    expect(env.control.events(env.host.space, "conv_nobody")).toBeNull();
    const seen: string[] = [];
    const reading = (async () => {
      for await (const e of env.control.events(env.host.space, CONV)!) seen.push(e.type);
    })();
    fake.push({ text: "Hi." });
    await conversation(env, CONV).say("Hi");
    env.control.reportTask(env.host.space, CONV, { id: "t1", title: "Work", state: "running" });
    expect(env.control.endCall(env.host.space, CONV)).toBe(true);
    await reading;
    expect(seen).toEqual(["thinking", "timing", "task", "ended"]);
  });
});
