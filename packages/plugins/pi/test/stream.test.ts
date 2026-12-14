// pi 1.8.0's RPC events (docs/json.md and docs/message-types.md of the pinned package) to polvo's
// harness events. The records below follow those shapes field for field.
import { describe, expect, it } from "vitest";

import { harnessEventSchema, type HarnessEvent } from "@polvo/kernel";

import { createPiStreamState, mapPiEvent, type PiStreamState } from "../src/stream.js";

const RUN = "run-1";
const WORKDIR = "/work/repo";

const usage = (input: number, output: number, cacheRead = 0, cacheWrite = 0) => ({
  input,
  output,
  cacheRead,
  cacheWrite,
  totalTokens: input + output + cacheRead + cacheWrite,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

const assistant = (
  content: unknown[],
  o: { stopReason?: string; usage?: unknown; errorMessage?: string } = {},
) => ({
  role: "assistant",
  content,
  api: "anthropic-messages",
  provider: "anthropic",
  model: "claude-sonnet-5-5",
  usage: o.usage ?? usage(0, 0),
  stopReason: o.stopReason ?? "stop",
  ...(o.errorMessage ? { errorMessage: o.errorMessage } : {}),
  timestamp: 1,
});

const textDelta = (contentIndex: number, delta: string, u: unknown = usage(0, 0)) => ({
  type: "message_update",
  usage: u,
  assistantMessageEvent: { type: "text_delta", contentIndex, delta },
});

function feed(
  events: unknown[],
  state: PiStreamState = createPiStreamState({ runId: RUN, workdir: WORKDIR }),
): HarnessEvent[] {
  return events.flatMap((e) => mapPiEvent(e, state));
}

const settled = (aborted = false) => ({ type: "agent_settled", aborted });

describe("mapPiEvent: a plain reply", () => {
  const run = [
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "message_start", message: { role: "user", content: "Say hello", timestamp: 1 } },
    { type: "message_end", message: { role: "user", content: "Say hello", timestamp: 1 } },
    { type: "message_start", message: assistant([], { stopReason: "pending" }) },
    textDelta(0, "Hel", usage(100, 1)),
    textDelta(0, "lo"),
    {
      type: "message_end",
      message: assistant([{ type: "text", text: "Hello" }], { usage: usage(100, 5, 1000, 200) }),
    },
    { type: "turn_end", message: assistant([{ type: "text", text: "Hello" }]), toolResults: [] },
    { type: "agent_end", messages: [], willRetry: false },
    settled(),
  ];

  it("turn, text deltas, the whole text, usage from message_end only, then the result on settle", () => {
    expect(feed(run)).toEqual([
      { kind: "turn", n: 1 },
      { kind: "text", messageId: "run-1:1:0", text: "Hel", delta: true },
      { kind: "text", messageId: "run-1:1:0", text: "lo", delta: true },
      { kind: "text", messageId: "run-1:1:0", text: "Hello", delta: false },
      // input + cacheRead + cacheWrite; message_update's usage is never read.
      { kind: "usage", inputTokens: 1300, outputTokens: 5, mode: "delta" },
      { kind: "result", ok: true, text: "Hello", stopReason: "stop", numTurns: 1 },
    ]);
  });

  it("agent_end alone is not the end: no result until agent_settled", () => {
    const out = feed(run.slice(0, -1));
    expect(out.some((e) => e.kind === "result")).toBe(false);
  });

  it("nothing after the result", () => {
    const state = createPiStreamState({ runId: RUN, workdir: WORKDIR });
    feed(run, state);
    expect(feed([{ type: "turn_start" }, textDelta(0, "late"), settled()], state)).toEqual([]);
  });
});

describe("mapPiEvent: messages that are not the agent's", () => {
  it("system, user, toolResult and custom messages make no text", () => {
    const out = feed([
      { type: "message_start", message: { role: "system", content: "You are pi", timestamp: 1 } },
      {
        type: "message_end",
        message: { role: "system", content: [{ type: "text", text: "You are pi" }], timestamp: 1 },
      },
      {
        type: "message_start",
        message: { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1 },
      },
      { type: "message_end", message: { role: "user", content: "hi", timestamp: 1 } },
      {
        type: "message_end",
        message: {
          role: "toolResult",
          toolCallId: "c",
          toolName: "bash",
          content: [{ type: "text", text: "x" }],
          isError: false,
          timestamp: 1,
        },
      },
      { type: "message_end", message: { role: "compactionSummary", summary: "s", timestamp: 1 } },
    ]);
    expect(out).toEqual([]);
  });

  it("a message_update carries no role: its text belongs to the open assistant message", () => {
    const out = feed([
      { type: "message_start", message: assistant([]) },
      textDelta(0, "a"),
      textDelta(2, "b"),
    ]);
    expect(out).toEqual([
      { kind: "text", messageId: "run-1:1:0", text: "a", delta: true },
      { kind: "text", messageId: "run-1:1:2", text: "b", delta: true },
    ]);
  });

  it("thinking and tool-call deltas make no text; an empty delta is skipped", () => {
    const out = feed([
      { type: "message_start", message: assistant([]) },
      {
        type: "message_update",
        usage: usage(0, 0),
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "hmm" },
      },
      {
        type: "message_update",
        usage: usage(0, 0),
        assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: "{" },
      },
      textDelta(2, ""),
      {
        type: "message_end",
        message: assistant([
          { type: "thinking", thinking: "hmm" },
          { type: "toolCall", id: "c", name: "bash", arguments: {} },
        ]),
      },
    ]);
    expect(out).toEqual([]);
  });
});

