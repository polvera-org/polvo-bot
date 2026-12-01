// The stream mapping, on fixtures in the shapes the 2025.09.12 writer and Cursor's docs give.
import { describe, expect, it } from "vitest";

import {
  createStreamState,
  flushStream,
  mapCursorMessage,
  toolOf,
  toolOk,
  toolSummary,
} from "../src/stream.js";
import { lines, mapFixture, ofKind, sessionOf } from "./support.js";

describe("2025.09.12 shape: one assistant line per text delta", () => {
  const events = mapFixture("reply");

  it("reports the chat id from system/init first", () => {
    expect(events[0]).toEqual({ kind: "conversation", id: sessionOf("reply") });
  });

  it("joins the deltas into one closed message, without claiming deltas", () => {
    const text = ofKind(events, "text");
    expect(text).toEqual([
      { kind: "text", messageId: `${sessionOf("reply")}:0`, text: "Hello!", delta: false },
    ]);
  });

  it("counts one turn and ends with a successful result", () => {
    expect(ofKind(events, "turn")).toEqual([{ kind: "turn", n: 1 }]);
    expect(events.at(-1)).toEqual({
      kind: "result",
      ok: true,
      text: "Hello!",
      stopReason: "end_turn",
      numTurns: 1,
      durationMs: 2310,
    });
  });

  it("reports no usage, cost, context or compaction", () => {
    const kinds = new Set(events.map((e) => e.kind));
    for (const k of ["usage", "cost", "context", "compacted"])
      expect(kinds.has(k as never)).toBe(false);
  });
});

describe("tool calls (the docs' example sequence)", () => {
  const events = mapFixture("tool");

  it("pairs starts and ends, with names, inputs and relative summaries", () => {
    const tools = ofKind(events, "tool");
    expect(tools.map((t) => [t.phase, t.name, t.summary, t.ok])).toEqual([
      ["start", "Read", "Read README.md", undefined],
      ["end", "Read", "Read README.md", true],
      ["start", "Write", "Write summary.txt", undefined],
      ["end", "Write", "Write summary.txt", true],
    ]);
    expect(tools[0]!.input).toEqual({ path: "README.md" });
    expect(tools.every((t) => t.origin === "harness")).toBe(true);
  });

  it("closes each text message before the tool that follows it", () => {
    const order = events
      .filter((e) => e.kind === "text" || e.kind === "tool")
      .map((e) => (e.kind === "text" ? `text:${e.text}` : `${e.phase}:${e.name}`));
    expect(order).toEqual([
      "text:I'll read the README.md file",
      "start:Read",
      "end:Read",
      "text:Based on the README, I'll create a summary",
      "start:Write",
      "end:Write",
      "text:Done! I've created the summary in summary.txt",
    ]);
    const ids = ofKind(events, "text").map((t) => t.messageId);
    expect(new Set(ids).size).toBe(3);
  });

  it("counts a turn per model call: before, between and after the tools", () => {
    expect(ofKind(events, "turn").map((t) => t.n)).toEqual([1, 2, 3]);
  });
});

describe("shell results", () => {
  const tools = ofKind(mapFixture("shell"), "tool").filter((t) => t.phase === "end");

  it("a non-zero exit and a refusal are failures; an edit is a success", () => {
    expect(tools.map((t) => [t.summary, t.ok])).toEqual([
      ["Shell npm run build", false],
      ["Shell make site", false],
      ["Edit package.json", true],
    ]);
  });
});

describe("--stream-partial-output (only when that feature is on)", () => {
  const events = mapFixture("partial", { partialOutput: true });

  it("passes deltas on and closes each message once, skipping the flushes' repeats", () => {
    const text = ofKind(events, "text");
    expect(text.map((t) => [t.text, t.delta])).toEqual([
      ["I'll read ", true],
      ["the README.", true],
      ["I'll read the README.", false],
      ["It is ", true],
      ["a sample project.", true],
      ["It is a sample project.", false],
    ]);
    expect(text[0]!.messageId).toBe(text[2]!.messageId);
    expect(text[3]!.messageId).toBe(text[5]!.messageId);
    expect(text[0]!.messageId).not.toBe(text[3]!.messageId);
  });

  it("without the feature the same lines give no deltas", () => {
    const off = ofKind(mapFixture("partial"), "text");
    expect(off.every((t) => !t.delta)).toBe(true);
  });
});

