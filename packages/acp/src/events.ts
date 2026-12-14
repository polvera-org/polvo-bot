// ACP `session/update` → HarnessEvent (design §3.3). Lenient on purpose: an unknown update kind,
// extra fields and snake_case duplicates are ignored, never fatal. The state is per run and holds
// the open tool calls (merged with their updates, so the bridge sees the same view), the current
// message, the reply so far, and the last denial (for an empty turn that ends on it).
//
// A call's row (tool-call-rows design 2.4): agents send a call's input, title or diff in frames
// after its first, so what changed after the start goes out as an `update`, before any `end`.
import { isRecord } from "@polvo/base";
import type { HarnessDiff, HarnessEvent, RunRequest, StepKind } from "@polvo/kernel";

import type { AcpProfile, ToolCallView } from "./profile.js";

/** What a call's row was last sent, one JSON fingerprint per field. */
interface Sent {
  summary: string;
  stepKind: string;
  input: string;
  diff: string;
}

interface OpenTool {
  view: ToolCallView;
  name: string;
  started: boolean;
  ended: boolean;
  sent: Sent;
  /** The output the call has shown so far, for its end. */
  output?: { text: string };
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
  /** The last `used` of a `usage_update`: the conversation's size when a compaction starts. */
  lastContextTokens: number | null;
  /** The compaction a `compaction_update` opened and that has not been reported yet. */
  compacting: Compacting | null;
  /**
   * The agent sent a `compaction_update` in this run: it speaks the standard shape, so a compaction
   * its `usage_update`s also describe (`profile.compaction`) is never reported a second time.
   */
  nativeCompaction: boolean;
  /**
   * A compaction was reported from a `usage_update` (`profile.compaction`) and no
   * `compaction_update` has opened one since: a `completed` with no `in_progress` before it is
   * that same compaction, not another.
   */
  legacyReported: boolean;
}

/**
 * One compaction between its `compaction_update`s. `done`: `completed` came but the size after has
 * not (it comes in the `usage_update` that follows); that update, or `flushCompaction`, ends it.
 */
interface Compacting {
  preTokens: number | null;
  postTokens: number | null;
  postTokensEstimated: boolean;
  /** The counts came from `profile.compactionCounts`, which wins over a `usage_update`. */
  preFromMeta: boolean;
  postFromMeta: boolean;
  done: boolean;
}

export const createEventState = (): EventState => ({
  tools: new Map(),
  messageN: 1,
  turns: 0,
  text: "",
  deniedLast: null,
  lastContextTokens: null,
  compacting: null,
  nativeCompaction: false,
  legacyReported: false,
});

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** The first string of `keys` in `o`: camelCase first, then the snake_case some agents send. */
function pick(o: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = str(o[k]);
    if (v !== undefined) return v;
  }
  return undefined;
}

