// The agent's read tools on a call (voice calls plan §5, ticket 11): offered beside the screen tools
// and `ask_agent`, run server-side through the kernel's `Tools.invokeForCall` (here the kernel's
// fake invoker, with real `ToolDef`s), their results back to the model in the same turn. No network.
import { defineTool, type FastModelRequest, type ToolDef } from "@polvo/kernel";
import { createFakeFastModel, type FakeFastModel } from "@polvo/kernel/testing";
import type { CallEvent } from "@polvo/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  LAST_TOOL_ROUND_NOTE,
  LOOKUP_LINE,
  MAX_READ_CALLS_PER_CALL,
  MAX_READ_TOOLS,
  MAX_TOOL_RESULT_CHARS,
  MAX_TOOL_ROUNDS,
  READ_TOOL_TIMEOUT_MS,
  SLOW_TOOL_LINE,
  TALKER_TOOLS,
  TOO_MANY_READS_LINE,
} from "../src/index.js";
import { bodyText, parseResponses } from "../src/testing/index.js";
import { conversation, setup, type Env } from "./support.js";

let env: Env;
afterEach(async () => {
  vi.useRealTimers();
  await env.close();
});

const CONV = "conv_reads";
const CALL_SESSION = "call-session-1";
const OWNER = "owner-1";
const SECRET = "sk-live-0123456789abcdefSECRET";

const results = z.strictObject({ ok: z.literal(true), results: z.array(z.strictObject({ title: z.string(), url: z.string() })) });

/** A read tool shaped like `search_web`, counting its runs. */
type SearchRun = (input: { query: string }) => Promise<{ output: z.input<typeof results> }>;

function searchTool(o: { name?: string; execute?: SearchRun; everyAgent?: boolean } = {}) {
  const runs: unknown[] = [];
  const tool = defineTool({
    name: o.name ?? "search_web",
    title: "Search the web",
    description: "Searches the web.",
    input: z.strictObject({ query: z.string().min(1) }),
    output: results,
    effect: "read",
    ...(o.everyAgent === false ? {} : { everyAgent: true }),
    execute:
      o.execute ??
      ((input: { query: string }) => {
        runs.push(input);
        return Promise.resolve({
          output: { ok: true as const, results: [{ title: `About ${input.query}`, url: "https://example.com/a" }] },
        });
      }),
  });
  return { tool, runs };
}

const readTool = (name: string, effect: "read" | "write" = "read") =>
  defineTool({
    name,
    title: name,
    description: `The ${name} tool.`,
    input: z.strictObject({ q: z.string().optional() }),
    output: z.strictObject({ a: z.string() }),
    effect,
    execute: () => Promise.resolve({ output: { a: `${name} ran` } }),
  });

/** A live call with a call session, its agent granted `listed` besides every added everyAgent tool. */
async function live(o: { tools: ToolDef[]; listed?: string[]; fake?: FakeFastModel; session?: boolean }) {
  const fake = o.fake ?? createFakeFastModel();
  env = await setup({ over: { fastModel: fake } });
  for (const t of o.tools) env.host.fakes.tools.add(t);
  env.host.fakes.tools.agentTools("agent-1", o.listed ?? []);
  env.control.registerCall(env.host.space, {
    conversationId: CONV,
    agentId: "agent-1",
    ...(o.session === false ? {} : { sessionId: CALL_SESSION, userId: OWNER }),
  });
  return fake;
}

const names = (req: FastModelRequest) => (req.tools ?? []).map((t) => t.name);
const toolMessages = (req: FastModelRequest) =>
  req.messages.flatMap((m) => (m.role === "tool" ? [m.content] : []));

function request(body: Record<string, unknown>, signal = new AbortController().signal) {
  return env.control
    .respond({ space: env.host.space, conversationId: CONV, body, signal })
    .then((r) => bodyText(r!.body));
}
const userInput = (text: string) => [{ role: "user", content: [{ type: "input_text", text }] }];

