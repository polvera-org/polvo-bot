// Claude Code `--output-format stream-json --verbose --include-partial-messages` to normalised
// harness events. All knowledge of the stream format is in this file. Field names are pinned by
// the fixtures in test/fixtures, recorded from CLI 2.1.322 on 2026-11-10.
//
// What the CLI emits, in the order it matters here:
//   system/init            session_id, model, tools, mcp_servers, skills, plugins
//   system/status          status "requesting" | "compacting" | null (+ compact_result, compact_error)
//   system/compact_boundary compact_metadata { trigger: manual | auto, pre_tokens, post_tokens }
//   stream_event           raw API stream events; content_block_delta/text_delta are the text deltas
//   assistant              one per content block, the whole block; message.usage per API call
//   user                   tool_result blocks (the CLI also replays skill bodies, compaction
//                          summaries and local command output as user text: never shown)
//   rate_limit_event       ignored
//   result                 subtype success | error_max_turns | error_during_execution | ...,
//                          total_cost_usd (cumulative per conversation, across --resume),
//                          model_usage_since_last_result (this process only), usage (this process)
import { isAbsolute, relative } from "node:path";

import { MCP_SERVER_NAME, type HarnessDiff, type HarnessEvent } from "@polvo/kernel";

import { contextWindowOf } from "./models.js";
import { claudeStepKind } from "./step-kind.js";

const APP_TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;

export interface ClaudeStreamState {
  /** The id already reported (known before the first byte from `--session-id` or `--resume`). */
  conversationId: string | null;
  workdir: string;
  priorCostMicrousd: number;
  turns: number;
  model: string | null;
  contextLimit: number | null;
  /** Assistant message ids already counted as a turn. */
  messages: Set<string>;
  /** The index of the content block most recently started, per message id (partial messages). */
  openBlock: Map<string, number>;
  /** Blocks seen per message id when the stream has no partial messages. */
  blockCount: Map<string, number>;
  /** Tool calls started and not yet ended. */
  tools: Map<string, { name: string; summary: string }>;
  gotResult: boolean;
}

export function createStreamState(o: {
  conversationId: string | null;
  workdir: string;
  priorCostMicrousd: number;
  model?: string | null;
}): ClaudeStreamState {
  return {
    conversationId: o.conversationId,
    workdir: o.workdir,
    priorCostMicrousd: o.priorCostMicrousd,
    turns: 0,
    model: o.model ?? null,
    contextLimit: contextWindowOf(o.model),
    messages: new Set(),
    openBlock: new Map(),
    blockCount: new Map(),
    tools: new Map(),
    gotResult: false,
  };
}

type Rec = Record<string, unknown>;
const obj = (v: unknown): Rec | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const toMicro = (usd: number): number => Math.max(0, Math.round(usd * 1e6));

/**
 * The first line, never cut: the run log redacts a summary whole and then cuts it, and a cut here,
 * before redaction, could split a secret so its shape no longer matches.
 */
function firstLine(text: string): string {
  return text.split("\n")[0]!.trim();
}

/** `Write x.txt`, `Bash npm run build`. Paths inside the workdir are shown relative. */
export function toolSummary(name: string, input: unknown, workdir?: string | null): string {
  const i = obj(input) ?? {};
  const raw =
    i.file_path ??
    i.path ??
    i.notebook_path ??
    i.pattern ??
    i.command ??
    i.url ??
    i.query ??
    i.skill;
  let arg = typeof raw === "string" ? raw : "";
  if (arg && isAbsolute(arg) && workdir) {
    const rel = relative(workdir, arg);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) arg = rel;
  }
  const shown = name.startsWith(APP_TOOL_PREFIX) ? name.slice(APP_TOOL_PREFIX.length) : name;
  return firstLine(arg ? `${shown} ${arg}` : shown);
}

/**
 * The files a call changes, from its input: an Edit is one diff, a MultiEdit one per edit (same
 * path), a Write its new text only (the input has no old text). None for any other tool. The
 * input is complete at the start, so the cli never sends an update.
 */
function claudeDiff(name: string, input: unknown): HarnessDiff[] | undefined {
  const i = obj(input);
  const path = str(i?.file_path);
  if (!i || !path) return undefined;
  const edit = (e: Rec | null): HarnessDiff[] => {
    const oldText = str(e?.old_string);
    const newText = str(e?.new_string);
    return oldText !== null && newText !== null ? [{ path, oldText, newText }] : [];
  };
  let diff: HarnessDiff[] = [];
  if (name === "Edit") diff = edit(i);
  else if (name === "MultiEdit") diff = arr(i.edits).flatMap((e) => edit(obj(e)));
  else if (name === "Write") {
    const content = str(i.content);
    if (content !== null) diff = [{ path, newText: content }];
  }
  return diff.length ? diff : undefined;
}

