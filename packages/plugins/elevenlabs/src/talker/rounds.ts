// The model's rounds within one turn (ported from the spike's talker loop). Up to four model calls:
// a round that ends in `ask_agent` (or a tool that does not exist) is answered here and the model
// goes on; a round that calls a screen tool ends the turn with that call handed back to ElevenLabs,
// which runs it in the page and calls the route again with the output. Tool calls asked for in the
// last round are dropped.
import type { FastModelMessage, FastModelService, FastModelToolCall } from "@polvo/kernel";

import type { HandOff, Scope } from "../scope.js";
import { emit, handOffOnce, type CallState } from "./call.js";
import type { TurnFailure } from "./lines.js";
import { modelRound, type ModelSettings } from "./model.js";
import type { ResponsesUsage, ResponsesWriter } from "./stream.js";
import { argsOf, routeOf } from "./tools.js";

export const MAX_ROUNDS = 4;

export interface RoundsInput {
  s: Scope;
  call: CallState;
  fastModel: FastModelService;
  handOff: HandOff;
  settings: ModelSettings;
  messages: FastModelMessage[];
  turnKey: string;
  writer: ResponsesWriter;
  /** Stops the model: ElevenLabs gone, a retry, or the slow guard. */
  signal: AbortSignal;
  onText: (delta: string) => void;
}

export interface RoundsOutcome {
  rounds: number;
  /** Tools used, by name, in order. */
  tools: string[];
  usage: ResponsesUsage;
  failure: TurnFailure | null;
  /** The model's `detail` for a failure: short and safe to log. */
  detail: string | null;
}

const text = (v: unknown, fallback: string) =>
  typeof v === "string" && v.trim() ? v.trim() : fallback;

/** `ask_agent`: started once per turn key and ask, whatever the retries. */
function askAgent(i: RoundsInput, call: FastModelToolCall, nth: number): Promise<string> {
  const args = argsOf(call.arguments);
  const title = text(args.title, "Work from the call");
  const brief = text(args.brief, title);
  return handOffOnce(i.call, `${i.turnKey}:${nth}`, async () => {
    i.call.done.push(`called ask_agent for "${title}"`);
    const ref = {
      space: i.call.space,
      conversationId: i.call.live.conversationId,
      agentId: i.call.live.agentId,
    };
    try {
      return await i.handOff(ref, { title, brief, turnKey: i.turnKey, nth });
    } catch (err) {
      i.s.ctx.log.warn({ err, agentId: ref.agentId }, "elevenlabs: a hand-off from a call failed");
      return "The hand-off failed. Tell the owner it did not start, in one sentence.";
    }
  });
}

/** Runs the tools that are the talker's own; their results, as tool messages. */
async function runOwn(i: RoundsInput, calls: FastModelToolCall[]): Promise<FastModelMessage[]> {
  let asks = 0;
  const answers = await Promise.all(
    calls.map((c) =>
      routeOf(c.name) === "agent"
        ? askAgent(i, c, asks++)
        : Promise.resolve(`There is no tool called ${c.name} on a call.`),
    ),
  );
  return calls.map((c, n): FastModelMessage => ({
    role: "tool",
    toolCallId: c.id,
    content: answers[n]!,
  }));
}

export async function converse(i: RoundsInput): Promise<RoundsOutcome> {
  const out: RoundsOutcome = {
    rounds: 0,
    tools: [],
    usage: { inputTokens: 0, outputTokens: 0 },
    failure: null,
    detail: null,
  };
  while (out.rounds < MAX_ROUNDS) {
    // A space between what was said before a tool and after it.
    if (out.rounds > 0 && i.writer.text && !/\s$/.test(i.writer.text)) i.onText(" ");
    out.rounds++;
    const r = await modelRound({
      fastModel: i.fastModel,
      space: i.call.space,
      agentId: i.call.live.agentId,
      settings: i.settings,
      messages: i.messages,
      signal: i.signal,
      ref: `call:${i.call.live.conversationId}:${i.turnKey}`,
      onText: i.onText,
    });
    out.usage.inputTokens += r.inputTokens;
    out.usage.outputTokens += r.outputTokens;
    if (r.error) return { ...out, failure: r.error.code, detail: r.error.detail };
    if (!r.toolCalls.length || out.rounds === MAX_ROUNDS) return out;

    const screen = r.toolCalls.filter((c) => routeOf(c.name) === "screen");
    const own = r.toolCalls.filter((c) => routeOf(c.name) !== "screen");
    out.tools.push(...own.map((c) => c.name));
    const results = await runOwn(i, own);
    if (screen.length) {
      // ElevenLabs runs these and calls again with the output; it never hears of ours, already done.
      for (const c of screen) {
        i.writer.handBack(c);
        emit(i.call, { type: "tool", callId: c.id, name: c.name });
        out.tools.push(c.name);
      }
      return out;
    }
    i.messages.push({ role: "assistant", content: r.text || null, toolCalls: own }, ...results);
  }
  return out;
}