describe("the read tools a call offers", () => {
  it("are the agent's granted read tools, search_web first, after the talker's own, at most 12", async () => {
    const many = Array.from({ length: MAX_READ_TOOLS + 3 }, (_, n) => readTool(`extra_look_${n}`));
    const fake = await live({
      tools: [...many, readTool("extra_write", "write"), readTool("extra_unlisted"), searchTool().tool],
      listed: [...many.map((t) => t.name), "extra_write"],
    });
    fake.push({ text: "Hello." });
    await conversation(env, CONV).say("Hi");
    const offered = names(fake.calls[0]!);
    expect(offered.slice(0, TALKER_TOOLS.length)).toEqual(TALKER_TOOLS.map((t) => t.name));
    const reads = offered.slice(TALKER_TOOLS.length);
    expect(reads).toHaveLength(MAX_READ_TOOLS);
    expect(reads[0]).toBe("search_web");
    expect(reads).not.toContain("extra_write");
    expect(reads).not.toContain("extra_unlisted");
    // The schema is passed through as declared.
    expect(fake.calls[0]!.tools!.find((t) => t.name === "search_web")!.parameters).toMatchObject({
      type: "object",
      properties: { query: { type: "string", minLength: 1 } },
      required: ["query"],
    });
  });

  it("are fixed when the call starts: a tool granted later is not offered on this call", async () => {
    const fake = await live({ tools: [searchTool().tool] });
    env.host.fakes.tools.add(readTool("late_look"));
    env.host.fakes.tools.agentTools("agent-1", ["late_look"]);
    fake.push({ text: "One." }, { text: "Two." });
    const talk = conversation(env, CONV);
    await talk.say("Hi");
    await talk.say("Again");
    expect(names(fake.calls[1]!)).not.toContain("late_look");
  });

  it("are none on a call with no call session", async () => {
    const fake = await live({ tools: [searchTool().tool], session: false });
    fake.push({ text: "Hello." });
    await conversation(env, CONV).say("Hi");
    expect(fake.calls[0]!.tools).toEqual(TALKER_TOOLS);
  });

  it("never include a write tool the agent is granted, which cannot be called by naming it either", async () => {
    const fake = await live({ tools: [readTool("extra_write", "write")], listed: ["extra_write"] });
    fake.push({ toolCalls: [{ id: "call_w", name: "extra_write", arguments: {} }] }, { text: "I can't do that here." });
    await conversation(env, CONV).say("Write it down");
    expect(names(fake.calls[0]!)).not.toContain("extra_write");
    expect(toolMessages(fake.calls[1]!)).toEqual(["There is no tool called extra_write on a call."]);
    expect(env.host.fakes.tools.callCalls).toHaveLength(0);
  });
});