/** A tool_result's text: its string content, or its text blocks joined. */
function resultText(content: unknown): string | null {
  if (typeof content === "string") return content;
  const texts = arr(content).flatMap((b) => {
    const block = obj(b);
    const text = block?.type === "text" ? str(block.text) : null;
    return text !== null ? [text] : [];
  });
  return texts.length ? texts.join("\n") : null;
}

/** Tokens one API call put in the context: everything it read plus what it wrote. */
function contextTokens(usage: Rec): number {
  return (
    num(usage.input_tokens) +
    num(usage.cache_read_input_tokens) +
    num(usage.cache_creation_input_tokens) +
    num(usage.output_tokens)
  );
}

function textMessageId(state: ClaudeStreamState, messageId: string): string {
  const open = state.openBlock.get(messageId);
  if (open !== undefined) return `${messageId}:${open}`;
  const n = state.blockCount.get(messageId) ?? 0;
  state.blockCount.set(messageId, n + 1);
  return `${messageId}:${n}`;
}

/** Ends every tool call still open, as failed. Keeps start and end paired however a run ends. */
export function closeOpenTools(state: ClaudeStreamState): HarnessEvent[] {
  const out: HarnessEvent[] = [];
  for (const [callId, t] of state.tools) {
    out.push({
      kind: "tool",
      callId,
      name: t.name,
      phase: "end",
      origin: originOf(t.name),
      summary: t.summary,
      ok: false,
    });
  }
  state.tools.clear();
  return out;
}

const originOf = (name: string): "app" | "harness" =>
  name.startsWith(APP_TOOL_PREFIX) ? "app" : "harness";

function mapStreamEvent(msg: Rec, state: ClaudeStreamState): HarnessEvent[] {
  const ev = obj(msg.event);
  const messageId = str(msg.api_message_id);
  if (!ev || !messageId) return [];
  if (ev.type === "content_block_start") {
    state.openBlock.set(messageId, num(ev.index));
    return [];
  }
  if (ev.type === "content_block_delta") {
    const delta = obj(ev.delta);
    if (delta?.type !== "text_delta") return [];
    const text = str(delta.text);
    if (!text) return [];
    return [{ kind: "text", messageId: `${messageId}:${num(ev.index)}`, text, delta: true }];
  }
  return [];
}

function mapAssistant(msg: Rec, state: ClaudeStreamState): HarnessEvent[] {
  const m = obj(msg.message);
  if (!m) return [];
  const out: HarnessEvent[] = [];
  const id = str(m.id) ?? `anon-${state.messages.size}`;
  if (!state.messages.has(id)) {
    state.messages.add(id);
    state.turns += 1;
    out.push({ kind: "turn", n: state.turns });
    const usage = obj(m.usage);
    if (usage)
      out.push({
        kind: "context",
        usedTokens: contextTokens(usage),
        limitTokens: state.contextLimit,
      });
  }
  for (const b of arr(m.content)) {
    const block = obj(b);
    if (!block) continue;
    if (block.type === "text") {
      const text = str(block.text) ?? "";
      if (text) out.push({ kind: "text", messageId: textMessageId(state, id), text, delta: false });
    } else if (block.type === "tool_use") {
      const callId = str(block.id);
      const name = str(block.name);
      if (!callId || !name || state.tools.has(callId)) continue;
      const summary = toolSummary(name, block.input, state.workdir);
      state.tools.set(callId, { name, summary });
      const diff = claudeDiff(name, block.input);
      out.push({
        kind: "tool",
        callId,
        name,
        phase: "start",
        origin: originOf(name),
        summary,
        input: block.input,
        stepKind: claudeStepKind(name),
        ...(diff ? { diff } : {}),
      });
    }
    // thinking blocks carry no readable text on current models: nothing to show.
  }
  return out;
}

function mapUser(msg: Rec, state: ClaudeStreamState): HarnessEvent[] {
  const out: HarnessEvent[] = [];
  for (const b of arr(obj(msg.message)?.content)) {
    const block = obj(b);
    if (block?.type !== "tool_result") continue;
    const callId = str(block.tool_use_id);
    const known = callId ? state.tools.get(callId) : undefined;
    if (!callId || !known) continue;
    state.tools.delete(callId);
    // The engine keeps a terminal call's output only. The cli reports no exit code.
    const text = resultText(block.content);
    out.push({
      kind: "tool",
      callId,
      name: known.name,
      phase: "end",
      origin: originOf(known.name),
      summary: known.summary,
      ok: block.is_error !== true,
      ...(text !== null ? { output: { text } } : {}),
    });
  }
  return out;
}

