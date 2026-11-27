// ACP `session/update` → HarnessEvent (design §3.3). Lenient on purpose: an unknown update kind,
// extra fields and snake_case duplicates are ignored, never fatal. The state is per run and holds
// the open tool calls (merged with their updates, so the bridge sees the same view), the current
// message, the reply so far, and the last denial (for an empty turn that ends on it).
import { clip, isRecord } from "@polvo/base";
import type { HarnessEvent, RunRequest } from "@polvo/kernel";

import type { AcpProfile, ToolCallView } from "./profile.js";

interface OpenTool {
  view: ToolCallView;
  name: string;
  started: boolean;
  ended: boolean;
}

export interface EventState {
  tools: Map<string, OpenTool>;
  /** The id given to the current text message: the agent's own, or `m<n>`. */
  messageN: number;
  /** Tool calls so far; ACP has no model-turn event (design §3.3). */
  turns: number;
  /** The reply: text since the last tool call. */
  text: string;
  /** Set when a permission request was refused; cleared by text that follows it. */
  deniedLast: string | null;
}

export const createEventState = (): EventState => ({
  tools: new Map(),
  messageN: 1,
  turns: 0,
  text: "",
  deniedLast: null,
});

const SUMMARY_MAX = 200;

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** The first string of `keys` in `o`: camelCase first, then the snake_case some agents send. */
function pick(o: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = str(o[k]);
    if (v !== undefined) return v;
  }
  return undefined;
}

/** The `diff` content of a tool call (`content: [{ type: "diff", path, oldText, newText }]`). */
function diffOf(content: unknown): ToolCallView["diff"] | undefined {
  if (!Array.isArray(content)) return undefined;
  for (const c of content) {
    if (!isRecord(c) || c.type !== "diff") continue;
    const path = str(c.path);
    const newText = pick(c, "newText", "new_text");
    if (path === undefined || newText === undefined) continue;
    const oldText = pick(c, "oldText", "old_text");
    return { path, newText, ...(oldText !== undefined ? { oldText } : {}) };
  }
  return undefined;
}

/** The path of every `diff` content of a tool call; "" for one whose path is not a string. */
function diffPathsOf(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((c) => (isRecord(c) && c.type === "diff" ? [str(c.path) ?? ""] : []));
}

/** `prev` with the fields `raw` carries (a tool_call, a tool_call_update, a request's toolCall). */
export function mergeView(prev: ToolCallView | undefined, raw: Record<string, unknown>): ToolCallView {
  const view: ToolCallView = prev
    ? { ...prev }
    : { toolCallId: pick(raw, "toolCallId", "tool_call_id") ?? "", title: "", kind: "other" };
  const title = str(raw.title);
  if (title) view.title = title;
  const kind = str(raw.kind);
  if (kind) view.kind = kind;
  const rawInput = raw.rawInput ?? raw.raw_input;
  if (isRecord(rawInput)) view.rawInput = rawInput;
  if (isRecord(raw._meta)) view.meta = { ...view.meta, ...raw._meta };
  const name = str(raw.name);
  if (name) view.name = name;
  if (Array.isArray(raw.locations)) {
    const locations = raw.locations.flatMap((l) => (isRecord(l) && str(l.path) ? [{ path: l.path as string }] : []));
    if (locations.length) view.locations = locations;
  }
  const diff = diffOf(raw.content);
  if (diff) view.diff = diff;
  const diffPaths = diffPathsOf(raw.content);
  if (diffPaths.length) view.diffPaths = [...new Set([...(prev?.diffPaths ?? []), ...diffPaths])];
  return view;
}

/** The view of an open (or ended) tool call, for the bridge. */
export const toolView = (state: EventState, id: string): ToolCallView | undefined =>
  state.tools.get(id)?.view;

/**
 * The mode a `current_mode_update` or a mode `config_option_update` reports, or null. Fed to the
 * hardening check (`session.ts`), never turned into an event.
 */
export function modeOf(update: Record<string, unknown>): string | null {
  const kind = pick(update, "sessionUpdate", "session_update");
  if (kind === "current_mode_update") return pick(update, "currentModeId", "current_mode_id") ?? null;
  if (kind !== "config_option_update") return null;
  const options = update.configOptions ?? update.config_options;
  if (!Array.isArray(options)) return null;
  for (const o of options) {
    if (!isRecord(o) || (o.id !== "mode" && o.category !== "mode")) continue;
    return pick(o, "currentValue", "current_value") ?? null;
  }
  return null;
}

interface MapInput {
  update: Record<string, unknown>;
  state: EventState;
  profile: AcpProfile;
  req: RunRequest;
}

