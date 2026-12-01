// cursor-agent `-p --output-format stream-json` to normalised harness events. All knowledge of the
// stream format is in this file.
//
// Sources, since no run could be recorded (the CLI on this machine is signed out):
// - The print-mode writer in the 2025.09.12 bundle (`hU` in chat-*.js): `system/init` with
//   session_id and the model's display name, `user` echoing the prompt, ONE `assistant` LINE PER
//   TEXT DELTA (no timestamp_ms), `tool_call` `started` / `completed` carrying the tool call's
//   JSON, and on success one `result` (`subtype: success`, `is_error: false`, `result` = all text,
//   `duration_ms`, `session_id`, `request_id?`). On failure it writes to stderr and exits non-zero
//   with no result line. No usage, no cost, no thinking.
// - Cursor's output-format page (2026): newer CLIs emit one `assistant` line per complete message
//   between tool calls, and with `--stream-partial-output` a delta line (timestamp_ms, no
//   model_call_id), a flush before a tool call (timestamp_ms and model_call_id) and a final flush
//   (neither). Both flushes repeat text already sent.
// Text is therefore buffered and closed (delta: false) at the next tool call or the result, which
// is right for both shapes; real deltas are passed on only when `partialOutput` is on.
//
// Tool calls are protobuf JSON: `{ "<kind>ToolCall": { args, result: { success | failure |
// rejected | timeout | spawnError | error: {...} } } }`, or `{ function: { name, arguments } }`.
import { isAbsolute, relative } from "node:path";

import { MCP_SERVER_NAME, type HarnessEvent } from "@polvo/kernel";

const APP_TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;

export interface CursorStreamState {
  /** Reported already (known before the first byte on resume, else from system/init). */
  conversationId: string | null;
  workdir: string;
  /** Pass `--stream-partial-output` deltas on as `text` deltas. */
  partialOutput: boolean;
  turns: number;
  /** A model call is in progress: its text or tool calls were seen and no tool has finished. */
  inTurn: boolean;
  /** Index of the text message being built. */
  segment: number;
  buffer: string;
  tools: Map<string, { name: string; summary: string }>;
  gotResult: boolean;
  /**
   * A resumed run reported another chat than the one it was asked to continue: fatal, and the
   * rest of the stream is dropped (the harness stops the child).
   */
  chatMismatch: boolean;
  /** Error lines the CLI wrote on stdout (plain text or an `error` message), newest last, max 5. */
  errorLines: string[];
}

export function createStreamState(o: {
  conversationId: string | null;
  workdir: string;
  partialOutput?: boolean;
}): CursorStreamState {
  return {
    conversationId: o.conversationId,
    workdir: o.workdir,
    partialOutput: o.partialOutput ?? false,
    turns: 0,
    inTurn: false,
    segment: 0,
    buffer: "",
    tools: new Map(),
    gotResult: false,
    chatMismatch: false,
    errorLines: [],
  };
}

type Rec = Record<string, unknown>;
const obj = (v: unknown): Rec | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * The first line, never cut: the run log redacts a summary whole and then cuts it, and a cut here,
 * before redaction, could split a secret so its shape no longer matches.
 */
function firstLine(text: string): string {
  return text.split("\n")[0]!.trim();
}

const TOOL_NAMES: Record<string, string> = {
  read: "Read",
  write: "Write",
  edit: "Edit",
  delete: "Delete",
  shell: "Shell",
  grep: "Grep",
  glob: "Glob",
  ls: "List",
  semSearch: "Search",
  readLints: "Lints",
  updateTodos: "Todo",
  todo: "Todo",
  webFetch: "WebFetch",
  webSearch: "WebSearch",
};

export interface CursorTool {
  name: string;
  input: unknown;
  /** The `result` object, when the line has one. */
  result: Rec | null;
}

/** The tool inside a `tool_call` value. */
export function toolOf(toolCall: unknown): CursorTool | null {
  const tc = obj(toolCall);
  if (!tc) return null;
  const fn = obj(tc.function);
  if (fn) {
    const name = str(fn.name) ?? "tool";
    const raw = fn.arguments;
    let input: unknown = raw;
    if (typeof raw === "string") {
      try {
        input = JSON.parse(raw);
      } catch {
        // ignore: arguments that are not JSON are shown as the CLI sent them
        input = raw;
      }
    }
    return { name, input, result: obj(fn.result) };
  }
  const key = Object.keys(tc).find((k) => k.endsWith("ToolCall"));
  if (!key) return null;
  const value = obj(tc[key]) ?? {};
  const args = value.args;
  const kind = key.slice(0, -"ToolCall".length);
  if (kind === "mcp") {
    const a = obj(args) ?? {};
    const server = str(a.providerIdentifier) ?? str(a.serverName) ?? "mcp";
    const tool = str(a.toolName) ?? str(a.name) ?? "tool";
    return { name: `mcp__${server}__${tool}`, input: a.args ?? args, result: obj(value.result) };
  }
  const name = TOOL_NAMES[kind] ?? kind.charAt(0).toUpperCase() + kind.slice(1);
  return { name, input: args, result: obj(value.result) };
}