function mapSystem(msg: Rec, state: ClaudeStreamState): HarnessEvent[] {
  if (msg.subtype === "init") {
    const model = str(msg.model);
    if (model) {
      state.model = model;
      state.contextLimit = contextWindowOf(model) ?? state.contextLimit;
    }
    const id = str(msg.session_id);
    if (id && !state.conversationId) {
      state.conversationId = id;
      return [{ kind: "conversation", id }];
    }
    if (id && id !== state.conversationId)
      return [
        {
          kind: "error",
          message: `claude reported conversation ${id}, expected ${state.conversationId}`,
          fatal: false,
        },
      ];
    return [];
  }
  if (msg.subtype === "compact_boundary") {
    const meta = obj(msg.compact_metadata) ?? {};
    const out: HarnessEvent[] = [
      {
        kind: "compacted",
        trigger: meta.trigger === "manual" ? "manual" : "auto",
        ...(typeof meta.pre_tokens === "number"
          ? { preTokens: Math.max(0, Math.round(meta.pre_tokens)) }
          : {}),
        ...(typeof meta.post_tokens === "number"
          ? { postTokens: Math.max(0, Math.round(meta.post_tokens)) }
          : {}),
      },
    ];
    if (typeof meta.post_tokens === "number")
      out.push({
        kind: "context",
        usedTokens: Math.max(0, Math.round(meta.post_tokens)),
        limitTokens: state.contextLimit,
      });
    return out;
  }
  if (msg.subtype === "status" && msg.compact_result === "failed") {
    const why = str(msg.compact_error) ?? "unknown";
    return [
      { kind: "error", message: `claude could not compact its context (${why})`, fatal: false },
    ];
  }
  return [];
}

/** This process's cost: the per-process model usage when present, else total minus prior. */
function runCostMicrousd(msg: Rec, state: ClaudeStreamState): number | null {
  const since = obj(msg.model_usage_since_last_result);
  if (since) {
    let usd = 0;
    for (const v of Object.values(since)) usd += num(obj(v)?.costUSD);
    return toMicro(usd);
  }
  if (typeof msg.total_cost_usd === "number")
    return Math.max(0, toMicro(msg.total_cost_usd) - state.priorCostMicrousd);
  return null;
}

function mapResult(msg: Rec, state: ClaudeStreamState): HarnessEvent[] {
  state.gotResult = true;
  const out: HarnessEvent[] = closeOpenTools(state);
  for (const v of Object.values(obj(msg.modelUsage) ?? {})) {
    const window = num(obj(v)?.contextWindow);
    if (window > 0) state.contextLimit = window;
  }
  // Per-process model usage also counts calls the CLI makes on its own (a compaction summary);
  // `usage` covers only the conversation's turns.
  const since = obj(msg.model_usage_since_last_result);
  const usage = obj(msg.usage);
  if (since) {
    let inputTokens = 0;
    let outputTokens = 0;
    for (const v of Object.values(since)) {
      const m = obj(v) ?? {};
      inputTokens +=
        num(m.inputTokens) + num(m.cacheReadInputTokens) + num(m.cacheCreationInputTokens);
      outputTokens += num(m.outputTokens);
    }
    out.push({ kind: "usage", inputTokens, outputTokens, mode: "total" });
  } else if (usage) {
    out.push({
      kind: "usage",
      inputTokens:
        num(usage.input_tokens) +
        num(usage.cache_read_input_tokens) +
        num(usage.cache_creation_input_tokens),
      outputTokens: num(usage.output_tokens),
      mode: "total",
    });
  }
  const cost = runCostMicrousd(msg, state);
  if (cost !== null) out.push({ kind: "cost", microusd: cost, mode: "total", estimated: false });

  const ok = msg.subtype === "success" && msg.is_error !== true;
  const errors = arr(msg.errors).filter((e): e is string => typeof e === "string");
  const text = str(msg.result) ?? errors.join("; ");
  // is_error can be true with subtype success (not signed in, an API error): never call that a success.
  const subtype = str(msg.subtype);
  const stopReason = ok
    ? (str(msg.stop_reason) ?? "end_turn")
    : subtype && subtype !== "success"
      ? subtype
      : (str(msg.api_error_status) ?? "error");
  out.push({
    kind: "result",
    ok,
    text,
    stopReason,
    ...(typeof msg.num_turns === "number"
      ? { numTurns: Math.max(0, Math.round(msg.num_turns)) }
      : {}),
    ...(typeof msg.duration_ms === "number" ? { durationMs: Math.max(0, msg.duration_ms) } : {}),
  });
  return out;
}

/** One stream-json object to normalised events. `state` is per-run bookkeeping. */
export function mapClaudeMessage(message: unknown, state: ClaudeStreamState): HarnessEvent[] {
  const msg = obj(message);
  if (!msg || state.gotResult) return [];
  // Messages of a subagent (Task tool) belong to its own transcript, not to this run's.
  if (msg.parent_tool_use_id !== undefined && msg.parent_tool_use_id !== null) return [];
  switch (msg.type) {
    case "system":
      return mapSystem(msg, state);
    case "stream_event":
      return mapStreamEvent(msg, state);
    case "assistant":
      return mapAssistant(msg, state);
    case "user":
      return mapUser(msg, state);
    case "result":
      return mapResult(msg, state);
    default:
      return [];
  }
}
