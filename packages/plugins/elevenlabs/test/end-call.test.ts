// `end_call`: the talker ends the call when the owner says goodbye. The tool ends nothing itself: the
// turn it was called in tells the page (`ending`) once its reply, the goodbye, has all been sent and
// was not cut, and the page hangs up through Polvo's own hang-up. With work still running it is
// refused until the owner agreed that ending stops it; then the hang-up stops it as always.
import { createFakeFastModel, type FakeFastModel, type FakeFastModelTurn } from "@polvo/kernel/testing";
import type { CallEvent } from "@polvo/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  END_CALL,
  ENDING_LINE,
  ENDING_STOPS_WORK_LINE,
  TALKER_TOOLS,
  VOICE_RULES,
  endRefusedLine,
  screenClientTools,
} from "../src/index.js";
import { conversation, setup, type Env } from "./support.js";

let env: Env;
afterEach(async () => {
  await env.close();
});

const CONV = "conv_end_call";

async function live(o: { fake?: FakeFastModel } = {}) {
  const fake = o.fake ?? createFakeFastModel();
  env = await setup({ over: { fastModel: fake } });
  env.agents.set("agent-1", { id: "agent-1", name: "Ori", voiceId: null });
  env.host.fakes.runs.respond(() => null);
  env.control.registerCall(env.host.space, { conversationId: CONV, agentId: "agent-1", sessionId: "call-session-1", userId: "user-owner" });
  const events: CallEvent[] = [];
  void (async () => {
    for await (const e of env.control.events(env.host.space, CONV)!) events.push(e);
  })();
  return { fake, events, runs: env.host.fakes.runs, talk: conversation(env, CONV) };
}

const end = (args: Record<string, unknown> = {}, id?: string): FakeFastModelTurn => ({
  toolCalls: [{ name: END_CALL, arguments: args, ...(id ? { id } : {}) }],
});
const ask = (title: string): FakeFastModelTurn => ({
  toolCalls: [{ name: "ask_agent", arguments: { title, brief: `Brief: ${title}` } }],
});
const toolResults = (fake: FakeFastModel, call: number) =>
  fake.calls[call]!.messages.filter((m) => m.role === "tool").map((m) => m.content);
const endings = (events: CallEvent[]) => events.filter((e) => e.type === "ending");

