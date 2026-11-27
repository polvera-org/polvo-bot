// The streaming chat client: OpenRouter chat completions over SSE, for a voice call's fast model
// (voice plan section 5; a port of the spike's `apps/brain/src/upstream.mjs`). Text arrives as
// deltas the moment the provider sends them; tool calls arrive whole, once their arguments are
// complete. Reasoning is off by default so the first word comes back fast, and the provider is
// picked for latency.
//
// Like `chat`, it never throws: every outcome is an event, and the stream always ends with exactly
// one `done` or `error`. The API key only ever goes in the Authorization header; it is scrubbed from
// every message and detail, which also pass the caller's redactor. The client keeps no state but
// which way of switching reasoning off each model accepted.
import { clip, isRecord } from "@polvo/base";

import { DEFAULT_BASE_URL, type FetchLike, usdToMicrousd } from "./client.js";

/** A tool call as the model made it. `arguments` is the JSON text the model wrote ("{}" when empty). */
export interface StreamToolCall {
  id: string;
  name: string;
  arguments: string;
}

export type StreamMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; toolCalls?: StreamToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

/** A function the model may call. `parameters` is a JSON Schema object. */
export interface StreamTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface StreamChatRequest {
  /** Null, empty or blank: an `error` event `no_key`, and no call. */
  apiKey: string | null;
  model: string;
  /** Tried once when the primary fails before it said anything. */
  fallbackModel?: string;
  /** False (default): reasoning switched off, for a fast first word. True: the model's default. */
  reasoning?: boolean;
  messages: StreamMessage[];
  tools?: StreamTool[];
  /** Aborted: the request stops at once and the stream ends with `error` `aborted`. */
  signal?: AbortSignal;
}

export type StreamErrorCode =
  | "no_key"
  | "invalid_input"
  | "timeout"
  | "aborted"
  | "http"
  | "network"
  | "provider"
  | "empty";

/** One model call of a turn and how it ended. */
export interface StreamAttempt {
  model: string;
  outcome: "ok" | StreamErrorCode;
}

/** `usage` comes once per model call that reported it; `costMicrousd` is that call's own cost. */
export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; call: StreamToolCall }
  | { type: "usage"; model: string; inputTokens: number; outputTokens: number; costMicrousd: number }
  | {
      type: "done";
      /** The model that answered: the primary or the fallback. */
      model: string;
      text: string;
      toolCalls: StreamToolCall[];
      /** Every call's cost, the failed ones included. */
      costMicrousd: number;
      /** False when no call reported its usage (the cost is then a floor, not the bill). */
      usageKnown: boolean;
      attempts: StreamAttempt[];
    }
  | {
      type: "error";
      code: StreamErrorCode;
      /** For a person: what happened, without a code. */
      message: string;
      /** Short and safe to log: an HTTP status, the provider's own words (scrubbed, clipped). */
      detail: string;
      costMicrousd: number;
      usageKnown: boolean;
      attempts: StreamAttempt[];
    };

export interface StreamChatOptions {
  fetch?: FetchLike;
  baseUrl?: string;
  /** The whole turn, every attempt included. Default 30000: a voice turn still going is lost. */
  timeoutMs?: number;
  /**
   * Per attempt, until the first text or tool call. Past it, with nothing said yet, the attempt is
   * dropped and the fallback model tried. Default 10000.
   */
  firstTokenTimeoutMs?: number;
  /** Applied to every message's text and tool arguments before they leave the process. */
  redact?: (text: string) => string;
}

export interface StreamChat {
  stream(req: StreamChatRequest): AsyncGenerator<StreamEvent, void, undefined>;
}

const MESSAGES: Record<StreamErrorCode, string> = {
  no_key: "No OpenRouter key is set. Add one under Keys & logins.",
  invalid_input: "The request to the fast model was not valid.",
  timeout: "The fast model did not answer in time.",
  aborted: "The reply was stopped.",
  http: "The fast model refused the request.",
  network: "The fast model could not be reached.",
  provider: "The fast model failed while answering.",
  empty: "The fast model sent an empty answer.",
};

// OpenRouter's docs say effort "none" switches reasoning off; some providers know only
// enabled:false, so that is the second try. Once one way worked for a model it is the only way
// tried for it, so a refusal never costs every turn a round trip.
const NO_REASONING: Record<string, unknown>[] = [{ effort: "none" }, { enabled: false }];