const FAILED = ["failure", "error", "rejected", "timeout", "spawnError", "permissionDenied"];

/** Whether a completed tool worked: `success` yes, a failure case no, nothing known yes. */
export function toolOk(result: Rec | null): boolean {
  if (!result) return true;
  if ("success" in result) return true;
  return !FAILED.some((k) => k in result);
}

/** `Write x.txt`, `Shell npm run build`. Paths inside the workdir are shown relative. */
export function toolSummary(name: string, input: unknown, workdir?: string | null): string {
  const i = obj(input) ?? {};
  const raw =
    i.path ?? i.filePath ?? i.command ?? i.pattern ?? i.globPattern ?? i.query ?? i.url ?? i.uri;
  let arg = typeof raw === "string" ? raw : "";
  if (arg && isAbsolute(arg) && workdir) {
    const rel = relative(workdir, arg);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) arg = rel;
  }
  const shown = name.startsWith(APP_TOOL_PREFIX) ? name.slice(APP_TOOL_PREFIX.length) : name;
  return firstLine(arg ? `${shown} ${arg}` : shown);
}

const originOf = (name: string): "app" | "harness" =>
  name.startsWith(APP_TOOL_PREFIX) ? "app" : "harness";

function messageId(state: CursorStreamState): string {
  return `${state.conversationId ?? "cursor"}:${state.segment}`;
}

function startTurn(state: CursorStreamState): HarnessEvent[] {
  if (state.inTurn) return [];
  state.inTurn = true;
  state.turns += 1;
  return [{ kind: "turn", n: state.turns }];
}

/** Closes the text message being built, if any. */
export function closeText(state: CursorStreamState): HarnessEvent[] {
  if (!state.buffer) return [];
  const ev: HarnessEvent = {
    kind: "text",
    messageId: messageId(state),
    text: state.buffer,
    delta: false,
  };
  state.buffer = "";
  state.segment += 1;
  return [ev];
}

