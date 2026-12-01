// A call's transcript, written by the talker into the call session as the call runs (voice calls
// plan §7): the owner's words from each request, the agent's from what it streamed, one message per
// line with the key `call:<session>:line:<n>`, in order, nothing twice for a retried turn, and no
// line for the page's `[[polvo-done]]` nudge or ElevenLabs' `...` after a silence. The kernel's fake sessions record the messages.
import { createFakeFastModel, type FakeFastModel } from "@polvo/kernel/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MAX_LINE_CHARS, lineKey } from "../src/index.js";
import { conversation, setup, type Env } from "./support.js";

let env: Env;
afterEach(() => env.close());

const CONV = "conv_transcript";
const SESSION = "11111111-1111-4111-8111-111111111111";

async function live(o: { register?: { sessionId?: string; userId?: string } } = {}): Promise<FakeFastModel> {
  const fake = createFakeFastModel();
  env = await setup({ over: { fastModel: fake } });
  env.control.registerCall(env.host.space, {
    conversationId: CONV,
    agentId: "agent-1",
    ...(o.register ?? { sessionId: SESSION, userId: "user-1" }),
  });
  return fake;
}

/** The lines written so far, once every queued write is done. */
async function lines() {
  await new Promise((r) => setTimeout(r, 0));
  return env.host.fakes.sessions.messages.map((m) => ({
    sessionId: m.sessionId,
    author: m.msg.author,
    text: m.msg.text,
    key: m.msg.idempotencyKey,
  }));
}

describe("the call's transcript", () => {
  it("writes the owner's words and the agent's reply, one line each, in order", async () => {
    const fake = await live();
    fake.push({ text: "Hello, I am here." }, { text: "Two things today." });
    const talk = conversation(env, CONV);
    await talk.say("Hi there");
    await talk.say("What is on my list?");
    expect(await lines()).toEqual([
      { sessionId: SESSION, author: { kind: "owner", userId: "user-1" }, text: "Hi there", key: lineKey(SESSION, 1) },
      { sessionId: SESSION, author: { kind: "agent", agentId: "agent-1" }, text: "Hello, I am here.", key: lineKey(SESSION, 2) },
      { sessionId: SESSION, author: { kind: "owner", userId: "user-1" }, text: "What is on my list?", key: lineKey(SESSION, 3) },
      { sessionId: SESSION, author: { kind: "agent", agentId: "agent-1" }, text: "Two things today.", key: lineKey(SESSION, 4) },
    ]);
    expect(lineKey(SESSION, 1)).toBe(`call:${SESSION}:line:1`);
  });

  it("writes nothing twice when ElevenLabs sends the same turn again", async () => {
    const fake = await live();
    fake.push({ text: "First." }, { text: "Second." });
    const talk = conversation(env, CONV);
    talk.input.push({ role: "user", content: [{ type: "input_text", text: "Once" }] });
    await talk.send();
    await talk.send();
    const written = await lines();
    expect(written.filter((l) => l.author.kind === "owner").map((l) => l.text)).toEqual(["Once"]);
    expect(written.filter((l) => l.author.kind === "agent").map((l) => l.text)).toEqual(["First.", "Second."]);
  });

  it("skips the page's nudge, and keeps a long line to its limit", async () => {
    const fake = await live();
    fake.push({ text: "Done, here it is." }, { text: "Sure." });
    const talk = conversation(env, CONV);
    await talk.nudge();
    await talk.say(`  ${"word ".repeat(1200)}  `);
    const written = await lines();
    expect(written.map((l) => l.author.kind)).toEqual(["agent", "owner", "agent"]);
    expect(written[1]!.text).toHaveLength(MAX_LINE_CHARS);
    expect(written[1]!.text.startsWith("word word")).toBe(true);
  });

  it("redacts a line whole before it cuts it to its limit", async () => {
    const fake = await live();
    fake.push({ text: "Noted." });
    // An obviously fake key across the line's cut: cut first, its first part would be kept.
    const secret = "fake-spoken-key-not-real-000000";
    env.host.fakes.redact.addSecret(secret);
    await conversation(env, CONV).say(`${"a".repeat(MAX_LINE_CHARS - 10)} ${secret}`);
    const owner = (await lines()).find((l) => l.author.kind === "owner")!;
    expect(owner.text).not.toContain("fake-spo");
    expect(owner.text.length).toBeLessThanOrEqual(MAX_LINE_CHARS);
  });

  it("writes no line for ElevenLabs' `...` after a silence, and none for the silent reply", async () => {
    const fake = await live();
    fake.push({ text: "Sure." });
    const talk = conversation(env, CONV);
    await talk.say("Stay quiet for a bit");
    await talk.say("...");
    await talk.say("\u2026");
    const written = await lines();
    expect(written.map((l) => [l.author.kind, l.text])).toEqual([
      ["owner", "Stay quiet for a bit"],
      ["agent", "Sure."],
    ]);
    expect(fake.calls).toHaveLength(1);
  });

  it("writes nothing for a call registered without a session", async () => {
    const fake = await live({ register: {} });
    fake.push({ text: "Hello." });
    await conversation(env, CONV).say("Hi");
    expect(await lines()).toEqual([]);
  });

  it("goes on talking when a line cannot be written", async () => {
    const fake = await live();
    fake.push({ text: "Still here." });
    const sessions = env.host.fakes.sessions;
    const post = sessions.post.bind(sessions);
    sessions.post = () => Promise.reject(new Error("database gone"));
    const [turn] = await conversation(env, CONV).say("Hello?");
    expect(turn!.text).toBe("Still here.");
    await new Promise((r) => setTimeout(r, 0));
    expect(env.host.log.text()).toContain("a line of the call's transcript could not be written");
    sessions.post = post;
  });

  it("knows when ElevenLabs last asked for a turn", async () => {
    await live();
    expect(env.control.liveCall(env.host.space, CONV)!.lastTurnAt).toBeNull();
    await conversation(env, CONV).say("Hi");
    expect(env.control.liveCall(env.host.space, CONV)!.lastTurnAt).toBeInstanceOf(Date);
  });
});

describe("the hang-up's wait (hangUp)", () => {
  it("waits for the turn in flight and its queued lines, closes the transcript, and answers once", async () => {
    const reply = "one two three four five six seven eight nine ten";
    const fake = createFakeFastModel({ wordMs: 40 });
    env = await setup({ over: { fastModel: fake } });
    env.control.registerCall(env.host.space, { conversationId: CONV, agentId: "agent-1", sessionId: SESSION, userId: "user-1" });
    fake.push({ text: reply }, { text: "never said" });
    const talk = conversation(env, CONV);
    const said = talk.say("Hi there").catch(() => undefined);
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 100));

    expect(await env.control.hangUp(env.host.space, CONV)).toEqual({ stopped: [] });
    // No extra tick: every line there will be is stored when the hang-up's wait is over.
    const written = env.host.fakes.sessions.messages.map((m) => [m.msg.author.kind, m.msg.text]);
    expect(written[0]).toEqual(["owner", "Hi there"]);
    expect(written[1]![0]).toBe("agent");
    expect(written[1]![1]!.length).toBeGreaterThan(0);
    expect(reply.startsWith(written[1]![1]!)).toBe(true);
    expect(written).toHaveLength(2);
    expect(await env.control.hangUp(env.host.space, CONV)).toBeNull();
    await said;
    expect(env.host.fakes.sessions.messages).toHaveLength(2);
  });
});
