// The credential proxy's usage tap (#392). OpenRouter puts the price of each answer in it
// (`usage.cost`, USD). The proxy reads the chunks it already pipes to the run, never holding
// one back: a JSON answer is kept up to a cap and parsed at its end; an event stream is scanned
// line by line and its last `usage` wins. The upstream request asks for `identity` encoding, so
// nothing here decompresses.
import { StringDecoder } from "node:string_decoder";

/** A JSON answer over this is passed through unread. */
export const USAGE_JSON_MAX_BYTES = 4 * 1024 * 1024;
/** An event-stream line over this is dropped whole (passed through, never parsed). */
export const USAGE_LINE_MAX_BYTES = 256 * 1024;

export interface ProviderUsage {
  costMicrousd: number;
  inputTokens: number;
  outputTokens: number;
}

const tokens = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
const record = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/**
 * The usage of one answer or event: `usage` at the top (chat completions) or under `response`
 * (the responses API's last event). Null without a finite, non-negative `usage.cost`: an answer of
 * unknown price is not metered here.
 */
export function usageOf(value: unknown): ProviderUsage | null {
  const top = record(value);
  const usage = record(top?.usage) ?? record(record(top?.response)?.usage);
  const cost = usage?.cost;
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) return null;
  return {
    costMicrousd: Math.round(cost * 1_000_000),
    inputTokens: tokens(usage!.prompt_tokens ?? usage!.input_tokens),
    outputTokens: tokens(usage!.completion_tokens ?? usage!.output_tokens),
  };
}

const parsed = (text: string): ProviderUsage | null => {
  try {
    return usageOf(JSON.parse(text));
  } catch {
    // ignore: a body or line that is not JSON carries no usage
    return null;
  }
};

export interface UsageTap {
  write(chunk: Buffer): void;
  /** The usage found, once the answer ended. */
  end(): ProviderUsage | null;
  /** The answer was too big to read: its usage, if it had one, is unknown (#394). */
  readonly unread: boolean;
}

function jsonTap(): UsageTap {
  const chunks: Buffer[] = [];
  let size = 0;
  let over = false;
  return {
    write(chunk) {
      if (over) return;
      size += chunk.length;
      if (size > USAGE_JSON_MAX_BYTES) {
        over = true;
        chunks.length = 0;
      } else chunks.push(chunk);
    },
    end: () => (over ? null : parsed(Buffer.concat(chunks).toString("utf8"))),
    get unread() {
      return over;
    },
  };
}

function eventStreamTap(): UsageTap {
  const decoder = new StringDecoder("utf8");
  let line = "";
  /** The current line went over the cap: skip to its end. */
  let skipping = false;
  let last: ProviderUsage | null = null;
  const take = (raw: string) => {
    if (Buffer.byteLength(raw) > USAGE_LINE_MAX_BYTES) return;
    const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (!text.startsWith("data:") || !text.includes('"usage"')) return;
    last = parsed(text.slice(5).trim()) ?? last;
  };
  const scan = (text: string) => {
    let from = 0;
    for (let nl = text.indexOf("\n"); nl !== -1; nl = text.indexOf("\n", from)) {
      if (!skipping) take(line + text.slice(from, nl));
      line = "";
      skipping = false;
      from = nl + 1;
    }
    if (skipping) return;
    line += text.slice(from);
    if (Buffer.byteLength(line) > USAGE_LINE_MAX_BYTES) {
      line = "";
      skipping = true;
    }
  };
  return {
    write: (chunk) => scan(decoder.write(chunk)),
    end() {
      scan(decoder.end());
      if (!skipping && line) take(line);
      line = "";
      return last;
    },
    // An over-long line is a model's text, never the small usage event: the stream is read.
    unread: false,
  };
}

/** A tap for an answer of `contentType`, or null when the type carries no usage to read. */
export function createUsageTap(contentType: string): UsageTap | null {
  const type = contentType.split(";")[0]!.trim().toLowerCase();
  if (type === "application/json") return jsonTap();
  if (type === "text/event-stream") return eventStreamTap();
  return null;
}