describe("a read tool in a turn", () => {
  it("runs through the kernel and its result reaches the model in the same turn; the page sees it", async () => {
    const { tool, runs } = searchTool();
    const fake = await live({ tools: [tool] });
    fake.push(
      { toolCalls: [{ id: "call_s", name: "search_web", arguments: { query: "espresso" } }] },
      { text: "The top result is about espresso." },
    );
    const events = env.control.events(env.host.space, CONV)![Symbol.asyncIterator]();
    const [turn] = await conversation(env, CONV).say("Search for espresso");
    expect(turn).toMatchObject({ done: true, functionCalls: [] });
    // Nothing was said before the tool: the fixed line went first.
    expect(turn!.text).toBe(`${LOOKUP_LINE} The top result is about espresso.`);
    expect(runs).toEqual([{ query: "espresso" }]);
    expect(env.host.fakes.tools.callCalls[0]!.call).toMatchObject({
      tool: "search_web",
      input: { query: "espresso" },
      userId: OWNER,
      agentId: "agent-1",
      callSessionId: CALL_SESSION,
    });
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1]!.messages).toContainEqual({ role: "assistant", content: LOOKUP_LINE, toolCalls: [
      { id: "call_s", name: "search_web", arguments: JSON.stringify({ query: "espresso" }) },
    ] });
    expect(toolMessages(fake.calls[1]!)[0]).toContain("About espresso");

    const seen: CallEvent[] = [];
    for (let i = 0; i < 3; i++) seen.push((await events.next()).value as CallEvent);
    expect(seen).toEqual([
      { type: "thinking" },
      { type: "tool", callId: "call_s", name: "search_web" },
      expect.objectContaining({ type: "timing" }),
    ]);

    // The next turn's note says it was used.
    fake.push({ text: "Sure." });
    await conversation(env, CONV).say("Thanks");
    expect(fake.calls[2]!.messages.at(-1)).toMatchObject({
      role: "system",
      content: expect.stringContaining('used search_web for "espresso"') as unknown,
    });
  });

  it("says nothing extra when the model spoke before calling the tool", async () => {
    const fake = await live({ tools: [searchTool().tool] });
    fake.push(
      { text: "Checking.", toolCalls: [{ name: "search_web", arguments: { query: "tea" } }] },
      { text: "Found it." },
    );
    const [turn] = await conversation(env, CONV).say("Search for tea");
    expect(turn!.text).toBe("Checking. Found it.");
  });

  it("is redacted and cut before the model reads it", async () => {
    const long = searchTool({
      execute: () =>
        Promise.resolve({
          output: { ok: true as const, results: [{ title: `key ${SECRET}`, url: `https://example.com/${"x".repeat(9_000)}` }] },
        }),
    });
    const fake = await live({ tools: [long.tool] });
    env.host.fakes.redact.addSecret(SECRET);
    fake.push({ toolCalls: [{ name: "search_web", arguments: { query: "keys" } }] }, { text: "Done." });
    await conversation(env, CONV).say("Search");
    const [answer] = toolMessages(fake.calls[1]!);
    expect(answer).not.toContain(SECRET);
    expect(answer!.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_CHARS + 40);
    expect(answer).toContain("(The rest was cut.)");
  });

  it("is left for the turn when it runs too long: a fixed line, and its late result dropped", async () => {
    let finish: (() => void) | undefined;
    const slow = searchTool({
      execute: () =>
        new Promise((resolve) => {
          finish = () => resolve({ output: { ok: true as const, results: [] } });
        }),
    });
    const fake = await live({ tools: [slow.tool] });
    fake.push({ toolCalls: [{ name: "search_web", arguments: { query: "slow" } }] }, { text: "Never asked." });
    vi.useFakeTimers();
    const body = request({ input: userInput("Search slowly") });
    await vi.advanceTimersByTimeAsync(READ_TOOL_TIMEOUT_MS - 1);
    expect(fake.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const turn = parseResponses(await body);
    expect(turn).toMatchObject({ text: `${LOOKUP_LINE} ${SLOW_TOOL_LINE}`, done: true });
    finish!();
    await vi.advanceTimersByTimeAsync(10);
    expect(fake.calls).toHaveLength(1);
  });

  it("runs once for a retried turn", async () => {
    const { tool, runs } = searchTool();
    const search = { name: "search_web", arguments: { query: "retry" } };
    const fake = await live({
      tools: [tool],
      fake: createFakeFastModel({
        turns: [
          { toolCalls: [{ ...search, id: "call_first" }] },
          // The first attempt's second round hangs: ElevenLabs gives up and retries.
          { text: "Never heard.", wordMs: 60_000 },
          // The model writes a new call id on the retry.
          { toolCalls: [{ ...search, id: "call_again" }] },
          { text: "Here it is." },
        ],
      }),
    });
    const body = { input: userInput("Look it up") };
    const first = request(body);
    await vi.waitFor(() => expect(fake.calls).toHaveLength(2));
    const second = parseResponses(await request(body));
    expect(second.text).toContain("Here it is.");
    expect(runs).toHaveLength(1);
    expect(toolMessages(fake.calls[3]!)[0]).toContain("About retry");
    await first;
  });
});

describe("the caps", () => {
  it(`runs read tools in at most ${MAX_TOOL_ROUNDS} rounds of a turn, and says so in the last`, async () => {
    const fake = await live({ tools: [searchTool().tool] });
    const round = (n: number) => ({ toolCalls: [{ name: "search_web", arguments: { query: `q${n}` } }] });
    fake.push(round(1), round(2), round(3), { text: "That is all I found." });
    const [turn] = await conversation(env, CONV).say("Dig deep");
    expect(turn!.text).toContain("That is all I found.");
    expect(env.host.fakes.tools.callCalls).toHaveLength(MAX_TOOL_ROUNDS);
    const last = fake.calls[MAX_TOOL_ROUNDS]!;
    expect(toolMessages(last).at(-1)).toContain(LAST_TOOL_ROUND_NOTE);
    // The round after the last tool round is not offered them.
    expect(last.tools).toEqual(TALKER_TOOLS);
  });

  it(`runs at most ${MAX_READ_CALLS_PER_CALL} read tool calls on a call, then says so plainly`, async () => {
    const { tool, runs } = searchTool();
    const fake = await live({ tools: [tool] });
    const calls = Array.from({ length: MAX_READ_CALLS_PER_CALL + 1 }, (_, n) => ({
      name: "search_web",
      arguments: { query: `query ${n}` },
    }));
    fake.push({ toolCalls: calls }, { text: "I hit the limit." });
    await conversation(env, CONV).say("Search everything");
    expect(runs).toHaveLength(MAX_READ_CALLS_PER_CALL);
    expect(toolMessages(fake.calls[1]!).at(-1)).toBe(TOO_MANY_READS_LINE);
  });
});