describe("edge cases", () => {
  it("a run cut short closes open tools as failed and keeps the text it had", () => {
    const state = createStreamState({ conversationId: null, workdir: "/work/project" });
    const events = lines("tool")
      .slice(0, 4)
      .flatMap((l) => mapCursorMessage(l, state));
    expect(ofKind(events, "tool")).toHaveLength(1);
    const flushed = flushStream(state);
    expect(flushed).toEqual([expect.objectContaining({ kind: "tool", phase: "end", ok: false })]);

    const textOnly = createStreamState({ conversationId: null, workdir: "/w" });
    lines("reply")
      .slice(0, 3)
      .forEach((l) => mapCursorMessage(l, textOnly));
    expect(flushStream(textOnly)).toEqual([
      expect.objectContaining({ kind: "text", text: "Hel", delta: false }),
    ]);
  });

  it("a different chat id on resume is fatal, and nothing after it is mapped", () => {
    const state = createStreamState({ conversationId: "expected-id", workdir: "/w" });
    const [first, ...rest] = lines("reply");
    expect(mapCursorMessage(first, state)).toEqual([
      {
        kind: "error",
        message: `cursor-agent reported chat ${sessionOf("reply")}, expected expected-id`,
        fatal: true,
      },
    ]);
    expect(state.chatMismatch).toBe(true);
    expect(rest.flatMap((l) => mapCursorMessage(l, state))).toEqual([]);
    expect(flushStream(state)).toEqual([]);
  });

  it("nothing after the result is mapped", () => {
    const state = createStreamState({ conversationId: null, workdir: "/w" });
    for (const l of lines("reply")) mapCursorMessage(l, state);
    expect(mapCursorMessage(lines("reply")[2], state)).toEqual([]);
  });

  it("a result that is not a success is reported as failed", () => {
    const state = createStreamState({ conversationId: "c", workdir: "/w" });
    const [result] = mapCursorMessage(
      { type: "result", subtype: "error", is_error: true, result: "boom", session_id: "c" },
      state,
    );
    expect(result).toEqual(
      expect.objectContaining({ kind: "result", ok: false, stopReason: "error", text: "boom" }),
    );
  });

  it("reads function tools and MCP tools; a polvo MCP tool is an app tool", () => {
    expect(toolOf({ function: { name: "todo_write", arguments: '{"items":[]}' } })).toEqual({
      name: "todo_write",
      input: { items: [] },
      result: null,
    });
    const mcp = toolOf({
      mcpToolCall: {
        args: { providerIdentifier: "polvo", toolName: "page_publish", args: { page: "a" } },
      },
    });
    expect(mcp?.name).toBe("mcp__polvo__page_publish");
    expect(toolSummary(mcp!.name, mcp!.input)).toBe("page_publish");
    expect(toolOf({ lsToolCall: { args: { path: "/work/project/src" } } })?.name).toBe("List");
    expect(toolOf({ somethingElse: {} })).toBeNull();
  });

  it("a summary is one line and never cut: the run log redacts it whole, then cuts", () => {
    // An obviously fake key across the old 80-character cut stays whole for the redactor.
    const secret = "sk-fake-not-a-real-key-0000";
    expect(toolSummary("Shell", { command: `echo ${"x".repeat(60)} ${secret}\nsecond` })).toBe(
      `Shell echo ${"x".repeat(60)} ${secret}`,
    );
  });

  it("tool outcome: success yes, a failure case no, nothing known yes", () => {
    expect(toolOk({ success: {} })).toBe(true);
    expect(toolOk({ timeout: {} })).toBe(false);
    expect(toolOk({ spawnError: {} })).toBe(false);
    expect(toolOk(null)).toBe(true);
  });
});