/** Why an attempt ended without an answer, and whether the fallback may still be tried. */
interface Failed {
  ok: false;
  code: StreamErrorCode;
  detail: string;
  /** True once text or a tool call reached the caller: nothing can be retried after that. */
  spoke: boolean;
  /** The caller stopped it, or the whole turn's time is up: no fallback. */
  final: boolean;
}
interface Answered {
  ok: true;
  text: string;
  calls: StreamToolCall[];
}

/** What one attempt needs from its turn. */
interface Turn {
  post: FetchLike;
  url: string;
  apiKey: string;
  req: StreamChatRequest;
  messages: Record<string, unknown>[];
  tools: Record<string, unknown>[];
  /** Aborted by the caller's signal or the turn's deadline. */
  signal: AbortSignal;
  firstTokenTimeoutMs: number;
  /** Which way of switching reasoning off each model accepted. */
  reasoningOff: Map<string, Record<string, unknown>>;
  /** Adds a call's reported cost to the turn's. */
  spent(microusd: number): void;
}

export function createStreamChat(o: StreamChatOptions = {}): StreamChat {
  const post: FetchLike | undefined = o.fetch ?? (typeof fetch === "function" ? fetch : undefined);
  const url = `${(o.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "")}/chat/completions`;
  const timeoutMs = o.timeoutMs ?? 30_000;
  const firstTokenTimeoutMs = o.firstTokenTimeoutMs ?? 10_000;
  const reasoningOff = new Map<string, Record<string, unknown>>();
  const red = (text: string): string => (o.redact ? o.redact(text) : text);

  async function* stream(req: StreamChatRequest): AsyncGenerator<StreamEvent, void, undefined> {
    const meter: Meter = { costMicrousd: 0, usageKnown: false, attempts: [] };
    const apiKey = req.apiKey?.trim() ?? "";
    // The key and the caller's redactor, over anything that came back from the provider.
    const scrub = (text: string): string =>
      clip(red(apiKey ? text.replaceAll(apiKey, "[redacted]") : text), 200);
    const fail = (code: StreamErrorCode, detail: string): StreamEvent => ({
      type: "error",
      code,
      message: MESSAGES[code],
      detail: scrub(detail),
      ...meter,
    });

    if (!post) return yield fail("network", "no fetch available");
    const refused = precheck(req, apiKey);
    if (refused) return yield fail(refused.code, refused.detail);

    // One deadline for the whole turn; the caller's signal stops everything at once.
    const turnCtrl = new AbortController();
    const deadline = setTimeout(() => turnCtrl.abort(), timeoutMs);
    const onCallerAbort = () => turnCtrl.abort();
    req.signal?.addEventListener("abort", onCallerAbort, { once: true });
    const turn: Turn = {
      post,
      url,
      apiKey,
      req,
      messages: req.messages.map((m) => toWire(m, red)),
      tools: (req.tools ?? []).map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.parameters },
      })),
      signal: turnCtrl.signal,
      firstTokenTimeoutMs,
      reasoningOff,
      spent(microusd) {
        meter.costMicrousd += microusd;
        meter.usageKnown = true;
      },
    };
    try {
      let last: Pick<Failed, "code" | "detail"> = { code: "provider", detail: "no model tried" };
      for (const model of modelsOf(req)) {
        const r = yield* attempt(turn, model);
        meter.attempts.push({ model, outcome: r.ok ? "ok" : r.code });
        if (r.ok) {
          for (const call of r.calls) yield { type: "tool_call", call };
          return yield { type: "done", model, text: r.text, toolCalls: r.calls, ...meter };
        }
        last = r;
        if (r.spoke || r.final) break;
      }
      yield fail(last.code, last.detail);
    } finally {
      clearTimeout(deadline);
      req.signal?.removeEventListener("abort", onCallerAbort);
      turnCtrl.abort();
    }
  }

  return { stream };
}

/** What a turn has spent so far, and its attempts: carried on `done` and `error`. */
interface Meter {
  costMicrousd: number;
  usageKnown: boolean;
  attempts: StreamAttempt[];
}

