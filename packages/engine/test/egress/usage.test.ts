// The credential proxy's usage tap (#392): reads OpenRouter's `usage.cost` from an answer it
// passes through, JSON or server-sent events, without holding the stream back.
import { describe, expect, it } from "vitest";

import {
  USAGE_JSON_MAX_BYTES,
  USAGE_LINE_MAX_BYTES,
  createUsageTap,
  usageOf,
} from "../../src/egress/usage.js";

const feed = (contentType: string, parts: (string | Buffer)[]) => {
  const tap = createUsageTap(contentType);
  if (!tap) return "no tap";
  for (const p of parts) tap.write(typeof p === "string" ? Buffer.from(p) : p);
  return tap.end();
};

describe("usageOf", () => {
  it("chat completions usage: cost in USD to microdollars, prompt and completion tokens", () => {
    expect(usageOf({ usage: { cost: 0.0012345, prompt_tokens: 10, completion_tokens: 3 } })).toEqual({
      costMicrousd: 1235,
      inputTokens: 10,
      outputTokens: 3,
    });
  });

  it("responses API usage, also nested under `response`", () => {
    expect(usageOf({ usage: { cost: 1, input_tokens: 4, output_tokens: 5 } })).toEqual({
      costMicrousd: 1_000_000,
      inputTokens: 4,
      outputTokens: 5,
    });
    expect(
      usageOf({ type: "response.completed", response: { usage: { cost: 0.5, input_tokens: 1, output_tokens: 2 } } }),
    ).toEqual({ costMicrousd: 500_000, inputTokens: 1, outputTokens: 2 });
  });

  it("no cost, a negative, non-finite or non-number cost: nothing", () => {
    for (const cost of [undefined, -1, Number.NaN, Infinity, "0.1", null])
      expect(usageOf({ usage: { cost, prompt_tokens: 1 } }), String(cost)).toBeNull();
    expect(usageOf(null)).toBeNull();
    expect(usageOf("x")).toBeNull();
    expect(usageOf({})).toBeNull();
  });

  it("a zero cost counts; bad token counts read as 0", () => {
    expect(usageOf({ usage: { cost: 0, prompt_tokens: -3, completion_tokens: "7" } })).toEqual({
      costMicrousd: 0,
      inputTokens: 0,
      outputTokens: 0,
    });
  });
});

describe("createUsageTap", () => {
  it("JSON, split across chunks, with a charset", () => {
    const body = JSON.stringify({ id: "x", usage: { cost: 0.000021, prompt_tokens: 7, completion_tokens: 2 } });
    expect(feed("application/json; charset=utf-8", [body.slice(0, 9), body.slice(9)])).toEqual({
      costMicrousd: 21,
      inputTokens: 7,
      outputTokens: 2,
    });
  });

  it("JSON larger than the cap is not parsed, and the tap says it was not read (#394)", () => {
    const pad = "x".repeat(USAGE_JSON_MAX_BYTES);
    expect(feed("application/json", [`{"pad":"${pad}","usage":{"cost":1}}`])).toBeNull();
    const tap = createUsageTap("application/json")!;
    expect(tap.unread).toBe(false);
    tap.write(Buffer.from(`{"pad":"${pad}"}`));
    expect(tap.unread).toBe(true);
    const small = createUsageTap("application/json")!;
    small.write(Buffer.from('{"data":[]}'));
    expect(small.end()).toBeNull();
    // Read whole, with no usage in it (a model list): nothing to count, not unknown.
    expect(small.unread).toBe(false);
    expect(createUsageTap("text/event-stream")!.unread).toBe(false);
  });

  it("JSON that does not parse: nothing", () => {
    expect(feed("application/json", ['{"usage":'])).toBeNull();
  });

  it("SSE: the last usage wins, chunks split mid-line and mid-character, CRLF lines", () => {
    const events = [
      'data: {"choices":[{"delta":{"content":"héllo"}}]}',
      'data: {"usage":{"cost":0.1,"prompt_tokens":1,"completion_tokens":1}}',
      ": OPENROUTER PROCESSING",
      'data: {"choices":[],"usage":{"cost":0.000123,"prompt_tokens":12,"completion_tokens":34}}',
      "data: [DONE]",
    ].join("\r\n\r\n");
    const bytes = Buffer.from(`${events}\r\n\r\n`);
    // Cut inside the two-byte "é" and inside the usage line.
    const cut1 = bytes.indexOf(Buffer.from("é")) + 1;
    const cut2 = bytes.indexOf(Buffer.from("0.000123")) + 3;
    expect(
      feed("text/event-stream", [bytes.subarray(0, cut1), bytes.subarray(cut1, cut2), bytes.subarray(cut2)]),
    ).toEqual({ costMicrousd: 123, inputTokens: 12, outputTokens: 34 });
  });

  it("SSE: a last line without a newline still counts; a bad candidate line is skipped", () => {
    expect(
      feed("text/event-stream", [
        'data: {"usage":{"cost":0.000002,"prompt_tokens":1,"completion_tokens":1}}\n',
        'data: {"usage": nope}\n',
        'data:{"usage":{"cost":0.000005,"prompt_tokens":2,"completion_tokens":3}}',
      ]),
    ).toEqual({ costMicrousd: 5, inputTokens: 2, outputTokens: 3 });
  });

  it("SSE: a line over the cap is dropped whole, the next line still reads", () => {
    const long = `data: {"usage":{"cost":9},"pad":"${"x".repeat(USAGE_LINE_MAX_BYTES)}"}\n`;
    expect(
      feed("text/event-stream", [
        long.slice(0, 1000),
        long.slice(1000),
        'data: {"usage":{"cost":0.000001,"prompt_tokens":0,"completion_tokens":0}}\n',
      ]),
    ).toEqual({ costMicrousd: 1, inputTokens: 0, outputTokens: 0 });
    expect(feed("text/event-stream", [long])).toBeNull();
  });

  it("other content types get no tap", () => {
    expect(createUsageTap("text/plain")).toBeNull();
    expect(createUsageTap("")).toBeNull();
    expect(createUsageTap("application/jsonx")).toBeNull();
  });
});