/** Every usable `diff` content of a tool call (`content: [{ type: "diff", path, oldText, newText }]`). */
function diffsOf(content: unknown): HarnessDiff[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((c) => {
    if (!isRecord(c) || c.type !== "diff") return [];
    const path = str(c.path);
    const newText = pick(c, "newText", "new_text");
    if (path === undefined || newText === undefined) return [];
    const oldText = pick(c, "oldText", "old_text");
    return [{ path, newText, ...(oldText !== undefined ? { oldText } : {}) }];
  });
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
  const diffs = diffsOf(raw.content);
  if (diffs[0]) view.diff = diffs[0];
  if (diffs.length) {
    // The latest text per path, in the order the paths first came.
    const byPath = new Map((prev?.diffs ?? []).map((d) => [d.path, d]));
    for (const d of diffs) byPath.set(d.path, d);
    view.diffs = [...byPath.values()];
  }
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
      // The agent works again: the size after of a completed compaction is not coming any more.
      return [...flushCompaction(i.state, i.req), ...toolEvents(i)];
    case "usage_update":
      return usageEvents(i);
    case "compaction_update":
      return compactionEvents(i);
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

/** The kind of a call's row: polvo's tools, then the profile's own names, then the ACP kind. */
export function stepKindOf(view: ToolCallView, profile: AcpProfile): StepKind {
  if (profile.appTool(view)) return "app";
  const own = profile.stepKind?.(view);
  if (own) return own;
  switch (view.kind) {
    case "execute":
      return "terminal";
    case "edit":
    case "delete":
    case "move":
      return "edit";
    case "read":
      return "read";
    case "search":
      return "search";
    case "fetch":
      return "web";
    default:
      return "other";
  }
}

/**
 * What a call's row shows now: its summary and kind, the profile's input, every diff. The title is
 * the summary whole: the run log redacts it and then cuts it, never the other way round.
 */
function rowOf(tool: OpenTool, profile: AcpProfile) {
  const { view } = tool;
  const input = profile.describe(view).input;
  return {
    summary: view.title || tool.name,
    stepKind: stepKindOf(view, profile),
    input: Object.keys(input).length > 0 ? input : undefined,
    diff: view.diffs?.length ? view.diffs : undefined,
  };
}

const fingerprint = (v: unknown): string => (v === undefined ? "" : JSON.stringify(v));

function sentOf(row: ReturnType<typeof rowOf>): Sent {
  return {
    summary: row.summary,
    stepKind: row.stepKind,
    input: fingerprint(row.input),
    diff: fingerprint(row.diff),
  };
}

const NOT_SENT: Sent = { summary: "", stepKind: "", input: "", diff: "" };

function startEvents(tool: OpenTool, state: EventState, profile: AcpProfile): HarnessEvent[] {
  tool.started = true;
  state.turns += 1;
  // The next text is a new message, and the reply starts over after a tool call.
  state.messageN += 1;
  state.text = "";
  const { view } = tool;
  const row = rowOf(tool, profile);
  tool.sent = sentOf(row);
  const start: HarnessEvent = {
    kind: "tool",
    callId: view.toolCallId,
    name: tool.name,
    phase: "start",
    origin: profile.appTool(view) ? "app" : "harness",
    summary: row.summary,
    ...(row.input ? { input: row.input } : {}),
    stepKind: row.stepKind,
    ...(row.diff ? { diff: row.diff } : {}),
  };
  return [{ kind: "turn", n: state.turns }, start];
}

/**
 * The `update` of a started call whose row changed since it was last sent: the summary always,
 * and the kind, input and diff when each changed. None when nothing did.
 */
function updateEvent(tool: OpenTool, profile: AcpProfile): HarnessEvent | null {
  const row = rowOf(tool, profile);
  const now = sentOf(row);
  const was = tool.sent;
  // A field the frame no longer carries is not sent: it stays as it was on the row.
  const changed = (k: keyof Sent) => now[k] !== "" && now[k] !== was[k];
  if (!changed("summary") && !changed("stepKind") && !changed("input") && !changed("diff")) return null;
  tool.sent = {
    summary: now.summary,
    stepKind: now.stepKind,
    input: now.input || was.input,
    diff: now.diff || was.diff,
  };
  return {
    kind: "tool",
    callId: tool.view.toolCallId,
    name: tool.name,
    phase: "update",
    origin: profile.appTool(tool.view) ? "app" : "harness",
    summary: row.summary,
    ...(row.input && now.input !== was.input ? { input: row.input } : {}),
    ...(now.stepKind !== was.stepKind ? { stepKind: row.stepKind } : {}),
    ...(row.diff && now.diff !== was.diff ? { diff: row.diff } : {}),
  };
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
    summary: view.title || tool.name,
    ok,
    ...(tool.output ? { output: tool.output } : {}),
  };
}

/** One wrapping Markdown fence (```console … ```), as agents put around a command's output. */
const FENCE = /^```[^\n]*\n([\s\S]*?)\n?```\s*$/;

/** What a frame's text content is not: the call's own words for what it does. */
interface NotOutput {
  /** The frame starts the call and does not end it: its text says what the call is, no result. */
  starting?: boolean;
  /** The call's input `description`: Claude's adapter shows a command's as text content. */
  description?: string;
}

/**
 * What a frame shows a call printed: its text content, joined, without one wrapping fence; else a
 * string `rawOutput`, or its `output`, `stdout` and `stderr`. Text content is not output on a frame
 * that only starts the call, nor a text item that is the call's description. No exit code: no
 * recorded frame of Claude, Codex or Antigravity shows where one would be.
 */
export function outputOf(frame: Record<string, unknown>, not: NotOutput = {}): { text: string } | undefined {
  const description = not.description?.trim();
  const texts = Array.isArray(frame.content) && !not.starting
    ? frame.content.flatMap((c) => {
        if (!isRecord(c) || c.type !== "content" || !isRecord(c.content)) return [];
        const text = c.content.type === "text" ? str(c.content.text) : undefined;
        return text !== undefined && !(description && text.trim() === description) ? [text] : [];
      })
    : [];
  if (texts.length) {
    const text = texts.join("\n");
    return { text: FENCE.exec(text)?.[1] ?? text };
  }
  const raw = frame.rawOutput ?? frame.raw_output;
  if (typeof raw === "string") return { text: raw };
  if (!isRecord(raw)) return undefined;
  const parts = [raw.output, raw.stdout, raw.stderr].filter((v): v is string => typeof v === "string" && v !== "");
  return parts.length ? { text: parts.join("\n") } : undefined;
}

