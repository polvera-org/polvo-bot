// The model's rounds within one turn (ported from the spike's talker loop). Up to four model calls:
// a round that ends in `ask_agent`, `stop_work`, `end_call`, one of the call's read tools (or a tool that does not exist) is
// answered here and the model goes on; a round that calls a screen tool ends the turn with that
// call handed back to ElevenLabs, which runs it in the page and calls the route again with the
// output (read tools asked for in that round are not run). Tool calls asked for in the last round
// are dropped.
//
// Read tools (`read-tools.ts`) run here, in the turn, and their results go back to the model:
//   - At most MAX_TOOL_ROUNDS rounds of a turn run them. The last one tells the model so, and the
//     next round is not offered them; one asked for anyway is answered with TOOL_ROUNDS_LINE.
//   - Text first. ElevenLabs' clock stops only for text (`guard.ts`), so when the model calls a read
//     tool before saying anything this turn, the talker says LOOKUP_LINE first: a fixed line.
//   - A round's read tools that take longer than READ_TOOL_TIMEOUT_MS end the turn with
//     SLOW_TOOL_LINE; their late results are dropped.
//
// `end_call` ends nothing here: it marks the turn (`RoundsOutcome.endCall`), and the model goes on
// to say its goodbye. Once that reply has all been sent, uncut, the turn tells the page (`turn.ts`).
// With work still running and `stop_running_work` not set, it is refused with a line that says
// ending stops the work and to ask the owner first. It is weighed after the round's `stop_work` and
// `ask_agent` calls have settled, so work asked for in the same round counts as running.
import { clip } from "@polvo/base";
import type {
  FastModelMessage,
  FastModelService,
  FastModelTool,
  FastModelToolCall,
} from "@polvo/kernel";

import type { HandOff, Scope, StopWork } from "../scope.js";
import { emit, handOffOnce, runningWork, type CallState } from "./call.js";
import { POLVO_DONE_SAID } from "./convert.js";
import type { TurnFailure } from "./lines.js";
import { modelRound, type ModelSettings } from "./model.js";
import {
  LOOKUP_LINE,
  READ_TOOL_TIMEOUT_MS,
  SLOW_TOOL_LINE,
  runReadTool,
  type ReadAnswer,
} from "./read-tools.js";
import type { ResponsesUsage, ResponsesWriter } from "./stream.js";
import { TALKER_TOOLS, argsOf, routeOf } from "./tools.js";

export const MAX_ROUNDS = 4;
/** The most rounds of one turn that run read tools. */
export const MAX_TOOL_ROUNDS = 3;
/** Added to the last read tool result a turn may have. */
export const LAST_TOOL_ROUND_NOTE =
  "That was your last tool use for this turn: answer the owner now with what you have.";
/** The most characters of the owner's own words a hand-off's prompt quotes. */
export const MAX_OWNER_WORDS_CHARS = 600;

/**
 * The owner's own last words on the call, for a hand-off's prompt: the last two lines the owner
 * spoke (the page's nudge is not the owner speaking), newest kept when they run past the cap.
 */
export function ownerWordsOf(messages: readonly FastModelMessage[]): string {
  const said = messages
    .flatMap((m) => (m.role === "user" && m.content !== POLVO_DONE_SAID ? [m.content.trim()] : []))
    .filter(Boolean)
    .slice(-2)
    .join(" ");
  return said.length > MAX_OWNER_WORDS_CHARS ? `…${said.slice(-(MAX_OWNER_WORDS_CHARS - 1))}` : said;
}

/** The longest title of work handed off (it becomes the run's session title). */
export const MAX_TITLE_CHARS = 80;

export const TOOL_ROUNDS_LINE = `This did not run: a turn may use tools in at most ${MAX_TOOL_ROUNDS} rounds. Answer the owner now with what you have.`;

/** `end_call` took: what the model hears. */
export const ENDING_LINE =
  "The call ends once this reply has been spoken. If you have not said goodbye yet, say a short goodbye now, in a few words, and nothing else.";
/** `end_call` took with work still running, which the call's end stops. */
export const ENDING_STOPS_WORK_LINE =
  "The call ends once this reply has been spoken, and the work still running stops with it. Say so in a few words, then a short goodbye.";