describe("mapPiEvent: several messages and turns", () => {
  it("each assistant message gets its own ids; text blocks keep their content index", () => {
    const out = feed([
      { type: "turn_start" },
      { type: "message_start", message: assistant([]) },
      {
        type: "message_end",
        message: assistant(
          [
            { type: "text", text: "One" },
            { type: "toolCall", id: "c1", name: "ls", arguments: {} },
            { type: "text", text: "Two" },
          ],
          { stopReason: "toolUse", usage: usage(10, 2) },
        ),
      },
      { type: "turn_start" },
      { type: "message_start", message: assistant([]) },
      {
        type: "message_end",
        message: assistant([{ type: "text", text: "Done" }], { usage: usage(20, 3) }),
      },
      settled(),
    ]);
    expect(out).toEqual([
      { kind: "turn", n: 1 },
      { kind: "text", messageId: "run-1:1:0", text: "One", delta: false },
      { kind: "text", messageId: "run-1:1:2", text: "Two", delta: false },
      { kind: "usage", inputTokens: 10, outputTokens: 2, mode: "delta" },
      { kind: "turn", n: 2 },
      { kind: "text", messageId: "run-1:2:0", text: "Done", delta: false },
      { kind: "usage", inputTokens: 20, outputTokens: 3, mode: "delta" },
      { kind: "result", ok: true, text: "Done", stopReason: "stop", numTurns: 2 },
    ]);
  });

  it("no usage event when a message reports none (an aborted turn reports zeros)", () => {
    const out = feed([
      { type: "message_start", message: assistant([]) },
      {
        type: "message_end",
        message: assistant([], { stopReason: "aborted", usage: usage(0, 0) }),
      },
    ]);
    expect(out.filter((e) => e.kind === "usage")).toEqual([]);
  });

  it("a message_end with no message_start before it still gets an id", () => {
    expect(
      feed([{ type: "message_end", message: assistant([{ type: "text", text: "x" }]) }]),
    ).toEqual([{ kind: "text", messageId: "run-1:1:0", text: "x", delta: false }]);
  });
});