function toolEvents({ update, state, profile }: MapInput): HarnessEvent[] {
  const id = pick(update, "toolCallId", "tool_call_id");
  if (!id) return [];
  const known = state.tools.get(id);
  const view = mergeView(known?.view, update);
  const tool: OpenTool = known ?? { view, name: "", started: false, ended: false, sent: NOT_SENT };
  tool.view = view;
  state.tools.set(id, tool);
  const out: HarnessEvent[] = [];
  const starting = !tool.started;
  if (starting) {
    // The name is fixed at start: the end must carry the same one.
    tool.name = profile.describe(view).toolName || view.kind || "tool";
    out.push(...startEvents(tool, state, profile));
  } else if (!tool.ended) {
    const patch = updateEvent(tool, profile);
    if (patch) out.push(patch);
  }
  const status = str(update.status);
  const ending = status === "completed" || status === "failed";
  if (!tool.ended) {
    // Only a result is output: a quiet command (`mkdir x`) must not end with its description.
    // `command_description`: the CLI's other spelling, which Claude's adapter shows the same way.
    const input = profile.describe(view).input;
    const description = str(input.description) ?? str(input.command_description);
    const output = outputOf(update, { starting: starting && !ending, ...(description ? { description } : {}) });
    if (output) tool.output = output;
  }
  if (!tool.ended && ending) out.push(endEvent(tool, profile, status === "completed"));
  return out;
}

const count = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;

type Compacted = Extract<HarnessEvent, { kind: "compacted" }>;

/** The one `compacted` event of the open compaction, which it closes. */
function closeCompaction(state: EventState, req: RunRequest): Compacted {
  const c = state.compacting;
  state.compacting = null;
  return {
    kind: "compacted",
    trigger: req.purpose === "compact" ? "manual" : "auto",
    ...(c?.preTokens != null ? { preTokens: c.preTokens } : {}),
    ...(c?.postTokens != null ? { postTokens: c.postTokens } : {}),
    ...(c?.postTokens != null && c.postTokensEstimated ? { postTokensEstimated: true } : {}),
  };
}

/** What the profile reads from a `compaction_update`'s `_meta`, over what the base saw itself. */
function takeCounts(c: Compacting, counts: Partial<Omit<Compacted, "kind" | "trigger">> | null | undefined): void {
  const pre = count(counts?.preTokens);
  if (pre !== null) {
    c.preTokens = pre;
    c.preFromMeta = true;
  }
  const post = count(counts?.postTokens);
  if (post !== null) {
    c.postTokens = post;
    c.postTokensEstimated = counts?.postTokensEstimated === true;
    c.postFromMeta = true;
  }
}

const openCompaction = (state: EventState): Compacting => ({
  preTokens: state.lastContextTokens,
  postTokens: null,
  postTokensEstimated: false,
  preFromMeta: false,
  postFromMeta: false,
  done: false,
});

/**
 * `compaction_update` (ACP): `in_progress`, then `completed` or `failed`. One `compacted` per
 * compaction, emitted once both counts are known: at `completed` when the size after is already
 * known (a `usage_update` before it, or the profile's `_meta`), else at the `usage_update` that
 * follows. `in_progress` alone emits nothing; `failed` or `cancelled` is a non-fatal error. Only
 * with capability `compaction: "self"`.
 */
function compactionEvents({ update, state, profile, req }: MapInput): HarnessEvent[] {
  if (profile.capabilities.compaction !== "self") return [];
  state.nativeCompaction = true;
  const status = str(update.status);
  if (status === "in_progress") {
    // A compaction that completed without its size after is over: a new one starts.
    const out = flushCompaction(state, req);
    state.legacyReported = false;
    state.compacting ??= openCompaction(state);
    takeCounts(state.compacting, profile.compactionCounts?.(update));
    return out;
  }
  if (status === "failed" || status === "cancelled") {
    // An earlier compaction that completed is still reported; this one changed nothing.
    const out = state.compacting?.done ? flushCompaction(state, req) : [];
    state.compacting = null;
    state.legacyReported = false;
    // Nothing to compact is a normal answer to `/compact`, not an error (sandcrab §5.7).
    if (status === "failed" && profile.compactionNothingToCompact?.(update) === true) return out;
    const why = str(update.error)?.trim();
    out.push({
      kind: "error",
      message: `${profile.name} could not compact the conversation (${status}${why ? `: ${why}` : ""}). It goes on as it was.`,
      fatal: false,
    });
    return out;
  }
  if (status !== "completed") return [];
  if (!state.compacting && state.legacyReported) {
    // The compaction a `usage_update` already reported, completed without an `in_progress`.
    state.legacyReported = false;
    return [];
  }
  const c = (state.compacting ??= openCompaction(state));
  takeCounts(c, profile.compactionCounts?.(update));
  c.done = true;
  return c.postTokens === null ? [] : [closeCompaction(state, req)];
}