/** One update → the events it means. Unknown kinds give none. */
export function mapUpdate(i: MapInput): HarnessEvent[] {
  const kind = pick(i.update, "sessionUpdate", "session_update");
  switch (kind) {
    case "agent_message_chunk":
      return textEvents(i);
    case "tool_call":
    case "tool_call_update":
      return toolEvents(i);
    case "usage_update":
      return usageEvents(i);
    default:
      return [];
  }
}

function textEvents({ update, state, profile }: MapInput): HarnessEvent[] {
  const content = update.content;
  if (!isRecord(content) || content.type !== "text") return [];
  const text = str(content.text);
  if (!text || profile.noise?.(text)) return [];
  state.text += text;
  state.deniedLast = null;
  const messageId = pick(update, "messageId", "message_id") ?? `m${state.messageN}`;
  return [{ kind: "text", messageId, text, delta: true }];
}

function startEvents(tool: OpenTool, state: EventState, profile: AcpProfile): HarnessEvent[] {
  tool.started = true;
  state.turns += 1;
  // The next text is a new message, and the reply starts over after a tool call.
  state.messageN += 1;
  state.text = "";
  const { view } = tool;
  const start: HarnessEvent = {
    kind: "tool",
    callId: view.toolCallId,
    name: tool.name,
    phase: "start",
    origin: profile.appTool(view) ? "app" : "harness",
    summary: clip(view.title || tool.name, SUMMARY_MAX),
    ...(view.rawInput ? { input: view.rawInput } : {}),
  };
  return [{ kind: "turn", n: state.turns }, start];
}

function endEvent(tool: OpenTool, profile: AcpProfile, ok: boolean): HarnessEvent {
  tool.ended = true;
  const { view } = tool;
  return {
    kind: "tool",
    callId: view.toolCallId,
    name: tool.name,
    phase: "end",
    origin: profile.appTool(view) ? "app" : "harness",
    summary: clip(view.title || tool.name, SUMMARY_MAX),
    ok,
  };
}

function toolEvents({ update, state, profile }: MapInput): HarnessEvent[] {
  const id = pick(update, "toolCallId", "tool_call_id");
  if (!id) return [];
  const known = state.tools.get(id);
  const view = mergeView(known?.view, update);
  const tool: OpenTool = known ?? { view, name: "", started: false, ended: false };
  tool.view = view;
  state.tools.set(id, tool);
  const out: HarnessEvent[] = [];
  if (!tool.started) {
    // The name is fixed at start: the end must carry the same one.
    tool.name = profile.describe(view).toolName || view.kind || "tool";
    out.push(...startEvents(tool, state, profile));
  }
  const status = str(update.status);
  if (!tool.ended && (status === "completed" || status === "failed"))
    out.push(endEvent(tool, profile, status === "completed"));
  return out;
}

const count = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;

function usageEvents({ update, profile, req }: MapInput): HarnessEvent[] {
  const out: HarnessEvent[] = [];
  const used = count(update.used);
  if (used !== null) {
    const size = count(update.size);
    out.push({ kind: "context", usedTokens: used, limitTokens: size ? size : null });
  }
  const usd = profile.cost?.(update, req) ?? null;
  if (usd !== null && Number.isFinite(usd))
    out.push({ kind: "cost", microusd: Math.max(0, Math.round(usd * 1e6)), mode: "total", estimated: false });
  return out;
}

/** The `end` with `ok: false` of one started call, whatever its own update said (a watch kill). */
export function failTool(state: EventState, profile: AcpProfile, id: string): HarnessEvent[] {
  const tool = state.tools.get(id);
  return tool?.started ? [endEvent(tool, profile, false)] : [];
}

/** An `end` with `ok: false` for every tool call still open (before the result). */
export function closeOpenTools(state: EventState, profile: AcpProfile): HarnessEvent[] {
  const out: HarnessEvent[] = [];
  for (const tool of state.tools.values())
    if (tool.started && !tool.ended) out.push(endEvent(tool, profile, false));
  return out;
}

/** The `usage` event from a `session/prompt` answer (`usage.inputTokens/outputTokens`), or none. */
export function usageOfPrompt(answer: Record<string, unknown>): HarnessEvent[] {
  const usage = answer.usage;
  if (!isRecord(usage)) return [];
  const input = count(usage.inputTokens ?? usage.input_tokens);
  const output = count(usage.outputTokens ?? usage.output_tokens);
  if (input === null || output === null) return [];
  return [{ kind: "usage", inputTokens: input, outputTokens: output, mode: "total" }];
}