describe("end_call", () => {
  it("is offered to the model, never to ElevenLabs, and the rules say when to use it", async () => {
    await live();
    expect(TALKER_TOOLS.map((t) => t.name)).toContain(END_CALL);
    expect(screenClientTools().map((t) => t.name)).not.toContain(END_CALL);
    expect(VOICE_RULES).toContain("# Ending the call (end_call)");
    expect(VOICE_RULES).toContain("Never end it on an ambiguous word such as okay, thanks or alright on its own");
    expect(VOICE_RULES).toContain("look things up and end the call when asked");
    expect(VOICE_RULES).not.toMatch(/cannot (end|hang up)/i);
  });

  it("on a goodbye: the model hears the call ends after its reply, the page hears ending once the reply is sent", async () => {
    const { fake, events, talk } = await live();
    fake.push(end({}, "call_end"), { text: "Bye for now." });
    const [turn] = await talk.say("That's all, thanks. Bye.");
    expect(turn).toMatchObject({ text: "Bye for now.", done: true });
    expect(fake.calls[1]!.messages).toContainEqual({ role: "tool", toolCallId: "call_end", content: ENDING_LINE });
    await vi.waitFor(() => expect(endings(events)).toHaveLength(1));
    // Sent as the turn ends, once its reply was all written (just before the turn's timing).
    const types = events.map((e) => e.type);
    expect(types.indexOf("timing")).toBe(types.indexOf("ending") + 1);
    // The tool ends nothing itself: the call is live until the page hangs up.
    expect(env.control.liveCall(env.host.space, CONV)).not.toBeNull();
    expect(events).not.toContainEqual({ type: "ended" });
    expect(await env.control.hangUp(env.host.space, CONV)).toEqual({ stopped: [] });
    await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: "ended" }));
  });

  it("a goodbye said with the tool in one round is the reply; no second round needed to end", async () => {
    const { fake, events, talk } = await live();
    fake.push({ text: "Talk soon.", ...end() }, { text: "" });
    const [turn] = await talk.say("Hang up, please.");
    expect(turn!.text).toContain("Talk soon.");
    await vi.waitFor(() => expect(endings(events)).toHaveLength(1));
  });

  it("a turn that fails after end_call ends nothing", async () => {
    const { fake, events, talk } = await live();
    fake.push(end(), { error: { code: "provider", message: "upstream" } });
    await talk.say("Bye.");
    await new Promise((r) => setTimeout(r, 20));
    expect(endings(events)).toEqual([]);
  });

  it("a turn without end_call never sends ending", async () => {
    const { fake, events, talk } = await live();
    fake.push({ text: "Okay." });
    await talk.say("Okay, thanks.");
    await new Promise((r) => setTimeout(r, 20));
    expect(endings(events)).toEqual([]);
  });

  describe("with work still running", () => {
    it("is refused until the owner agreed: the model hears that ending stops the work", async () => {
      const { fake, events, runs, talk } = await live();
      fake.push(ask("Espresso research"), { text: "On it." });
      await talk.say("Research espresso machines");
      fake.push(end(), { text: "Your espresso research is still running. Ending the call stops it. Hang up anyway?" });
      await talk.say("Bye.");
      expect(toolResults(fake, 3)).toContain(endRefusedLine([{ ref: "w1", title: "Espresso research" }]));
      expect(endRefusedLine([{ ref: "w1", title: "Espresso research" }])).toContain("Ending the call stops it.");
      await new Promise((r) => setTimeout(r, 20));
      expect(endings(events)).toEqual([]);
      expect(runs.cancelled).toEqual([]);

      fake.push(end({ stop_running_work: true }), { text: "Stopping it. Bye." });
      await talk.say("Yes, stop it and hang up.");
      expect(toolResults(fake, 5).at(-1)).toBe(ENDING_STOPS_WORK_LINE);
      await vi.waitFor(() => expect(endings(events)).toHaveLength(1));
      // The page's hang-up is what stops it, as for the button.
      const session = runs.started[0]!.run.sessionId;
      expect(await env.control.hangUp(env.host.space, CONV)).toEqual({ stopped: [session] });
      expect(runs.cancelled).toEqual([{ runId: runs.started[0]!.run.runId, reason: "parent" }]);
    });

    it("an ask_agent and an end_call in one round: the new work counts as running, so the end is refused", async () => {
      const { fake, events, runs, talk } = await live();
      fake.push(
        { toolCalls: [{ name: "ask_agent", arguments: { title: "Book the table", brief: "For Friday" } }, { name: END_CALL, arguments: {} }] },
        { text: "I'll have it booked. Should I stop it and hang up?" },
      );
      await talk.say("Book the table for Friday, thanks, bye.");
      expect(runs.started).toHaveLength(1);
      expect(toolResults(fake, 1).at(-1)).toBe(endRefusedLine([{ ref: "w1", title: "Book the table" }]));
      await new Promise((r) => setTimeout(r, 20));
      expect(endings(events)).toEqual([]);
      expect(runs.cancelled).toEqual([]);
    });

    it("a stop_work and an end_call in one round: the work is stopped first, so the call ends", async () => {
      const { fake, events, runs, talk } = await live();
      fake.push(ask("Espresso research"), { text: "On it." });
      await talk.say("Research espresso machines");
      fake.push({ toolCalls: [{ name: "stop_work", arguments: {} }, { name: END_CALL, arguments: {} }] }, { text: "Stopped. Bye." });
      await talk.say("Stop that and hang up.");
      expect(runs.cancelled).toEqual([{ runId: runs.started[0]!.run.runId, reason: "user" }]);
      expect(toolResults(fake, 3).at(-1)).toBe(ENDING_LINE);
      await vi.waitFor(() => expect(endings(events)).toHaveLength(1));
    });
  });
});
