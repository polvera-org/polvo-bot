// `ElevenLabsControl` beyond the agents: the conversation token, voices, speech-to-text, live calls
// and the voice route's side (`reached`, `respond`).
import { VoiceControl, type VoiceReply } from "@polvo/kernel";
import { FAKE_FAST_MODEL_REPLY, createFakeFastModel } from "@polvo/kernel/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { STT_MODEL, VOICE_PAGES, isElevenLabsError } from "../src/index.js";
import { bodyText } from "../src/testing/index.js";
import { setup, type Env } from "./support.js";

let env: Env;
afterEach(() => env.close());

const textOf = (reply: VoiceReply) => bodyText(reply.body);

describe("ElevenLabsControl", () => {
  it("is the kernel's VoiceControl too", async () => {
    env = await setup();
    expect(env.host.kernel.services.get(VoiceControl)).toBe(env.control);
  });

  it("asks for a conversation token for the agent's own ElevenLabs agent, making it first", async () => {
    env = await setup();
    await env.action("setUp");
    const t = await env.control.conversationToken(env.host.space, "agent-2");
    const handed = env.fake.tokens.at(-1)!;
    expect(t).toEqual({ token: handed.token, conversationId: handed.conversationId, elevenAgentId: handed.agentId });
    expect(env.data().agents).toMatchObject({ "agent-2": { elevenAgentId: handed.agentId } });
    expect(env.fake.calls("GET", "/v1/convai/conversation/token")[0]!.query).toEqual({ agent_id: handed.agentId });
  });

  it("refuses the token, asking ElevenLabs nothing, when no fast-model key this agent may use is found", async () => {
    const said = "The OpenRouter key under Keys & logins is not granted to this agent.";
    const fastModel = { ...createFakeFastModel(), ready: () => Promise.resolve({ ok: false as const, code: "no_key" as const, message: said }) };
    env = await setup({ over: { fastModel } });
    await env.action("setUp");
    const err: unknown = await env.control.conversationToken(env.host.space, "agent-2").catch((e: unknown) => e);
    expect(isElevenLabsError(err, "no_fast_model_key")).toBe(true);
    expect((err as Error).message).toBe(said);
    expect(env.fake.tokens).toEqual([]);
  });

  it("lists the account's voices, page by page, up to its limit", async () => {
    env = await setup();
    env.fake.voices = Array.from({ length: 150 }, (_, i) => ({ voice_id: `v${i}`, name: `Voice ${i}` }));
    const all = await env.control.voices(env.host.space);
    expect(all.items).toHaveLength(150);
    expect(all.truncated).toBe(false);
    expect(all.items[0]).toEqual({ voiceId: "v0", name: "Voice 0", category: null, previewUrl: null });
    expect(env.fake.calls("GET", "/v2/voices").map((r) => r.query.page_size)).toEqual(["100", "100"]);

    env.fake.voices = Array.from({ length: VOICE_PAGES * 100 + 1 }, (_, i) => ({ voice_id: `v${i}`, name: `V${i}` }));
    const capped = await env.control.voices(env.host.space);
    expect(capped.items).toHaveLength(VOICE_PAGES * 100);
    expect(capped.truncated).toBe(true);
  });

  it("transcribes a recording", async () => {
    env = await setup();
    env.fake.transcript = "put a page up";
    const r = await env.control.transcribe(env.host.space, new Uint8Array([1, 2, 3, 4]), "audio/webm");
    expect(r).toEqual({ text: "put a page up" });
    expect(env.fake.calls("POST", "/v1/speech-to-text")[0]!.body).toEqual({
      model_id: STT_MODEL,
      file: { type: "audio/webm", size: 4 },
    });
  });

  it("answers only for a live call in the same space, by its conversation id", async () => {
    env = await setup({ over: { fastModel: createFakeFastModel() } });
    const other = await env.host.openSpace();
    const signal = new AbortController().signal;
    const ask = (space = env.host.space, conversationId = "conv_1") =>
      env.control.respond({ space, conversationId, body: {}, signal });

    expect(await ask()).toBeNull();
    const live = env.control.registerCall(env.host.space, { conversationId: "conv_1", agentId: "agent-1" });
    expect(live).toMatchObject({ conversationId: "conv_1", agentId: "agent-1", memory: null, team: [], chat: null });
    expect(live).not.toHaveProperty("chatSummary");
    const chat = { summary: "We planned Porto.", lines: [{ who: "owner" as const, text: "Book the train." }] };
    expect(
      env.control.registerCall(env.host.space, { conversationId: "conv_chat", agentId: "agent-1", chat }).chat,
    ).toEqual(chat);
    expect(env.control.liveCall(env.host.space, "conv_chat")!.chat).toEqual(chat);
    env.control.endCall(env.host.space, "conv_chat");
    expect(env.control.liveCall(env.host.space, "conv_1")).toEqual(live);
    const reply = (await ask())!;
    expect(reply.contentType).toBe("text/event-stream");
    const text = await textOf(reply);
    expect(text).toContain(`"delta":"Sure, "`);
    expect(text).toContain(JSON.stringify(FAKE_FAST_MODEL_REPLY));
    expect(text).toContain("event: response.completed");
    expect(text.endsWith("data: [DONE]\n\n")).toBe(true);

    expect(await ask(other)).toBeNull();
    expect(await ask(env.host.space, "conv_2")).toBeNull();
    expect(env.control.endCall(env.host.space, "conv_1")).toBe(true);
    expect(env.control.endCall(env.host.space, "conv_1")).toBe(false);
    expect(await ask()).toBeNull();

    // Switching the plugin off ends the space's calls.
    env.control.registerCall(other, { conversationId: "conv_3", agentId: "agent-1" });
    await env.host.kernel.disable(other.id, "elevenlabs");
    expect(await ask(other, "conv_3")).toBeNull();
    await env.host.kernel.enable(other.id, "elevenlabs");
    await new Promise((r) => setTimeout(r, 10));
    expect(await ask(other, "conv_3")).toBeNull();
  });

  it("hangUp ends a live call and settles it once; a call the plugin ended itself is settled too", async () => {
    env = await setup();
    const other = await env.host.openSpace();
    env.control.registerCall(env.host.space, { conversationId: "conv_1", agentId: "agent-1" });
    expect(await env.control.hangUp(env.host.space, "conv_1")).toEqual({ stopped: [] });
    expect(env.control.liveCall(env.host.space, "conv_1")).toBeNull();
    expect(await env.control.hangUp(env.host.space, "conv_1")).toBeNull();
    expect(await env.control.hangUp(env.host.space, "conv_unknown")).toBeNull();

    // Ended by `endCall` (the page's hang-up before the write-up): still settled once.
    env.control.registerCall(env.host.space, { conversationId: "conv_2", agentId: "agent-1" });
    expect(env.control.endCall(env.host.space, "conv_2")).toBe(true);
    expect(await env.control.hangUp(env.host.space, "conv_2")).toEqual({ stopped: [] });
    expect(await env.control.hangUp(env.host.space, "conv_2")).toBeNull();

    // Switched off in the space: the call ends with it and waits for the hang-up there.
    env.control.registerCall(other, { conversationId: "conv_off", agentId: "agent-1" });
    await env.host.kernel.disable(other.id, "elevenlabs");
    expect(env.control.liveCall(other, "conv_off")).toBeNull();
    expect(await env.control.hangUp(other, "conv_off")).toEqual({ stopped: [] });
    expect(await env.control.hangUp(other, "conv_off")).toBeNull();

    // The agent deleted: the same.
    env.control.registerCall(env.host.space, { conversationId: "conv_gone", agentId: "agent-2" });
    env.host.kernel.events.emit("agent.deleted", { spaceId: env.host.space.id, agentId: "agent-2" });
    await vi.waitFor(() => expect(env.control.liveCall(env.host.space, "conv_gone")).toBeNull());
    expect(await env.control.hangUp(env.host.space, "conv_gone")).toEqual({ stopped: [] });
    expect(await env.control.hangUp(env.host.space, "conv_gone")).toBeNull();
  });

  it("keeps the screen a live call reports, in memory, and forgets it when the call ends", async () => {
    env = await setup();
    const other = await env.host.openSpace();
    const screen = {
      onCallScreen: true,
      page: { area: "call" as const, label: "Call with Ori" },
      cards: [{ id: "c1", kind: "page" as const, title: "Trip plan" }],
      focusedCardId: "c1",
    };
    expect(env.control.setScreen(env.host.space, "conv_1", screen)).toBe(false);
    env.control.registerCall(env.host.space, { conversationId: "conv_1", agentId: "agent-1" });
    expect(env.control.setScreen(env.host.space, "conv_1", screen)).toBe(true);
    // Another space's call of the same id is not this one.
    expect(env.control.setScreen(other, "conv_1", screen)).toBe(false);
    // Nothing of it is stored.
    expect(JSON.stringify(env.data())).not.toContain("Trip plan");
    expect(env.control.endCall(env.host.space, "conv_1")).toBe(true);
    expect(env.control.setScreen(env.host.space, "conv_1", screen)).toBe(false);

    // A space where the plugin is off refuses, as the other methods do.
    await env.host.kernel.disable(other.id, "elevenlabs");
    expect(() => env.control.setScreen(other, "conv_1", screen)).toThrow(/Switch on/);
  });

  it("records when ElevenLabs reached Polvo, storing it at most once a minute", async () => {
    env = await setup();
    const t0 = new Date("2026-11-27T10:00:00.000Z");
    await env.control.reached(env.host.space, t0);
    await env.control.reached(env.host.space, new Date(t0.getTime() + 30_000));
    expect(env.data().reachedAt).toBe(t0.toISOString());
    const status = await env.control.status(env.host.space);
    expect(status.lastReachedAt).toBe("2026-11-27T10:00:30.000Z");
    expect(status.reached).toBe("ElevenLabs last reached Polvo at 2026-11-27T10:00:30.000Z.");
    await env.control.reached(env.host.space, new Date(t0.getTime() + 61_000));
    expect(env.data().reachedAt).toBe("2026-11-27T10:01:01.000Z");
  });

  it("refuses a space where the plugin is off", async () => {
    env = await setup();
    const other = await env.host.openSpace();
    await env.host.kernel.disable(other.id, "elevenlabs");
    const err = await env.control.status(other).catch((e: unknown) => e);
    expect(isElevenLabsError(err, "off")).toBe(true);
    expect(() => env.control.registerCall(other, { conversationId: "c", agentId: "a" })).toThrow(/Switch on/);
  });
});
