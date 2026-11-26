// ACP updates → HarnessEvent, row by row of design §3.3, with the agents' quirks.
import { afterAll, describe, expect, it } from "vitest";

import { removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { closeOpenTools, createEventState, mapUpdate, modeOf, usageOfPrompt } from "../src/events.js";
import type { AcpProfile } from "../src/index.js";
import { TEST_PROFILE } from "./support.js";

const req = tempRunRequest();
afterAll(() => removeRunDirs(req));

function mapper(profile: AcpProfile = TEST_PROFILE) {
  const state = createEventState();
  return { state, map: (update: Record<string, unknown>) => mapUpdate({ update, state, profile, req }) };
}
const chunk = (text: string, extra: Record<string, unknown> = {}) => ({
  sessionUpdate: "agent_message_chunk",
  content: { type: "text", text },
  ...extra,
});

describe("mapUpdate", () => {
  it("text chunks are deltas: the agent's message id, else m<n> bumped after every tool call", () => {
    const { map, state } = mapper();
    expect(map(chunk("a", { messageId: "msg_1" }))).toEqual([{ kind: "text", messageId: "msg_1", text: "a", delta: true }]);
    expect(map(chunk("b"))).toEqual([{ kind: "text", messageId: "m1", text: "b", delta: true }]);
    map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "ls", kind: "execute" });
    expect(map(chunk("c"))).toEqual([{ kind: "text", messageId: "m2", text: "c", delta: true }]);
    expect(state.text).toBe("c");
  });

  it("drops the profile's noise and thought chunks", () => {
    const { map } = mapper();
    expect(map(chunk("Warning: adapter says hi"))).toEqual([]);
    expect(map({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hm" } })).toEqual([]);
  });

  it("a tool call is a turn and a start; updates merge; completed or failed ends it once", () => {
    const { map } = mapper();
    expect(map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "touch x", kind: "execute", status: "pending", rawInput: { command: "touch x" } })).toEqual([
      { kind: "turn", n: 1 },
      { kind: "tool", callId: "t1", name: "shell", phase: "start", origin: "harness", summary: "touch x", input: { command: "touch x" } },
    ]);
    expect(map({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "in_progress" })).toEqual([]);
    expect(map({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed" })).toEqual([
      { kind: "tool", callId: "t1", name: "shell", phase: "end", origin: "harness", summary: "touch x", ok: false },
    ]);
    expect(map({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" })).toEqual([]);
    expect(map({ sessionUpdate: "tool_call", toolCallId: "t2", title: "cat", kind: "read" })[0]).toEqual({ kind: "turn", n: 2 });
  });

  it("an update for a call never announced starts it first; snake_case ids are read", () => {
    const { map } = mapper();
    expect(map({ sessionUpdate: "tool_call_update", tool_call_id: "t9", kind: "edit", title: "Edit a", status: "completed" }).map((e) => e.kind === "tool" ? e.phase : e.kind)).toEqual(["turn", "start", "end"]);
  });

  it("polvo's own tools are origin app", () => {
    const { map } = mapper();
    expect(map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "mcp.polvo.page_publish", kind: "execute" })[1]).toMatchObject({ origin: "app" });
  });

  it("usage_update is context, and cost when the profile reads one", () => {
    expect(mapper().map({ sessionUpdate: "usage_update", used: 1200, size: 200_000, cost: { amount: 0.5, currency: "USD" } })).toEqual([
      { kind: "context", usedTokens: 1200, limitTokens: 200_000 },
    ]);
    const costed = mapper({ ...TEST_PROFILE, cost: (u) => ((u.cost as { amount: number }).amount) });
    expect(costed.map({ sessionUpdate: "usage_update", used: 10, size: 0, cost: { amount: 0.0123, currency: "USD" } })).toEqual([
      { kind: "context", usedTokens: 10, limitTokens: null },
      { kind: "cost", microusd: 12_300, mode: "total", estimated: false },
    ]);
  });

  it("ignores plans, commands, session info, unknown kinds and garbage", () => {
    const { map } = mapper();
    for (const u of [
      { sessionUpdate: "plan", entries: [] },
      { sessionUpdate: "available_commands_update", availableCommands: [] },
      { sessionUpdate: "session_info_update" },
      { sessionUpdate: "user_message_chunk", content: { type: "text", text: "x" } },
      { sessionUpdate: "brand_new" },
      {},
      { sessionUpdate: "agent_message_chunk", content: "nope" },
      { sessionUpdate: "tool_call" },
    ])
      expect(map(u)).toEqual([]);
  });
});

describe("modeOf", () => {
  it("reads current_mode_update and a mode config option, nothing else", () => {
    expect(modeOf({ sessionUpdate: "current_mode_update", currentModeId: "write" })).toBe("write");
    expect(modeOf({ sessionUpdate: "config_option_update", configOptions: [{ id: "model", currentValue: "x" }, { id: "m", category: "mode", currentValue: "plan" }] })).toBe("plan");
    expect(modeOf({ sessionUpdate: "config_option_update", configOptions: [{ id: "model", currentValue: "x" }] })).toBeNull();
    expect(modeOf(chunk("x"))).toBeNull();
  });
});

describe("closeOpenTools and usageOfPrompt", () => {
  it("ends every open call with ok false", () => {
    const { map, state } = mapper();
    map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "a", kind: "read" });
    map({ sessionUpdate: "tool_call", toolCallId: "t2", title: "b", kind: "read", status: "completed" });
    expect(closeOpenTools(state, TEST_PROFILE)).toEqual([
      { kind: "tool", callId: "t1", name: "read", phase: "end", origin: "harness", summary: "a", ok: false },
    ]);
  });

  it("reads the prompt answer's usage, camel or snake case", () => {
    expect(usageOfPrompt({ usage: { inputTokens: 3, outputTokens: 4 } })).toEqual([{ kind: "usage", inputTokens: 3, outputTokens: 4, mode: "total" }]);
    expect(usageOfPrompt({ usage: { input_tokens: 3, output_tokens: 4 } })).toHaveLength(1);
    expect(usageOfPrompt({ stopReason: "end_turn" })).toEqual([]);
  });
});
