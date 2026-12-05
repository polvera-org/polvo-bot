// One turn of a call (voice calls plan §6; the spike's `respond`). The route hands over ElevenLabs'
// request; the answer is a Responses event stream that starts at once and fills as the model talks.
//
//   - The tools are the screen tools, `ask_agent`, `stop_work` and the agent's read tools, the
//     last resolved once per call (`read-tools.ts`).
//   - The prompt is built once per call, on its first turn, and sent the same on every turn
//     (`prompt.ts`); the input converted (`convert.ts`) and cut to its newest `MAX_INPUT_CHARS`
//     characters, and a note added for what is on the owner's screen (when the app reported it),
//     work still running (by the id `stop_work` takes), finished work, and approvals the work waits
//     on, not yet reported.
//   - A retry of a turn (same key) cancels the attempt in flight; `ask_agent` runs once per key.
//   - If the model says nothing for `SLOW_MODEL_MS`, the talker says a fixed line and ends the turn.
//   - A model that cannot answer (no key, budget, failure) gets a plain spoken line, not a broken
//     stream. A request ElevenLabs drops gets nothing more.
//   - A finished result is marked reported only when a reply that carried it completes.
//   - A turn where `end_call` took tells the page (`ending`) once its reply has all been sent,
//     uncut: the page hangs up when the goodbye has been spoken. A cut turn (a retry, the owner
//     speaking, ElevenLabs gone), a slow or failed one ends nothing.
import { randomBytes } from "node:crypto";

import { Redact, type FastModelMessage, type FastModelTool, type VoiceReply } from "@polvo/kernel";

import { fastModelOf, type HandOff, type Scope, type StopWork, type VoiceAgent } from "../scope.js";
import {
  beginAttempt,
  emit,
  endAttempt,
  markDelivered,
  pendingWork,
  runningWork,
  turnKeyOf,
  type CallState,
} from "./call.js";
import { POLVO_DONE, capMessages, inputOf, lastUserText, toMessages } from "./convert.js";
import { SLOW_MODEL_LINE, SLOW_MODEL_MS, startSlowGuard } from "./guard.js";
import { LOST_LINE, lineFor } from "./lines.js";
import { modelSettings, type ModelSettings } from "./model.js";
import { screenBlock, systemPrompt, turnNote } from "./prompt.js";
import { resolveReadTools } from "./read-tools.js";
import { converse, type RoundsOutcome } from "./rounds.js";
import { answerSilence, offersSkipTurn, silenceOf } from "./silence.js";
import { createResponsesWriter, type ResponsesWriter } from "./stream.js";
import { TALKER_NAMES } from "./tools.js";
import { writeAgentLine, writeOwnerLines } from "./transcript.js";

/** How the prompt names an agent that cannot be read. */
const UNKNOWN_AGENT = "the agent the owner called";

export interface TurnInput {
  s: Scope;
  call: CallState;
  handOff: HandOff;
  stopWork: StopWork;
  /** The request body as ElevenLabs sent it. */
  body: unknown;
  /** Aborts when ElevenLabs drops the request. */
  signal: AbortSignal;
  /** Default {@link SLOW_MODEL_MS}. */
  slowMs?: number;
}

/** The agent, read once per call. A failed read is logged and the call goes on without it. */
function agentOf(i: TurnInput): Promise<VoiceAgent | null> {
  i.call.agent ??= i.s.deps.agentOf(i.s.space, i.call.live.agentId).catch((err: unknown) => {
    i.s.ctx.log.warn(
      { err, agentId: i.call.live.agentId },
      "elevenlabs: the called agent could not be read; talking without its instructions",
    );
    return null;
  });
  return i.call.agent;
}

/** The call's read tools: resolved when the call started (`registerCall`), else on its first turn. */
export function readToolsOf(s: Scope, call: CallState): Promise<FastModelTool[]> {
  call.readTools ??= resolveReadTools(s, call, TALKER_NAMES);
  return call.readTools;
}

/**
 * The call's system prompt, built once on its first turn from the agent as read then and what the
 * host gathered at `registerCall`, and the same string on every turn after it: the provider's prompt
 * cache matches it whole. Only the turn's note is new each turn.
 */
function promptOf(i: TurnInput): Promise<string> {
  i.call.prompt ??= agentOf(i).then((agent) => {
    // Instructions, memory, the team and the chat are the owner's or an agent's text: a secret
    // pasted there is masked all the same, piece by piece, before memory, team and chat are fenced.
    const redactor = i.s.ctx.services.maybe(Redact);
    const live = i.call.live;
    return systemPrompt({
      agentName: agent?.name ?? UNKNOWN_AGENT,
      instructions: agent?.instructions ?? "",
      memory: live.memory,
      team: live.team,
      chat: live.chat,
      ...(redactor ? { redact: (t: string) => redactor.redact(t) } : {}),
    });
  });
  return i.call.prompt;
}

async function messagesFor(
  i: TurnInput,
  items: Record<string, unknown>[],
): Promise<FastModelMessage[]> {
  const prompt = await promptOf(i);
  return [{ role: "system", content: prompt }, ...capMessages(toMessages(items))];
}

interface TurnRun {
  turnKey: string;
  /** ElevenLabs gone, or a retry took over. */
  stop: AbortSignal;
  writer: ResponsesWriter;
  settings: ModelSettings;
  started: number;
}