/** Ends every tool call still open, as failed. Keeps start and end paired however a run ends. */
export function closeOpenTools(state: CursorStreamState): HarnessEvent[] {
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

const textOf = (msg: Rec): string =>
  arr(obj(msg.message)?.content)
    .map((b) => {
      const block = obj(b);
      return block?.type === "text" ? (str(block.text) ?? "") : "";
    })
    .join("");

function mapAssistant(msg: Rec, state: CursorStreamState): HarnessEvent[] {
  const text = textOf(msg);
  const out = startTurn(state);
  if (state.partialOutput) {
    const isDelta = "timestamp_ms" in msg && !("model_call_id" in msg);
    if (isDelta) {
      if (text) {
        state.buffer += text;
        out.push({ kind: "text", messageId: messageId(state), text, delta: true });
      }
      return out;
    }
    // A flush repeats what the deltas carried; it only matters when no delta came.
    if (!state.buffer) state.buffer = text;
    return [...out, ...closeText(state)];
  }
  state.buffer += text;
  return out;
}

function mapToolCall(msg: Rec, state: CursorStreamState): HarnessEvent[] {
  const callId = str(msg.call_id);
  const tool = toolOf(msg.tool_call);
  if (!callId || !tool) return [];
  if (msg.subtype === "started") {
    if (state.tools.has(callId)) return [];
    const out = [...closeText(state), ...startTurn(state)];
    const summary = toolSummary(tool.name, tool.input, state.workdir);
    state.tools.set(callId, { name: tool.name, summary });
    out.push({
      kind: "tool",
      callId,
      name: tool.name,
      phase: "start",
      origin: originOf(tool.name),
      summary,
      ...(tool.input !== undefined ? { input: tool.input } : {}),
    });
    return out;
  }
  if (msg.subtype === "completed") {
    const known = state.tools.get(callId);
    if (!known) return [];
    state.tools.delete(callId);
    // The model is called again with the tool's result: the next text or tool is a new turn.
    if (state.tools.size === 0) state.inTurn = false;
    return [
      {
        kind: "tool",
        callId,
        name: known.name,
        phase: "end",
        origin: originOf(known.name),
        summary: known.summary,
        ok: toolOk(tool.result),
      },
    ];
  }
  return [];
}

/**
 * How the fatal error begins when a resumed run reports another chat id than the one it was given.
 * That chat has neither the instructions nor the earlier turns (both go only into a new chat), so
 * the run must not go on in it: the engine starts over fresh, with the record.
 */
export const CHAT_MISMATCH = "cursor-agent reported chat";

function mapSystem(msg: Rec, state: CursorStreamState): HarnessEvent[] {
  if (msg.subtype !== "init") return [];
  const id = str(msg.session_id);
  if (id && !state.conversationId) {
    state.conversationId = id;
    return [{ kind: "conversation", id }];
  }
  if (id && id !== state.conversationId) {
    state.chatMismatch = true;
    return [
      {
        kind: "error",
        message: `${CHAT_MISMATCH} ${id}, expected ${state.conversationId}`,
        fatal: true,
      },
    ];
  }
  return [];
}

function mapResult(msg: Rec, state: CursorStreamState): HarnessEvent[] {
  state.gotResult = true;
  const out = [...closeOpenTools(state), ...closeText(state)];
  const ok = msg.subtype === "success" && msg.is_error !== true;
  const subtype = str(msg.subtype);
  out.push({
    kind: "result",
    ok,
    text: str(msg.result) ?? "",
    stopReason: ok ? "end_turn" : subtype && subtype !== "success" ? subtype : "error",
    ...(state.turns > 0 ? { numTurns: state.turns } : {}),
    ...(typeof msg.duration_ms === "number" ? { durationMs: Math.max(0, msg.duration_ms) } : {}),
  });
  return out;
}

/** One stream-json object to normalised events. `state` is per-run bookkeeping. */
export function mapCursorMessage(message: unknown, state: CursorStreamState): HarnessEvent[] {
  const msg = obj(message);
  if (!msg || state.gotResult || state.chatMismatch) return [];
  switch (msg.type) {
    case "system":
      return mapSystem(msg, state);
    case "assistant":
      return mapAssistant(msg, state);
    case "tool_call":
      return mapToolCall(msg, state);
    case "result":
      return mapResult(msg, state);
    case "error":
      noteErrorLine(
        state,
        str(msg.message) ?? str(msg.error) ?? str(obj(msg.error)?.message) ?? "",
      );
      return [];
    default:
      // `user` echoes the prompt; anything newer is ignored.
      return [];
  }
}

/** Events at the end of a run that ended without a result: open tools and held text. */
export function flushStream(state: CursorStreamState): HarnessEvent[] {
  if (state.gotResult) return [];
  return [...closeOpenTools(state), ...closeText(state)];
}

// Why a run ended without a result. cursor-agent 2026.11 prints plain lines such as
// "NonRetriableError: Provider Error ..." or the workspace-trust prompt and exits 1, which the
// kernel reports only as "exited without a result (code 1)". The detail is cleaned before it is
// shown: no ANSI, the run's key and anything token-shaped replaced, at most 300 characters.

// eslint-disable-next-line no-control-regex
const ANSI_ESC = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g;
const ERRORISH = /error|failed|denied|refused|trust|not allowed|invalid|unauthori[sz]ed|forbidden/i;
const TOKENISH = /\b(?:key|sk|crsr)[_-][A-Za-z0-9_-]{8,}|\b[A-Za-z0-9+_=]{32,}/g;
const DETAIL_CAP = 300;

const cleanLine = (line: string): string => line.replace(ANSI_ESC, "").replace(/\s+/g, " ").trim();

/** Keeps an error-looking stdout line (plain text or an `error` message) for the failure detail. */
export function noteErrorLine(state: CursorStreamState, line: string): void {
  const l = cleanLine(line);
  if (!l || !ERRORISH.test(l)) return;
  state.errorLines.push(l);
  if (state.errorLines.length > 5) state.errorLines.shift();
}

/**
 * A short, secret-free reason for a run that ended without a result: the last error lines from
 * stdout, then the last lines of stderr. Null when there is nothing to say.
 */
export function noResultDetail(o: {
  errorLines: string[];
  stderrTail: string;
  secrets?: string[];
}): string | null {
  const stderr = o.stderrTail.split("\n").map(cleanLine).filter(Boolean).slice(-3);
  const lines = [...new Set([...o.errorLines.slice(-3).map(cleanLine), ...stderr])].filter(Boolean);
  if (lines.length === 0) return null;
  let text = lines.join(" | ");
  for (const s of o.secrets ?? []) if (s) text = text.split(s).join("[redacted]");
  text = text.replace(TOKENISH, "[redacted]");
  return text.length > DETAIL_CAP ? `${text.slice(0, DETAIL_CAP - 1)}…` : text;
}