/** `end_call` refused: work is still running and the owner has not agreed to stop it. */
export const endRefusedLine = (running: readonly { ref: string; title: string }[]) =>
  `The call was not ended: work you handed off is still running (${running
    .map((w) => `${w.ref}: "${clip(w.title.replace(/\s+/g, " "), MAX_TITLE_CHARS)}"`)
    .join(", ")}). Ending the call stops it. Tell the owner that in one sentence and ask whether to stop it and hang up. If they agree, or already said to stop it, call end_call again with stop_running_work set to true.`;

export interface RoundsInput {
  s: Scope;
  call: CallState;
  fastModel: FastModelService;
  handOff: HandOff;
  stopWork: StopWork;
  settings: ModelSettings;
  messages: FastModelMessage[];
  /** The agent's read tools offered on this call; fixed for the call. */
  readTools: readonly FastModelTool[];
  /** Default {@link READ_TOOL_TIMEOUT_MS}. */
  readTimeoutMs?: number;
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
  /** `end_call` took this turn: the call ends once the turn's reply has been spoken. */
  endCall: boolean;
}

const text = (v: unknown, fallback: string) =>
  typeof v === "string" && v.trim() ? v.trim() : fallback;

/** `ask_agent`: started once per turn key and ask, whatever the retries. */
function askAgent(i: RoundsInput, call: FastModelToolCall, nth: number): Promise<string> {
  const args = argsOf(call.arguments);
  const title = clip(text(args.title, "Work from the call"), MAX_TITLE_CHARS);
  const brief = text(args.brief, title);
  return handOffOnce(i.call, `${i.turnKey}:${nth}`, async () => {
    i.call.done.push(`called ask_agent for "${title}"`);
    const ref = {
      space: i.call.space,
      conversationId: i.call.live.conversationId,
      agentId: i.call.live.agentId,
    };
    try {
      return await i.handOff(ref, { title, brief, ownerWords: ownerWordsOf(i.messages), turnKey: i.turnKey, nth });
    } catch (err) {
      i.s.ctx.log.warn({ err, agentId: ref.agentId }, "elevenlabs: a hand-off from a call failed");
      return "The hand-off failed. Tell the owner it did not start, in one sentence.";
    }
  });
}

/** `stop_work`: stops the work named, or the only one running. */
async function stopWork(i: RoundsInput, call: FastModelToolCall): Promise<string> {
  const args = argsOf(call.arguments);
  const work = typeof args.work === "string" ? args.work : "";
  const ref = {
    space: i.call.space,
    conversationId: i.call.live.conversationId,
    agentId: i.call.live.agentId,
  };
  try {
    return await i.stopWork(ref, { work });
  } catch (err) {
    i.s.ctx.log.warn({ err, agentId: ref.agentId }, "elevenlabs: stopping work from a call failed");
    return "The work could not be stopped and may still be running. Tell the owner plainly.";
  }
}

/** `end_call`: marks the turn as the call's last, unless work still runs and the owner was not asked. */
function endCall(i: RoundsInput, call: FastModelToolCall, out: RoundsOutcome): string {
  const running = runningWork(i.call);
  if (running.length && argsOf(call.arguments).stop_running_work !== true) return endRefusedLine(running);
  if (!out.endCall) i.call.done.push("called end_call: the call ends after this reply");
  out.endCall = true;
  return running.length ? ENDING_STOPS_WORK_LINE : ENDING_LINE;
}

/** Runs the tools that are the talker's own; their results, as tool messages. */
async function runOwn(i: RoundsInput, calls: FastModelToolCall[], out: RoundsOutcome): Promise<FastModelMessage[]> {
  let asks = 0;
  // Stops first: a stop and an end in one round end the call with nothing left running.
  const stops = await Promise.all(
    calls.map((c) => (routeOf(c.name) === "stop" ? stopWork(i, c) : Promise.resolve(null))),
  );
  // Then the asks, settled: work handed off in this round is running work an end would stop.
  const asked = await Promise.all(
    calls.map((c) => (routeOf(c.name) === "agent" ? askAgent(i, c, asks++) : Promise.resolve(null))),
  );
  // The end last, once this round's work has started or failed to.
  const answers = calls.map((c, n) => {
    const route = routeOf(c.name);
    if (route === "agent") return asked[n]!;
    if (route === "stop") return stops[n]!;
    if (route === "end") return endCall(i, c, out);
    return `There is no tool called ${c.name} on a call.`;
  });
  return calls.map((c, n): FastModelMessage => ({
    role: "tool",
    toolCallId: c.id,
    content: answers[n]!,
  }));
}

