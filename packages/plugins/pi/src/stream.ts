// pi `--mode rpc` events to normalised harness events. Pure: one record in, events out, per-run
// bookkeeping in the state. All knowledge of pi's event shapes is in this file; they are pi
// 1.8.0's (`docs/json.md`, `docs/message-types.md` and `dist/core/tools` of the pinned package).
//
// What matters, in order:
//   turn_start            one assistant turn
//   message_start/_end    messages of every role; only `assistant` is the agent's. message_end is
//                         the authoritative message and the only place usage is read (a
//                         message_update's usage can stay zero until the end)
//   message_update        `assistantMessageEvent` deltas: text_delta is streamed text
//   tool_execution_*      a tool call; a call pi's gate blocked ends isError with no durationMs
//   compaction_end        pi compacted its own context
//   agent_end             one low-level run ended: NOT the end (retries, compaction, queued
//                         messages can follow)
//   agent_settled         nothing more will happen on its own: the end
// RPC responses and extension UI requests are the driver's, not this mapper's.
import { isAbsolute, relative } from "node:path";

import { mcpToolName, type HarnessDiff, type HarnessEvent } from "@polvo/kernel";

import { piStepKind } from "./step-kind.js";

const APP_PREFIX = mcpToolName("");

export interface PiStreamState {
  /** Prefix of every message id, so ids never repeat across runs of one conversation. */
  runId: string;
  workdir: string;
  turns: number;
  /** Assistant messages started; the current one's number is part of its text ids. */
  messages: number;
  /** Whether the current assistant message is still open (started, not ended). */
  messageOpen: boolean;
  /** The text of the last assistant message that ended. */
  lastText: string;
  lastStopReason: string | null;
  /** The last error pi reported: a failed message, or a retry that gave up. */
  lastError: string | null;
  /** Tool calls started and not yet ended. */
  tools: Map<string, { name: string; summary: string }>;
  /** Tool calls already ended: a second end of one call is dropped. */
  ended: Set<string>;
  done: boolean;
  /** The model's context window, when known: the limit of the `context` a compaction reports. */
  contextLimit: number | null;
  /** A `compact` run: its one compaction is reported once, from the event or from the answer. */
  manualCompact: boolean;
  /** A compaction was reported (`compacted` emitted). */
  compactedEmitted: boolean;
}

export function createPiStreamState(o: { runId: string; workdir: string }): PiStreamState {
  return {
    runId: o.runId,
    workdir: o.workdir,
    turns: 0,
    messages: 0,
    messageOpen: false,
    lastText: "",
    lastStopReason: null,
    lastError: null,
    tools: new Map(),
    ended: new Set(),
    done: false,
    contextLimit: null,
    manualCompact: false,
    compactedEmitted: false,
  };
}

type Rec = Record<string, unknown>;
const obj = (v: unknown): Rec | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const originOf = (name: string): "app" | "harness" =>
  name.startsWith(APP_PREFIX) ? "app" : "harness";

/** Stopped by the run itself, not by an error or a cancel. */
const ENDED_WELL = new Set(["stop", "length", "toolUse", "endTurn"]);

/**
 * The first line, never cut: the run log redacts a summary whole and then cuts it, and a cut here,
 * before redaction, could split a secret so its shape no longer matches.
 */
const firstLine = (text: string): string => text.split("\n")[0]!.trim();

/** `edit src/a.ts`, `bash npm test`, `wait`. Paths inside the workdir are shown relative. */
export function piToolSummary(name: string, args: unknown, workdir?: string | null): string {
  const a = obj(args) ?? {};
  const raw = a.command ?? a.path ?? a.pattern;
  let arg = typeof raw === "string" ? raw : "";
  // grep's pattern says more than its folder.
  if (name === "grep" && typeof a.pattern === "string") arg = a.pattern;
  if (arg && isAbsolute(arg) && workdir) {
    const rel = relative(workdir, arg);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) arg = rel;
  }
  const shown = name.startsWith(APP_PREFIX) ? name.slice(APP_PREFIX.length) : name;
  return firstLine(arg ? `${shown} ${arg}` : shown);
}