/** Why a request is not sent at all; null when it may be. */
function precheck(req: StreamChatRequest, apiKey: string): { code: StreamErrorCode; detail: string } | null {
  if (!apiKey) return { code: "no_key", detail: "no key" };
  const model = typeof req.model === "string" ? req.model.trim() : "";
  if (!model || !Array.isArray(req.messages) || req.messages.length === 0)
    return { code: "invalid_input", detail: "a model and at least one message are needed" };
  if (req.signal?.aborted) return { code: "aborted", detail: "aborted before it started" };
  return null;
}

/** The primary, then the fallback when there is one and it is another model. */
function modelsOf(req: StreamChatRequest): string[] {
  const fallback = req.fallbackModel?.trim();
  return fallback && fallback !== req.model ? [req.model, fallback] : [req.model];
}

/** One model call: opens the stream, passes text on as it comes, collects the tool calls. */
async function* attempt(turn: Turn, model: string): AsyncGenerator<StreamEvent, Failed | Answered, undefined> {
  const ctrl = new AbortController();
  let timedOut = false;
  const firstToken = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, turn.firstTokenTimeoutMs);
  const signal = AbortSignal.any([turn.signal, ctrl.signal]);
  // A stop by the caller, the turn's deadline or the first-token timer names the real cause.
  const failed = (code: StreamErrorCode, detail: string, spoke: boolean): Failed => {
    if (turn.req.signal?.aborted) return { ok: false, code: "aborted", detail: "aborted", spoke, final: true };
    if (turn.signal.aborted) return { ok: false, code: "timeout", detail: "timeout", spoke, final: true };
    if (timedOut) return { ok: false, code: "timeout", detail: "no first token in time", spoke, final: false };
    return { ok: false, code, detail, spoke, final: false };
  };
  try {
    const opened = await open(turn, model, signal);
    if (!opened.ok) return failed(opened.code, opened.detail, false);
    if (!opened.res.body) return failed("empty", "no response body", false);

    let text = "";
    let spoke = false;
    const calls = toolCallCollector();
    const read: { failed: string | null } = { failed: null };
    for await (const line of sseData(opened.res.body as ReadableStream<Uint8Array>, signal, read)) {
      const chunk = parseChunk(line);
      if (!chunk) continue;
      if (chunk.error !== null) return failed("provider", chunk.error, spoke);
      if (chunk.usage) {
        turn.spent(chunk.usage.costMicrousd);
        yield { type: "usage", model, ...chunk.usage };
      }
      if (chunk.content || chunk.toolCalls.length) {
        clearTimeout(firstToken);
        spoke = true;
      }
      calls.add(chunk.toolCalls);
      if (chunk.content) {
        text += chunk.content;
        yield { type: "text", delta: chunk.content };
      }
    }
    if (read.failed !== null) return failed("network", read.failed, spoke);
    if (signal.aborted) return failed("network", "stopped", spoke);
    const done = calls.finish();
    if (!text && done.length === 0) return failed("empty", "no text and no tool call", false);
    return { ok: true, text, calls: done };
  } finally {
    clearTimeout(firstToken);
  }
}

type Opened = { ok: true; res: Response } | { ok: false; code: "http" | "network"; detail: string };