/**
 * The compaction that completed while its size after never came, reported without it; none
 * otherwise. Asked before the agent works again (a tool call, the next compaction) and meant for
 * the end of the turn, so a completed compaction is never lost.
 */
export function flushCompaction(state: EventState, req: RunRequest): HarnessEvent[] {
  return state.compacting?.done ? [closeCompaction(state, req)] : [];
}

/** The older shape's counts fill an open compaction where `_meta` named none. */
function takeLegacyCounts(c: Compacting, legacy: Omit<Compacted, "kind">): void {
  if (!c.preFromMeta && count(legacy.preTokens) !== null) takeCounts(c, { preTokens: legacy.preTokens });
  if (!c.postFromMeta && count(legacy.postTokens) !== null)
    takeCounts(c, { postTokens: legacy.postTokens, postTokensEstimated: legacy.postTokensEstimated });
}

/**
 * What a `usage_update` says about compaction, and its `context`: the counts of an open compaction
 * (the older `_meta` shape and `used`), its close once done, or a compaction told in the update
 * itself (older shape, crabagent without the capability), never reported twice.
 */
function usageCompactionEvents({ update, state, profile, req }: MapInput): HarnessEvent[] {
  const out: HarnessEvent[] = [];
  const used = count(update.used);
  const self = profile.capabilities.compaction === "self";
  const legacy = self ? (profile.compaction?.(update) ?? null) : null;
  const c = self ? state.compacting : null;
  if (c && legacy) takeLegacyCounts(c, legacy);
  if (used !== null) {
    const size = count(update.size);
    out.push({ kind: "context", usedTokens: used, limitTokens: size ? size : null });
    if (c && !c.postFromMeta) {
      // `used` after (or just before the end of) a compaction is the size after (decision 8).
      c.postTokens = used;
      c.postTokensEstimated = profile.compactionPostEstimated === true;
    }
    state.lastContextTokens = used;
  }
  if (c?.done && c.postTokens !== null) out.unshift(closeCompaction(state, req));
  else if (legacy && !c && !state.nativeCompaction) {
    out.unshift({ kind: "compacted", ...legacy });
    state.legacyReported = true;
  }
  return out;
}

function usageEvents(i: MapInput): HarnessEvent[] {
  const { update, profile, req } = i;
  // A usage_update inside an open compaction (between its in_progress and the size after) is the
  // new context size, not a model request: billing it would charge `used` as input per compaction.
  const compacting = i.state.compacting !== null;
  const out = usageCompactionEvents(i);
  const request = compacting ? null : (profile.requestUsage?.(update) ?? null);
  const input = count(request?.inputTokens);
  const output = count(request?.outputTokens);
  if (input !== null && output !== null)
    out.push({ kind: "usage", inputTokens: input, outputTokens: output, ...cacheCounts(request), mode: "delta" });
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

/**
 * The `usage` event from a `session/prompt` answer, or none: `profile.usage` where the agent counts
 * its tokens apart, else `usage.inputTokens/outputTokens` as they are.
 */
export function usageOfPrompt(answer: Record<string, unknown>, profile?: Pick<AcpProfile, "usage">): HarnessEvent[] {
  const usage = answer.usage;
  if (!isRecord(usage)) return [];
  const own = profile?.usage ? profile.usage(usage) : undefined;
  if (own === null) return [];
  const input = count(own ? own.inputTokens : (usage.inputTokens ?? usage.input_tokens));
  const output = count(own ? own.outputTokens : (usage.outputTokens ?? usage.output_tokens));
  if (input === null || output === null) return [];
  return [
    {
      kind: "usage",
      inputTokens: input,
      outputTokens: output,
      ...cacheCounts(own),
      mode: "total",
    },
  ];
}

function cacheCounts(own: { cacheReadTokens?: number; cacheWriteTokens?: number } | null | undefined) {
  // The cache reads and writes inside the input, where the profile counts them apart (#359).
  const read = count(own?.cacheReadTokens);
  const write = count(own?.cacheWriteTokens);
  return {
    ...(read !== null ? { cacheReadTokens: read } : {}),
    ...(write !== null ? { cacheWriteTokens: write } : {}),
  };
}