/** The files a call changes: an edit is one diff per replacement, a write its new text only. */
function piDiff(name: string, args: unknown): HarnessDiff[] | undefined {
  const a = obj(args);
  const path = str(a?.path);
  if (!a || !path) return undefined;
  const one = (e: Rec | null): HarnessDiff[] => {
    const oldText = str(e?.oldText);
    const newText = str(e?.newText);
    return oldText !== null && newText !== null ? [{ path, oldText, newText }] : [];
  };
  let diff: HarnessDiff[] = [];
  // pi also accepts one replacement at the top level (`isSingleEditInput` in its edit tool).
  if (name === "edit") diff = Array.isArray(a.edits) ? a.edits.flatMap((e) => one(obj(e))) : one(a);
  else if (name === "write") {
    const content = str(a.content);
    if (content !== null) diff = [{ path, newText: content }];
  }
  return diff.length ? diff : undefined;
}

/** A content array's text blocks, joined. */
function textOf(content: unknown, sep = "\n"): string | null {
  const texts = arr(content).flatMap((b) => {
    const block = obj(b);
    const text = block?.type === "text" ? str(block.text) : null;
    return text !== null ? [text] : [];
  });
  return texts.length ? texts.join(sep) : null;
}

const messageId = (state: PiStreamState, contentIndex: number) =>
  `${state.runId}:${state.messages}:${contentIndex}`;

function openMessage(state: PiStreamState): void {
  state.messages += 1;
  state.messageOpen = true;
}

function mapMessageStart(msg: Rec, state: PiStreamState): HarnessEvent[] {
  const m = obj(msg.message);
  if (m?.role !== "assistant") return [];
  openMessage(state);
  return [];
}

function mapMessageUpdate(msg: Rec, state: PiStreamState): HarnessEvent[] {
  const ev = obj(msg.assistantMessageEvent);
  if (ev?.type !== "text_delta") return [];
  const text = str(ev.delta);
  if (!text) return [];
  if (!state.messageOpen) openMessage(state);
  return [{ kind: "text", messageId: messageId(state, num(ev.contentIndex)), text, delta: true }];
}

function mapMessageEnd(msg: Rec, state: PiStreamState): HarnessEvent[] {
  const m = obj(msg.message);
  if (m?.role !== "assistant") return [];
  if (!state.messageOpen) openMessage(state);
  state.messageOpen = false;
  const out: HarnessEvent[] = [];
  arr(m.content).forEach((b, i) => {
    const block = obj(b);
    const text = block?.type === "text" ? str(block.text) : null;
    if (text) out.push({ kind: "text", messageId: messageId(state, i), text, delta: false });
  });
  const u = obj(m.usage) ?? {};
  const inputTokens = num(u.input) + num(u.cacheRead) + num(u.cacheWrite);
  const outputTokens = num(u.output);
  if (inputTokens > 0 || outputTokens > 0)
    out.push({ kind: "usage", inputTokens, outputTokens, mode: "delta" });
  state.lastText = textOf(m.content, "") ?? "";
  state.lastStopReason = str(m.stopReason);
  const error = str(m.errorMessage);
  if (error) state.lastError = error;
  return out;
}

function startTool(
  state: PiStreamState,
  callId: string,
  name: string,
  args: unknown,
): HarnessEvent {
  const summary = piToolSummary(name, args, state.workdir);
  state.tools.set(callId, { name, summary });
  const diff = piDiff(name, args);
  return {
    kind: "tool",
    callId,
    name,
    phase: "start",
    origin: originOf(name),
    summary,
    ...(args !== undefined ? { input: args } : {}),
    stepKind: piStepKind(name),
    ...(diff ? { diff } : {}),
  };
}

function mapToolStart(msg: Rec, state: PiStreamState): HarnessEvent[] {
  const callId = str(msg.toolCallId);
  const name = str(msg.toolName);
  if (!callId || !name || state.tools.has(callId)) return [];
  return [startTool(state, callId, name, msg.args)];
}

function mapToolEnd(msg: Rec, state: PiStreamState): HarnessEvent[] {
  const callId = str(msg.toolCallId);
  const name = str(msg.toolName);
  if (!callId || state.ended.has(callId)) return [];
  const out: HarnessEvent[] = [];
  let known = state.tools.get(callId);
  if (!known) {
    // An end without its start (pi always sends both; a lost line must not leave a lone end).
    if (!name) return [];
    out.push(startTool(state, callId, name, msg.args));
    known = state.tools.get(callId)!;
  }
  state.tools.delete(callId);
  state.ended.add(callId);
  const result = obj(msg.result);
  const text = textOf(result?.content);
  const exit = obj(result?.structuredContent)?.exit_code;
  out.push({
    kind: "tool",
    callId,
    name: known.name,
    phase: "end",
    origin: originOf(known.name),
    summary: known.summary,
    ok: msg.isError !== true,
    ...(text !== null
      ? { output: { text, ...(typeof exit === "number" ? { exitCode: exit } : {}) } }
      : {}),
  });
  return out;
}