/** The answers, or null when they took longer than `ms` or the turn stopped first. */
async function withinTime<T>(p: Promise<T>, ms: number, signal: AbortSignal): Promise<T | null> {
  if (signal.aborted) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
    onAbort = () => resolve(null);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort!);
  }
}

/** The answers to a round's read tool calls, in order; null when they were too slow. */
async function runReads(
  i: RoundsInput,
  calls: FastModelToolCall[],
  last: boolean,
): Promise<FastModelMessage[] | null> {
  for (const c of calls) emit(i.call, { type: "tool", callId: c.id, name: c.name });
  const answers = await withinTime<ReadAnswer[]>(
    Promise.all(calls.map((c) => runReadTool(i.s, i.call, i.turnKey, c))),
    i.readTimeoutMs ?? READ_TOOL_TIMEOUT_MS,
    i.signal,
  );
  if (!answers) return null;
  return calls.map((c, n): FastModelMessage => ({
    role: "tool",
    toolCallId: c.id,
    content: last && n === calls.length - 1 ? `${answers[n]!}\n\n${LAST_TOOL_ROUND_NOTE}` : answers[n]!,
  }));
}

export async function converse(i: RoundsInput): Promise<RoundsOutcome> {
  const readNames = new Set(i.readTools.map((t) => t.name));
  const withReads = [...TALKER_TOOLS, ...i.readTools];
  let toolRounds = 0;
  const out: RoundsOutcome = {
    rounds: 0,
    tools: [],
    usage: { inputTokens: 0, outputTokens: 0 },
    failure: null,
    detail: null,
    endCall: false,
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
      tools: toolRounds < MAX_TOOL_ROUNDS ? withReads : TALKER_TOOLS,
      signal: i.signal,
      ref: `call:${i.call.live.conversationId}:${i.turnKey}`,
      onText: i.onText,
    });
    out.usage.inputTokens += r.inputTokens;
    out.usage.outputTokens += r.outputTokens;
    if (r.error) return { ...out, failure: r.error.code, detail: r.error.detail };
    if (!r.toolCalls.length || out.rounds === MAX_ROUNDS) return out;

    const route = (c: FastModelToolCall) => routeOf(c.name, readNames);
    const screen = r.toolCalls.filter((c) => route(c) === "screen");
    const reads = r.toolCalls.filter((c) => route(c) === "read");
    const own = r.toolCalls.filter((c) => ["agent", "stop", "end", "unknown"].includes(route(c)));
    out.tools.push(...own.map((c) => c.name));
    const results = await runOwn(i, own, out);
    if (screen.length) {
      // ElevenLabs runs these and calls again with the output; it never hears of ours, already done.
      for (const c of screen) {
        i.writer.handBack(c);
        emit(i.call, { type: "tool", callId: c.id, name: c.name });
        out.tools.push(c.name);
      }
      return out;
    }

    let said = r.text;
    let readResults: FastModelMessage[] = [];
    if (reads.length && toolRounds >= MAX_TOOL_ROUNDS) {
      readResults = reads.map((c): FastModelMessage => ({ role: "tool", toolCallId: c.id, content: TOOL_ROUNDS_LINE }));
    } else if (reads.length) {
      toolRounds++;
      if (!i.writer.text) {
        i.onText(LOOKUP_LINE);
        said ||= LOOKUP_LINE;
      }
      out.tools.push(...reads.map((c) => c.name));
      const answered = await runReads(i, reads, toolRounds === MAX_TOOL_ROUNDS);
      if (!answered) {
        if (!i.signal.aborted) i.onText(/\s$/.test(i.writer.text) ? SLOW_TOOL_LINE : ` ${SLOW_TOOL_LINE}`);
        return out;
      }
      readResults = answered;
    }
    i.messages.push(
      { role: "assistant", content: said || null, toolCalls: [...own, ...reads] },
      ...results,
      ...readResults,
    );
  }
  return out;
}