describe("mapPiEvent: tools", () => {
  it("bash: a harness terminal call, its output and exit code on end", () => {
    const out = feed([
      {
        type: "tool_execution_start",
        toolCallId: "c1",
        toolName: "bash",
        args: { command: "npm test\n--silent" },
      },
      {
        type: "tool_execution_update",
        toolCallId: "c1",
        toolName: "bash",
        args: { command: "npm test" },
        partialResult: { content: [{ type: "text", text: "..." }] },
      },
      {
        type: "tool_execution_end",
        toolCallId: "c1",
        toolName: "bash",
        result: {
          content: [{ type: "text", text: "1 failed" }],
          details: {},
          structuredContent: {
            output: "1 failed",
            truncated: false,
            exit_code: 1,
            wall_time_seconds: 1,
          },
        },
        isError: true,
        durationMs: 812,
      },
    ]);
    expect(out).toEqual([
      {
        kind: "tool",
        callId: "c1",
        name: "bash",
        phase: "start",
        origin: "harness",
        summary: "bash npm test",
        input: { command: "npm test\n--silent" },
        stepKind: "terminal",
      },
      {
        kind: "tool",
        callId: "c1",
        name: "bash",
        phase: "end",
        origin: "harness",
        summary: "bash npm test",
        ok: false,
        output: { text: "1 failed", exitCode: 1 },
      },
    ]);
  });

  it("edit: one diff per replacement, the path shown relative to the workdir", () => {
    const args = {
      path: "/work/repo/src/a.ts",
      edits: [
        { oldText: "a", newText: "b" },
        { oldText: "c", newText: "d" },
      ],
    };
    const [start] = feed([
      { type: "tool_execution_start", toolCallId: "c2", toolName: "edit", args },
    ]);
    expect(start).toEqual({
      kind: "tool",
      callId: "c2",
      name: "edit",
      phase: "start",
      origin: "harness",
      summary: "edit src/a.ts",
      input: args,
      stepKind: "edit",
      diff: [
        { path: "/work/repo/src/a.ts", oldText: "a", newText: "b" },
        { path: "/work/repo/src/a.ts", oldText: "c", newText: "d" },
      ],
    });
  });

  it("edit: the single-replacement form pi also accepts", () => {
    const [start] = feed([
      {
        type: "tool_execution_start",
        toolCallId: "c3",
        toolName: "edit",
        args: { path: "b.ts", oldText: "x", newText: "y" },
      },
    ]);
    expect(start).toMatchObject({
      summary: "edit b.ts",
      diff: [{ path: "b.ts", oldText: "x", newText: "y" }],
    });
  });

  it("write: the new text only; a path outside the workdir stays absolute", () => {
    const [start] = feed([
      {
        type: "tool_execution_start",
        toolCallId: "c4",
        toolName: "write",
        args: { path: "/elsewhere/n.md", content: "# N" },
      },
    ]);
    expect(start).toMatchObject({
      summary: "write /elsewhere/n.md",
      stepKind: "edit",
      diff: [{ path: "/elsewhere/n.md", newText: "# N" }],
    });
  });

  it("no diff when the arguments do not have the shape", () => {
    const [start] = feed([
      {
        type: "tool_execution_start",
        toolCallId: "c5",
        toolName: "edit",
        args: { path: "a", edits: [{ oldText: 1 }] },
      },
    ]);
    expect(start && "diff" in start).toBe(false);
  });

  it("read, grep, find, ls: read and search steps", () => {
    const out = feed([
      {
        type: "tool_execution_start",
        toolCallId: "r",
        toolName: "read",
        args: { path: "README.md" },
      },
      {
        type: "tool_execution_start",
        toolCallId: "g",
        toolName: "grep",
        args: { pattern: "TODO", path: "src" },
      },
      {
        type: "tool_execution_start",
        toolCallId: "f",
        toolName: "find",
        args: { pattern: "*.ts" },
      },
      { type: "tool_execution_start", toolCallId: "l", toolName: "ls", args: {} },
    ]);
    expect(out.map((e) => (e.kind === "tool" ? [e.summary, e.stepKind] : null))).toEqual([
      ["read README.md", "read"],
      ["grep TODO", "search"],
      ["find *.ts", "search"],
      ["ls", "search"],
    ]);
  });

  it("polvo's app tools are marked app, so the engine drops the echo", () => {
    const out = feed([
      {
        type: "tool_execution_start",
        toolCallId: "m",
        toolName: "mcp__polvo__wait",
        args: { handle: "h" },
      },
      {
        type: "tool_execution_end",
        toolCallId: "m",
        toolName: "mcp__polvo__wait",
        result: { content: [{ type: "text", text: "done" }] },
        isError: false,
        durationMs: 3,
      },
    ]);
    expect(out).toEqual([
      {
        kind: "tool",
        callId: "m",
        name: "mcp__polvo__wait",
        phase: "start",
        origin: "app",
        summary: "wait",
        input: { handle: "h" },
        stepKind: "app",
      },
      {
        kind: "tool",
        callId: "m",
        name: "mcp__polvo__wait",
        phase: "end",
        origin: "app",
        summary: "wait",
        ok: true,
        output: { text: "done" },
      },
    ]);
  });

  it("a blocked call (isError, no durationMs) ends failed with the reason, once", () => {
    const out = feed([
      {
        type: "tool_execution_start",
        toolCallId: "b",
        toolName: "write",
        args: { path: "x", content: "y" },
      },
      {
        type: "tool_execution_end",
        toolCallId: "b",
        toolName: "write",
        result: { content: [{ type: "text", text: "Blocked: polvo said no" }], details: {} },
        isError: true,
      },
      {
        type: "tool_execution_end",
        toolCallId: "b",
        toolName: "write",
        result: { content: [] },
        isError: true,
      },
    ]);
    expect(out.filter((e) => e.kind === "tool" && e.phase === "end")).toEqual([
      {
        kind: "tool",
        callId: "b",
        name: "write",
        phase: "end",
        origin: "harness",
        summary: "write x",
        ok: false,
        output: { text: "Blocked: polvo said no" },
      },
    ]);
  });

  it("an end with no start is still a whole call: start, then end", () => {
    const out = feed([
      {
        type: "tool_execution_end",
        toolCallId: "z",
        toolName: "bash",
        result: { content: [] },
        isError: true,
      },
    ]);
    expect(out).toEqual([
      {
        kind: "tool",
        callId: "z",
        name: "bash",
        phase: "start",
        origin: "harness",
        summary: "bash",
        stepKind: "terminal",
      },
      {
        kind: "tool",
        callId: "z",
        name: "bash",
        phase: "end",
        origin: "harness",
        summary: "bash",
        ok: false,
      },
    ]);
  });

  it("a repeated start is ignored", () => {
    const start = { type: "tool_execution_start", toolCallId: "d", toolName: "ls", args: {} };
    expect(feed([start, start])).toHaveLength(1);
  });

  it("settle closes the calls still open, failed, before the result", () => {
    const out = feed([
      {
        type: "tool_execution_start",
        toolCallId: "o",
        toolName: "bash",
        args: { command: "sleep 9" },
      },
      { type: "message_end", message: assistant([], { stopReason: "aborted" }) },
      settled(true),
    ]);
    expect(out.slice(-2)).toEqual([
      {
        kind: "tool",
        callId: "o",
        name: "bash",
        phase: "end",
        origin: "harness",
        summary: "bash sleep 9",
        ok: false,
      },
      { kind: "result", ok: false, text: "", stopReason: "aborted", numTurns: 0 },
    ]);
  });

  it("ignores records without a call id or tool name", () => {
    expect(
      feed([
        { type: "tool_execution_start", toolName: "bash" },
        { type: "tool_execution_start", toolCallId: "x" },
        { type: "tool_execution_end", toolCallId: "x" },
      ]),
    ).toEqual([]);
  });
});