/** A token count pi reported, whole and not below zero; null for anything else. */
const tokens = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : null;

/**
 * What a finished compaction means, from pi's `result` (the `compaction_end` event's, or the
 * answer of the `compact` command): `compacted` with the size before and, estimated by pi, after;
 * the context after; and the tokens its summary request used.
 */
export function mapCompactionResult(
  result: Rec,
  trigger: "auto" | "manual",
  state: PiStreamState,
): HarnessEvent[] {
  const before = tokens(result.tokensBefore);
  const after = tokens(result.estimatedTokensAfter);
  state.compactedEmitted = true;
  const out: HarnessEvent[] = [
    {
      kind: "compacted",
      trigger,
      ...(before !== null ? { preTokens: before } : {}),
      ...(after !== null ? { postTokens: after, postTokensEstimated: true } : {}),
    },
  ];
  if (after !== null) out.push({ kind: "context", usedTokens: after, limitTokens: state.contextLimit });
  const u = obj(result.usage);
  if (u) {
    const cacheRead = num(u.cacheRead);
    const cacheWrite = num(u.cacheWrite);
    const inputTokens = num(u.input) + cacheRead + cacheWrite;
    const outputTokens = num(u.output);
    if (inputTokens > 0 || outputTokens > 0)
      out.push({
        kind: "usage",
        inputTokens,
        outputTokens,
        ...(cacheRead > 0 ? { cacheReadTokens: cacheRead } : {}),
        ...(cacheWrite > 0 ? { cacheWriteTokens: cacheWrite } : {}),
        mode: "delta",
      });
  }
  return out;
}

function mapCompactionEnd(msg: Rec, state: PiStreamState): HarnessEvent[] {
  const result = obj(msg.result);
  if (result) {
    // The `compact` command's answer may have said it already.
    if (state.manualCompact && state.compactedEmitted) return [];
    return mapCompactionResult(result, msg.reason === "manual" ? "manual" : "auto", state);
  }
  const why = str(msg.errorMessage);
  if (msg.aborted === true || !why) return [];
  return [{ kind: "error", message: `pi could not compact its context (${why})`, fatal: false }];
}

/** Ends every tool call still open, as failed. Keeps start and end paired however a run ends. */
export function closeOpenTools(state: PiStreamState): HarnessEvent[] {
  const out: HarnessEvent[] = [];
  for (const [callId, t] of state.tools)
    out.push({
      kind: "tool",
      callId,
      name: t.name,
      phase: "end",
      origin: originOf(t.name),
      summary: t.summary,
      ok: false,
    });
  state.tools.clear();
  return out;
}

function mapSettled(msg: Rec, state: PiStreamState): HarnessEvent[] {
  state.done = true;
  const out = closeOpenTools(state);
  const aborted = msg.aborted === true;
  const stop = aborted ? "aborted" : (state.lastStopReason ?? "no_reply");
  const ok = !aborted && ENDED_WELL.has(stop);
  const text = state.lastText || (ok ? "" : (state.lastError ?? ""));
  out.push({ kind: "result", ok, text, stopReason: stop, numTurns: state.turns });
  return out;
}

/** One RPC record to normalised events. `state` is per-run bookkeeping. */
export function mapPiEvent(record: unknown, state: PiStreamState): HarnessEvent[] {
  const msg = obj(record);
  if (!msg || state.done) return [];
  switch (msg.type) {
    case "turn_start":
      state.turns += 1;
      return [{ kind: "turn", n: state.turns }];
    case "message_start":
      return mapMessageStart(msg, state);
    case "message_update":
      return mapMessageUpdate(msg, state);
    case "message_end":
      return mapMessageEnd(msg, state);
    case "tool_execution_start":
      return mapToolStart(msg, state);
    case "tool_execution_end":
      return mapToolEnd(msg, state);
    case "compaction_end":
      return mapCompactionEnd(msg, state);
    case "auto_retry_end":
      if (msg.success === false && str(msg.finalError)) state.lastError = str(msg.finalError);
      return [];
    case "agent_settled":
      return mapSettled(msg, state);
    default:
      return [];
  }
}