/** Opens the stream, trying the ways of switching reasoning off in turn (see NO_REASONING). */
async function open(turn: Turn, model: string, signal: AbortSignal): Promise<Opened> {
  const known = turn.reasoningOff.get(model);
  const shapes = turn.req.reasoning ? [undefined] : [...new Set([known ?? NO_REASONING[0], ...NO_REASONING])];
  for (const reasoning of shapes) {
    const body = {
      model,
      messages: turn.messages,
      ...(turn.tools.length ? { tools: turn.tools } : {}),
      stream: true,
      ...(reasoning ? { reasoning } : {}),
      provider: { sort: "latency" },
      // asks OpenRouter to include usage.cost in the last chunk
      usage: { include: true },
    };
    let res: Response;
    try {
      res = await turn.post(turn.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          authorization: `Bearer ${turn.apiKey}`,
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      return { ok: false, code: "network", detail: errName(e) };
    }
    if (res.ok) {
      if (reasoning) turn.reasoningOff.set(model, reasoning);
      return { ok: true, res };
    }
    const said = await res.text().catch(() => ""); // ignore: the status alone is the answer
    if (!(reasoning && res.status === 400 && /reason/i.test(said)))
      return { ok: false, code: "http", detail: `http ${res.status}: ${said}` };
  }
  return { ok: false, code: "http", detail: "every way of switching reasoning off was refused" };
}

/**
 * The `data:` payloads of an SSE body, one by one, without `[DONE]`. A read that fails ends it and
 * names the failure in `read.failed`. Leaving early, or the signal, cancels the body: a body that
 * ignores the signal still stops, and nobody pays for words nobody hears.
 */
async function* sseData(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  read: { failed: string | null },
): AsyncGenerator<string, void, undefined> {
  const reader = body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined); // ignore: already closed
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const chunk = await reader.read().then(
        (r) => r,
        (e: unknown) => ({ failed: errName(e) }),
      );
      if ("failed" in chunk) {
        read.failed = chunk.failed;
        return;
      }
      if (chunk.done || signal.aborted) return;
      buffer += decoder.decode(chunk.value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const raw of lines) {
        const line = raw.trim();
        // comments such as ": OPENROUTER PROCESSING" keep the connection open
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data !== "[DONE]") yield data;
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

interface Chunk {
  /** The provider's own words when it reports an error mid-stream; else null. */
  error: string | null;
  usage: { inputTokens: number; outputTokens: number; costMicrousd: number } | null;
  content: string;
  toolCalls: Record<string, unknown>[];
}

/** One `data:` payload. Null: not JSON, or not an object. */
function parseChunk(data: string): Chunk | null {
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    // ignore: a line that is not JSON carries nothing we can use
    return null;
  }
  if (!isRecord(json)) return null;
  const err = isRecord(json.error) ? json.error : null;
  const u = isRecord(json.usage) ? json.usage : null;
  const choice: unknown = Array.isArray(json.choices) ? json.choices[0] : undefined;
  const delta: Record<string, unknown> = isRecord(choice) && isRecord(choice.delta) ? choice.delta : {};
  // reasoning arrives in delta.reasoning and reasoning_details; it is never passed on
  const calls: unknown[] = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
  return {
    error: err ? (typeof err.message === "string" ? err.message : "error") : null,
    usage: u
      ? { inputTokens: num(u.prompt_tokens), outputTokens: num(u.completion_tokens), costMicrousd: usdToMicrousd(u.cost) }
      : null,
    content: typeof delta.content === "string" ? delta.content : "",
    toolCalls: calls.filter(isRecord),
  };
}

/** Tool calls arrive in pieces keyed by index: the id once, the name and the arguments in parts. */
function toolCallCollector() {
  const calls: { id: string; name: string; arguments: string }[] = [];
  return {
    add(pieces: Record<string, unknown>[]) {
      for (const t of pieces) {
        const c = (calls[typeof t.index === "number" ? t.index : 0] ??= { id: "", name: "", arguments: "" });
        if (typeof t.id === "string" && t.id) c.id = t.id;
        const fn: Record<string, unknown> = isRecord(t.function) ? t.function : {};
        if (typeof fn.name === "string") c.name += fn.name;
        if (typeof fn.arguments === "string") c.arguments += fn.arguments;
      }
    },
    /** The complete calls, in index order. `filter` skips the holes a sparse index leaves. */
    finish(): StreamToolCall[] {
      const stamp = Date.now().toString(36);
      return calls
        .filter((c) => c.name)
        .map((c, i) => ({ id: c.id || `call_${stamp}_${i}`, name: c.name, arguments: c.arguments || "{}" }));
    },
  };
}

function toWire(m: StreamMessage, red: (t: string) => string): Record<string, unknown> {
  switch (m.role) {
    case "assistant":
      return {
        role: "assistant",
        content: m.content === null ? null : red(m.content),
        ...(m.toolCalls?.length
          ? {
              tool_calls: m.toolCalls.map((c) => ({
                id: c.id,
                type: "function",
                function: { name: c.name, arguments: red(c.arguments || "{}") },
              })),
            }
          : {}),
      };
    case "tool":
      return { role: "tool", tool_call_id: m.toolCallId, content: red(m.content) };
    default:
      return { role: m.role, content: red(m.content) };
  }
}

function errName(e: unknown): string {
  return e instanceof Error ? e.name : "error";
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}