describe("mapPiEvent: compaction", () => {
  it("compaction_end with a result: compacted, auto, with the tokens before", () => {
    const out = feed([
      { type: "compaction_start", reason: "threshold" },
      {
        type: "compaction_end",
        reason: "threshold",
        result: {
          summary: "s",
          firstKeptEntryId: "e",
          tokensBefore: 150_000,
          estimatedTokensAfter: 32_000,
          details: {},
        },
        aborted: false,
        willRetry: false,
      },
    ]);
    expect(out).toEqual([
      { kind: "compacted", trigger: "auto", preTokens: 150_000, postTokens: 32_000, postTokensEstimated: true },
      { kind: "context", usedTokens: 32_000, limitTokens: null },
    ]);
  });

  it("the result's usage is a delta: input counts the cache, which is also named apart", () => {
    const out = feed([
      {
        type: "compaction_end",
        reason: "manual",
        result: {
          tokensBefore: 9_000,
          estimatedTokensAfter: 700,
          usage: { input: 8_000, output: 400, cacheRead: 1_000, cacheWrite: 200 },
        },
        aborted: false,
      },
    ]);
    expect(out.map((e) => e.kind)).toEqual(["compacted", "context", "usage"]);
    expect(out[2]).toEqual({
      kind: "usage",
      inputTokens: 9_200,
      outputTokens: 400,
      cacheReadTokens: 1_000,
      cacheWriteTokens: 200,
      mode: "delta",
    });
    for (const e of out) expect(harnessEventSchema.safeParse(e).success).toBe(true);
  });

  it("no context event without a size after, and no usage without tokens", () => {
    const out = feed([
      { type: "compaction_end", reason: "manual", result: { tokensBefore: 5, usage: { input: 0, output: 0 } }, aborted: false },
    ]);
    expect(out).toEqual([{ kind: "compacted", trigger: "manual", preTokens: 5 }]);
  });

  it("overflow recovery is auto too; a manual one is manual", () => {
    const end = (reason: string) => ({
      type: "compaction_end",
      reason,
      result: { tokensBefore: 10 },
      aborted: false,
      willRetry: true,
    });
    expect(feed([end("overflow"), end("manual")])).toEqual([
      { kind: "compacted", trigger: "auto", preTokens: 10 },
      { kind: "compacted", trigger: "manual", preTokens: 10 },
    ]);
  });

  it("an aborted compaction is nothing; a failed one is a non-fatal error", () => {
    expect(
      feed([{ type: "compaction_end", reason: "threshold", aborted: true, willRetry: false }]),
    ).toEqual([]);
    expect(
      feed([
        {
          type: "compaction_end",
          reason: "threshold",
          aborted: false,
          willRetry: false,
          errorMessage: "summary failed",
        },
      ]),
    ).toEqual([
      { kind: "error", message: "pi could not compact its context (summary failed)", fatal: false },
    ]);
  });

  it("no preTokens when pi gave none", () => {
    expect(
      feed([{ type: "compaction_end", reason: "threshold", result: {}, aborted: false }]),
    ).toEqual([{ kind: "compacted", trigger: "auto" }]);
  });
});