async function run(i: TurnInput, t: TurnRun, items: Record<string, unknown>[]): Promise<void> {
  const fastModel = fastModelOf(i.s);
  const [messages, readTools] = await Promise.all([messagesFor(i, items), readToolsOf(i.s, i.call)]);
  const pending = pendingWork(i.call);
  // Card titles, page names and approvals' names are the owner's text too: masked like the prompt,
  // name by name.
  const redactor = i.s.ctx.services.maybe(Redact);
  const screen = screenBlock(i.call.screen, redactor ? { redact: (t) => redactor.redact(t) } : {});
  const note = turnNote({
    screen,
    done: i.call.done,
    running: runningWork(i.call),
    finished: pending.work,
    waiting: pending.waiting,
    lastUser: lastUserText(messages),
    ...(redactor ? { redact: (t: string) => redactor.redact(t) } : {}),
  });
  if (note) messages.push(note);

  let ttftMs: number | null = null;
  const say = (delta: string) => {
    ttftMs ??= Date.now() - t.started;
    t.writer.say(delta);
  };
  const cut = new AbortController();
  const guard = startSlowGuard(() => {
    say(SLOW_MODEL_LINE);
    cut.abort();
  }, i.slowMs ?? SLOW_MODEL_MS);
  const onText = (delta: string) => {
    if (guard.fired || t.stop.aborted) return;
    guard.spoke();
    say(delta);
  };

  const outcome: RoundsOutcome = fastModel
    ? await converse({
        s: i.s,
        call: i.call,
        fastModel,
        handOff: i.handOff,
        stopWork: i.stopWork,
        settings: t.settings,
        messages,
        readTools,
        turnKey: t.turnKey,
        writer: t.writer,
        signal: AbortSignal.any([t.stop, cut.signal]),
        onText,
      })
    : {
        rounds: 0,
        tools: [],
        usage: { inputTokens: 0, outputTokens: 0 },
        failure: "no_service",
        detail: "no fast model",
        endCall: false,
      };
  guard.stop();
  if (t.stop.aborted) {
    t.writer.stop();
    return;
  }

  const failed = outcome.failure !== null && !guard.fired;
  if (failed) {
    i.s.ctx.log.warn(
      { conversationId: i.call.live.conversationId, code: outcome.failure, detail: outcome.detail },
      "elevenlabs: the fast model did not answer a call's turn",
    );
    if (!t.writer.text) say(lineFor(outcome.failure!));
  }
  t.writer.complete(outcome.usage);
  if (!failed && !guard.fired) {
    markDelivered(i.call, pending);
    if (outcome.endCall && !i.call.ended) emit(i.call, { type: "ending" });
  }
  const totalMs = Date.now() - t.started;
  emit(i.call, { type: "timing", ttftMs, totalMs });
  i.s.ctx.log.debug(
    {
      conversationId: i.call.live.conversationId,
      turnKey: t.turnKey,
      ttftMs,
      totalMs,
      rounds: outcome.rounds,
      tools: outcome.tools,
      slow: guard.fired,
      endCall: outcome.endCall,
    },
    "elevenlabs: call turn answered",
  );
}

/** Answers one request of a live call. The stream starts at once; the turn runs behind it. */
export function answerTurn(i: TurnInput): VoiceReply {
  const started = Date.now();
  const items = inputOf(i.body);
  writeOwnerLines(i.s, i.call, items);
  const settings = modelSettings(i.s.ctx.config);
  const tag = `${started.toString(36)}${randomBytes(4).toString("hex")}`;
  const writer = createResponsesWriter({
    id: `resp_${tag}`,
    model: settings.model,
    createdAt: Math.floor(started / 1000),
    messageId: `msg_${tag}`,
  });
  const silence = silenceOf(items);
  if (silence) {
    const pending = pendingWork(i.call);
    if (!pending.ids.length && !pending.approvalIds.length) {
      const skipTurn = silence === "silence" && offersSkipTurn(i.body);
      answerSilence(writer, { skipTurn, callId: `call_skip_${tag}` });
      i.s.ctx.log.debug(
        { conversationId: i.call.live.conversationId, silence, skipTurn },
        "elevenlabs: a turn of silence answered with silence",
      );
      return { contentType: "text/event-stream", body: writer.frames };
    }
    // News waiting: the turn goes on as the page's nudge.
    items.push({ role: "user", content: POLVO_DONE });
  }
  const turnKey = turnKeyOf(i.call.live.conversationId, items);
  const attempt = beginAttempt(i.call, turnKey);
  const stop = AbortSignal.any([i.signal, attempt.abort.signal]);
  // The page shows the agent thinking from now, not from its first word.
  emit(i.call, { type: "thinking" });
  const onStop = () => writer.stop();
  stop.addEventListener("abort", onStop, { once: true });
  if (stop.aborted) writer.stop();
  void run(i, { turnKey, stop, writer, settings, started }, items)
    .catch((err: unknown) => {
      i.s.ctx.log.error(
        { err, conversationId: i.call.live.conversationId },
        "elevenlabs: a call's turn failed",
      );
      // Still a whole answer, so ElevenLabs does not retry it into a dropped call.
      if (!writer.text) writer.say(LOST_LINE);
      writer.complete({ inputTokens: 0, outputTokens: 0 });
    })
    .finally(() => {
      stop.removeEventListener("abort", onStop);
      endAttempt(i.call, attempt);
      writeAgentLine(i.s, i.call, writer.text);
    });
  return { contentType: "text/event-stream", body: writer.frames };
}