describe("mapPiEvent: how a run ends", () => {
  it("a provider error: not ok, the error message as the text", () => {
    const out = feed([
      { type: "turn_start" },
      {
        type: "message_end",
        message: assistant([], { stopReason: "error", errorMessage: "529 overloaded" }),
      },
      {
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 2000,
        errorMessage: "529 overloaded",
      },
      { type: "auto_retry_end", success: false, attempt: 3, finalError: "529 overloaded, gave up" },
      settled(),
    ]);
    expect(out.at(-1)).toEqual({
      kind: "result",
      ok: false,
      text: "529 overloaded, gave up",
      stopReason: "error",
      numTurns: 1,
    });
  });

  it("aborted: not ok, the partial text kept", () => {
    const out = feed([
      { type: "turn_start" },
      { type: "message_start", message: assistant([]) },
      textDelta(0, "Partial"),
      {
        type: "message_end",
        message: assistant([{ type: "text", text: "Partial" }], { stopReason: "aborted" }),
      },
      settled(true),
    ]);
    expect(out.at(-1)).toEqual({
      kind: "result",
      ok: false,
      text: "Partial",
      stopReason: "aborted",
      numTurns: 1,
    });
  });

  it("settled with no reply at all (a prompt pi handled itself): not ok", () => {
    expect(feed([settled()])).toEqual([
      { kind: "result", ok: false, text: "", stopReason: "no_reply", numTurns: 0 },
    ]);
  });

  it("a cut-off reply (length) still ended by itself: ok, the stop reason says why", () => {
    const out = feed([
      {
        type: "message_end",
        message: assistant([{ type: "text", text: "Long" }], { stopReason: "length" }),
      },
      settled(),
    ]);
    expect(out.at(-1)).toEqual({
      kind: "result",
      ok: true,
      text: "Long",
      stopReason: "length",
      numTurns: 0,
    });
  });

  it("the result text is the last assistant message's, not an earlier one's", () => {
    const out = feed([
      {
        type: "message_end",
        message: assistant([{ type: "text", text: "Looking." }], { stopReason: "toolUse" }),
      },
      {
        type: "message_end",
        message: assistant([
          { type: "text", text: "Fixed " },
          { type: "text", text: "it." },
        ]),
      },
      settled(),
    ]);
    expect(out.at(-1)).toMatchObject({ text: "Fixed it.", ok: true });
  });
});

describe("mapPiEvent: anything else", () => {
  it("ignores unknown types, non-objects and records pi does not send to polvo", () => {
    for (const e of [
      null,
      1,
      "x",
      [],
      {},
      { type: "queue_update", steering: [], followUp: [] },
      { type: "extension_ui_request", id: "1", method: "confirm" },
      { type: "response", command: "prompt", success: true },
    ])
      expect(feed([e]), JSON.stringify(e)).toEqual([]);
  });
});
