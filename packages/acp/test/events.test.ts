// ACP updates → HarnessEvent, row by row of design §3.3, with the agents' quirks.
import { afterAll, describe, expect, it } from "vitest";

import type { HarnessEvent } from "@polvo/kernel";
import { removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { closeOpenTools, createEventState, flushCompaction, mapUpdate, modeOf, usageOfPrompt } from "../src/events.js";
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
      { kind: "tool", callId: "t1", name: "shell", phase: "start", origin: "harness", summary: "touch x", input: { command: "touch x" }, stepKind: "terminal" },
    ]);
    expect(map({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "in_progress" })).toEqual([]);
    expect(map({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed" })).toEqual([
      { kind: "tool", callId: "t1", name: "shell", phase: "end", origin: "harness", summary: "touch x", ok: false },
    ]);
    expect(map({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" })).toEqual([]);
    expect(map({ sessionUpdate: "tool_call", toolCallId: "t2", title: "cat", kind: "read" })[0]).toEqual({ kind: "turn", n: 2 });
  });

  it("a title is the summary whole: the run log redacts it, then cuts", () => {
    const { map } = mapper();
    // An obviously fake key across the old 200-character cut stays whole for the redactor.
    const title = `echo ${"x".repeat(190)} sk-fake-not-a-real-key-0000`;
    const start = map({ sessionUpdate: "tool_call", toolCallId: "t1", title, kind: "execute" });
    expect(start[1]).toMatchObject({ kind: "tool", phase: "start", summary: title });
    const end = map({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
    expect(end[0]).toMatchObject({ kind: "tool", phase: "end", summary: title });
  });

  it("an update for a call never announced starts it first; snake_case ids are read", () => {
    const { map } = mapper();
    expect(map({ sessionUpdate: "tool_call_update", tool_call_id: "t9", kind: "edit", title: "Edit a", status: "completed" }).map((e) => e.kind === "tool" ? e.phase : e.kind)).toEqual(["turn", "start", "end"]);
  });

  it("polvo's own tools are origin app", () => {
    const { map } = mapper();
    expect(map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "mcp.polvo.page_publish", kind: "execute" })[1]).toMatchObject({ origin: "app", stepKind: "app" });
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

  it("usage_update is one request's tokens, as a delta, when the profile reads them", () => {
    const update = { sessionUpdate: "usage_update", used: 1200, size: 200_000 };
    expect(mapper().map(update).filter((e) => e.kind === "usage")).toEqual([]);
    const counted = mapper({ ...TEST_PROFILE, requestUsage: (u) => (u.skip ? null : { inputTokens: u.used as number, outputTokens: 7 }) });
    expect(counted.map(update)).toEqual([
      { kind: "context", usedTokens: 1200, limitTokens: 200_000 },
      { kind: "usage", inputTokens: 1200, outputTokens: 7, mode: "delta" },
    ]);
    expect(counted.map({ ...update, skip: true })).toEqual([{ kind: "context", usedTokens: 1200, limitTokens: 200_000 }]);
    const bad = mapper({ ...TEST_PROFILE, requestUsage: () => ({ inputTokens: -1, outputTokens: 2 }) });
    expect(bad.map(update).filter((e) => e.kind === "usage")).toEqual([]);
  });

  it("a request's cache reads and writes go with its delta; a bad cache count is dropped (#489)", () => {
    const update = { sessionUpdate: "usage_update", used: 40_000, size: 200_000 };
    const cached = mapper({
      ...TEST_PROFILE,
      requestUsage: () => ({ inputTokens: 39_000, outputTokens: 1_000, cacheReadTokens: 34_000, cacheWriteTokens: 500 }),
    });
    expect(cached.map(update).filter((e) => e.kind === "usage")).toEqual([
      { kind: "usage", inputTokens: 39_000, outputTokens: 1_000, cacheReadTokens: 34_000, cacheWriteTokens: 500, mode: "delta" },
    ]);
    const bad = mapper({
      ...TEST_PROFILE,
      requestUsage: () => ({ inputTokens: 39_000, outputTokens: 1_000, cacheReadTokens: -1, cacheWriteTokens: Number.NaN }),
    });
    expect(bad.map(update).filter((e) => e.kind === "usage")).toEqual([
      { kind: "usage", inputTokens: 39_000, outputTokens: 1_000, mode: "delta" },
    ]);
  });

  it("a usage_update the profile reads a compaction from is `compacted` first, only with compaction self", () => {
    const compaction = (u: Record<string, unknown>) => (u.compacted === true ? { trigger: "auto" as const, preTokens: 900 } : null);
    const update = { sessionUpdate: "usage_update", used: 100, size: 1000, compacted: true };
    const self = mapper({ ...TEST_PROFILE, capabilities: { ...TEST_PROFILE.capabilities, compaction: "self" }, compaction });
    expect(self.map(update)).toEqual([
      { kind: "compacted", trigger: "auto", preTokens: 900 },
      { kind: "context", usedTokens: 100, limitTokens: 1000 },
    ]);
    expect(self.map({ ...update, compacted: false })).toEqual([{ kind: "context", usedTokens: 100, limitTokens: 1000 }]);
    const engine = mapper({ ...TEST_PROFILE, capabilities: { ...TEST_PROFILE.capabilities, compaction: "engine" }, compaction });
    expect(engine.map(update)).toEqual([{ kind: "context", usedTokens: 100, limitTokens: 1000 }]);
  });

  describe("compaction_update", () => {
    const SELF: AcpProfile = { ...TEST_PROFILE, capabilities: { ...TEST_PROFILE.capabilities, compaction: "self" } };
    const usage = (used: number, extra: Record<string, unknown> = {}) => ({ sessionUpdate: "usage_update", used, size: 200_000, ...extra });
    const cu = (status: string, extra: Record<string, unknown> = {}) => ({ sessionUpdate: "compaction_update", status, ...extra });
    const ctx = (used: number) => ({ kind: "context", usedTokens: used, limitTokens: 200_000 });
    const compactedOf = (events: HarnessEvent[]) => events.filter((e) => e.kind === "compacted");
    function mapperFor(profile: AcpProfile, r = req) {
      const state = createEventState();
      return { state, map: (update: Record<string, unknown>) => mapUpdate({ update, state, profile, req: r }) };
    }
    // crabagent's standard shape (decision 8): `_meta.sandcrab.{reason,method,tokensBefore,tokensAfter}`.
    const sandcrabCounts = (u: Record<string, unknown>) => {
      const m = (u._meta as { sandcrab?: { tokensBefore?: number; tokensAfter?: number } } | undefined)?.sandcrab;
      return m ? { preTokens: m.tokensBefore, postTokens: m.tokensAfter, postTokensEstimated: true } : null;
    };
    // crabagent's older shape: `_meta.sandcrab.compaction` on a usage_update.
    const legacyCompaction = (u: Record<string, unknown>) => {
      const c = (u._meta as { sandcrab?: { compaction?: { tokensBefore: number } } } | undefined)?.sandcrab?.compaction;
      return c ? { trigger: "auto" as const, preTokens: c.tokensBefore } : null;
    };
    const legacyMeta = (before: number) => ({ _meta: { sandcrab: { compaction: { reason: "auto", tokensBefore: before } } } });

    it("in_progress → usage_update → completed: one compacted at completed, pre from the last context", () => {
      const { map } = mapperFor(SELF);
      expect(map(usage(150_000))).toEqual([ctx(150_000)]);
      expect(map(cu("in_progress"))).toEqual([]);
      expect(map(usage(12_000))).toEqual([ctx(12_000)]);
      expect(map(cu("completed"))).toEqual([{ kind: "compacted", trigger: "auto", preTokens: 150_000, postTokens: 12_000 }]);
      expect(map(usage(12_500))).toEqual([ctx(12_500)]);
    });

    it("in_progress → completed → usage_update: compacted first at the usage_update that follows", () => {
      const { map } = mapperFor({ ...SELF, compactionPostEstimated: true });
      map(usage(150_000));
      expect(map(cu("in_progress"))).toEqual([]);
      expect(map(cu("completed"))).toEqual([]);
      expect(map(chunk("Compacted."))).toHaveLength(1);
      expect(map(usage(9_000))).toEqual([
        { kind: "compacted", trigger: "auto", preTokens: 150_000, postTokens: 9_000, postTokensEstimated: true },
        ctx(9_000),
      ]);
      expect(compactedOf(map(usage(9_100)))).toEqual([]);
    });

    it("a compact run is manual; in_progress alone emits nothing", () => {
      const compactReq = { ...req, purpose: "compact" as const };
      const { map } = mapperFor(SELF, compactReq);
      map(usage(80_000));
      expect(map(cu("in_progress"))).toEqual([]);
      expect(map(cu("completed"))).toEqual([]);
      expect(map(usage(4_000))[0]).toEqual({ kind: "compacted", trigger: "manual", preTokens: 80_000, postTokens: 4_000 });
    });

    it("failed and cancelled are a non-fatal error, and the compaction is dropped", () => {
      for (const status of ["failed", "cancelled"]) {
        const { map, state } = mapperFor(SELF);
        map(usage(150_000));
        map(cu("in_progress"));
        const out = map(cu(status));
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ kind: "error", fatal: false });
        expect((out[0] as { message: string }).message).toContain(status);
        expect(state.compacting).toBeNull();
        expect(compactedOf(map(usage(150_100)))).toEqual([]);
      }
    });

    it("failed carries the agent's error; nothing to compact is no error when the profile says so", () => {
      const a = mapperFor(SELF);
      a.map(cu("in_progress"));
      const out = a.map(cu("failed", { error: "budget spent" }));
      expect((out[0] as { message: string }).message).toContain("failed: budget spent");

      const nothing = (u: Record<string, unknown>) =>
        (u._meta as { sandcrab?: { nothingToCompact?: boolean } } | undefined)?.sandcrab?.nothingToCompact === true;
      const b = mapperFor({ ...SELF, compactionNothingToCompact: nothing });
      b.map(usage(3_000));
      b.map(cu("in_progress", { _meta: { sandcrab: { reason: "manual" } } }));
      expect(b.map(cu("failed", { error: "nothing to compact", _meta: { sandcrab: { reason: "manual", nothingToCompact: true } } }))).toEqual([]);
      expect(b.state.compacting).toBeNull();
      // A real failure is still an error with the same profile.
      b.map(cu("in_progress"));
      expect(b.map(cu("failed", { _meta: { sandcrab: { reason: "manual" } } }))[0]).toMatchObject({ kind: "error", fatal: false });
    });

    it("a failed after a completed whose size after never came still reports the completed one", () => {
      const { map } = mapperFor(SELF);
      map(usage(100_000));
      map(cu("in_progress"));
      map(cu("completed"));
      const out = map(cu("failed"));
      expect(out[0]).toEqual({ kind: "compacted", trigger: "auto", preTokens: 100_000 });
      expect(out[1]).toMatchObject({ kind: "error", fatal: false });
    });

    it("the profile's _meta counts win, and emit at completed with no usage_update", () => {
      const { map } = mapperFor({ ...SELF, compactionCounts: sandcrabCounts });
      map(usage(140_000));
      const meta = { _meta: { sandcrab: { reason: "overflow", method: "summary", tokensBefore: 150_000, tokensAfter: 11_000 } } };
      expect(map(cu("in_progress", meta))).toEqual([]);
      expect(map(usage(11_200))).toEqual([ctx(11_200)]);
      expect(map(cu("completed", meta))).toEqual([
        { kind: "compacted", trigger: "auto", preTokens: 150_000, postTokens: 11_000, postTokensEstimated: true },
      ]);
    });

    it("a completed whose size after never comes is reported without it: before the next tool call, or by flushCompaction", () => {
      const a = mapperFor(SELF);
      a.map(usage(100_000));
      a.map(cu("in_progress"));
      a.map(cu("completed"));
      const out = a.map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "ls", kind: "execute" });
      expect(out[0]).toEqual({ kind: "compacted", trigger: "auto", preTokens: 100_000 });
      expect(out[1]).toEqual({ kind: "turn", n: 1 });

      const b = mapperFor(SELF);
      b.map(cu("completed"));
      expect(flushCompaction(b.state, req)).toEqual([{ kind: "compacted", trigger: "auto" }]);
      expect(flushCompaction(b.state, req)).toEqual([]);
      // Nothing open, nothing done: nothing to flush.
      b.map(cu("in_progress"));
      expect(flushCompaction(b.state, req)).toEqual([]);
    });

    it("ignored without compaction self", () => {
      const { map, state } = mapperFor(TEST_PROFILE);
      map(usage(100_000));
      expect(map(cu("in_progress"))).toEqual([]);
      expect(map(cu("completed"))).toEqual([]);
      expect(map(cu("failed"))).toEqual([]);
      expect(map(usage(5_000))).toEqual([ctx(5_000)]);
      expect(state.compacting).toBeNull();
    });

    it("legacy only: the usage_update the profile reads still reports, once per compaction", () => {
      const { map } = mapperFor({ ...SELF, compaction: legacyCompaction });
      expect(map(usage(10_000, legacyMeta(150_000)))).toEqual([
        { kind: "compacted", trigger: "auto", preTokens: 150_000 },
        ctx(10_000),
      ]);
      expect(map(usage(10_500))).toEqual([ctx(10_500)]);
      expect(compactedOf(map(usage(9_000, legacyMeta(140_000))))).toHaveLength(1);
    });

    it("both present: in_progress → usage_update with the legacy meta → completed is one compacted", () => {
      const { map } = mapperFor({ ...SELF, compaction: legacyCompaction, compactionCounts: sandcrabCounts });
      map(usage(120_000));
      map(cu("in_progress"));
      expect(map(usage(10_000, legacyMeta(150_000)))).toEqual([ctx(10_000)]);
      // The agent's own count before wins over the last context polvo saw.
      expect(map(cu("completed"))).toEqual([{ kind: "compacted", trigger: "auto", preTokens: 150_000, postTokens: 10_000 }]);
      // The agent speaks compaction_update: a later legacy-shaped update is never a second report.
      expect(compactedOf(map(usage(10_100, legacyMeta(150_000))))).toEqual([]);
    });

    it("both present: completed with _meta first, then the legacy usage_update, is one compacted", () => {
      const { map } = mapperFor({ ...SELF, compaction: legacyCompaction, compactionCounts: sandcrabCounts });
      map(cu("in_progress"));
      const meta = { _meta: { sandcrab: { reason: "auto", method: "summary", tokensBefore: 150_000, tokensAfter: 9_500 } } };
      expect(compactedOf(map(cu("completed", meta)))).toHaveLength(1);
      expect(map(usage(9_800, legacyMeta(150_000)))).toEqual([ctx(9_800)]);
    });

    it("both present: a legacy report then a completed with no in_progress is still one compacted", () => {
      const { map } = mapperFor({ ...SELF, compaction: legacyCompaction });
      expect(compactedOf(map(usage(10_000, legacyMeta(150_000))))).toHaveLength(1);
      expect(map(cu("completed"))).toEqual([]);
      expect(compactedOf(map(usage(10_200)))).toEqual([]);
    });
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

describe("mapUpdate: what a call learns after it starts", () => {
  const tool = (phase: string) => (e: HarnessEvent) => e.kind === "tool" && e.phase === phase;

  it("a call that starts with empty input gets its command in an update (the {} input bug)", () => {
    const { map } = mapper();
    const start = map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Terminal", kind: "execute", status: "pending", rawInput: {} });
    expect(start[1]).toEqual({ kind: "tool", callId: "t1", name: "shell", phase: "start", origin: "harness", summary: "Terminal", stepKind: "terminal" });
    expect(map({ sessionUpdate: "tool_call_update", toolCallId: "t1", title: "sleep 900", rawInput: { command: "sleep 900" } })).toEqual([
      { kind: "tool", callId: "t1", name: "shell", phase: "update", origin: "harness", summary: "sleep 900", input: { command: "sleep 900" } },
    ]);
    // The same frame again says nothing new.
    expect(map({ sessionUpdate: "tool_call_update", toolCallId: "t1", title: "sleep 900", rawInput: { command: "sleep 900" } })).toEqual([]);
  });

  it("a long-running call: the update comes alone, long before the end", () => {
    const { map } = mapper();
    map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Terminal", kind: "execute", status: "pending" });
    const later = map({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "in_progress", rawInput: { command: "npm test" } });
    expect(later.filter(tool("update"))).toHaveLength(1);
    expect(later.filter(tool("end"))).toEqual([]);
    expect(map({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" }).map((e) => (e as { phase?: string }).phase)).toEqual(["end"]);
  });

  it("a completing frame that brings input sends the update before the end, with the output", () => {
    const { map } = mapper();
    map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Terminal", kind: "execute" });
    const out = map({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: "completed",
      title: "ls",
      rawInput: { command: "ls" },
      content: [{ type: "content", content: { type: "text", text: "```console\na.txt\nb.txt\n```" } }],
    });
    expect(out).toEqual([
      { kind: "tool", callId: "t1", name: "shell", phase: "update", origin: "harness", summary: "ls", input: { command: "ls" } },
      { kind: "tool", callId: "t1", name: "shell", phase: "end", origin: "harness", summary: "ls", ok: true, output: { text: "a.txt\nb.txt" } },
    ]);
    // Nothing after the end, whatever comes.
    expect(map({ sessionUpdate: "tool_call_update", toolCallId: "t1", title: "other", rawInput: { command: "pwd" } })).toEqual([]);
  });

  it("output: text content first, else rawOutput as a string or its output, stdout and stderr; no exit code", () => {
    const end = (frame: Record<string, unknown>) => {
      const { map } = mapper();
      map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "x", kind: "execute" });
      return map({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed", ...frame }).find(tool("end")) as { output?: unknown };
    };
    expect(end({ content: [{ type: "content", content: { type: "text", text: "one" } }, { type: "content", content: { type: "text", text: "two" } }] }).output).toEqual({ text: "one\ntwo" });
    expect(end({ rawOutput: "permission check failed" }).output).toEqual({ text: "permission check failed" });
    // The agents' exit code fields are not in any recorded frame, so none is read.
    expect(end({ rawOutput: { stdout: "out", stderr: "err", exitCode: 2 } }).output).toEqual({ text: "out\nerr" });
    expect(end({ rawOutput: { output: "all" } }).output).toEqual({ text: "all" });
    expect(end({}).output).toBeUndefined();
    expect(end({ rawOutput: { exit_code: 0 } }).output).toBeUndefined();
  });

  it("output sent before the completing frame is kept for the end", () => {
    const { map } = mapper();
    map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "x", kind: "execute" });
    map({ sessionUpdate: "tool_call_update", toolCallId: "t1", content: [{ type: "content", content: { type: "text", text: "partial" } }] });
    expect(map({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" })[0]).toMatchObject({ phase: "end", output: { text: "partial" } });
  });

  it("a quiet command has no output: a frame's text that is the call's description is not output", () => {
    const description = { type: "content", content: { type: "text", text: "Create the build folder" } };
    const rawInput = { command: "mkdir build", description: "Create the build folder" };
    // The description as text content on the frame that starts the call.
    const a = mapper();
    a.map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "mkdir build", kind: "execute", status: "pending", rawInput, content: [description] });
    expect(a.map({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" })[0]).not.toHaveProperty("output");
    // On the update that brings the input late, and on the completing frame, beside real output.
    const b = mapper();
    b.map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Terminal", kind: "execute", status: "pending", rawInput: {} });
    b.map({ sessionUpdate: "tool_call_update", toolCallId: "t1", title: "mkdir build", rawInput, content: [description] });
    const end = b.map({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" }).find(tool("end"));
    expect(end).not.toHaveProperty("output");
    const c = mapper();
    c.map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "ls", kind: "execute", rawInput: { command: "ls", description: "List files" } });
    expect(
      c.map({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: "List files" } }, { type: "content", content: { type: "text", text: "a.txt" } }],
      })[0],
    ).toMatchObject({ phase: "end", output: { text: "a.txt" } });
    // The CLI's other spelling of it.
    const d = mapper();
    d.map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "git add", kind: "execute", rawInput: { command: "git add .", command_description: "Stage changes" } });
    expect(
      d.map({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "content", content: { type: "text", text: "Stage changes" } }] })[0],
    ).not.toHaveProperty("output");
  });

  it("a call that starts and ends in one frame keeps that frame's output", () => {
    const { map } = mapper();
    const out = map({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      title: "ls",
      kind: "execute",
      status: "completed",
      rawInput: { command: "ls" },
      content: [{ type: "content", content: { type: "text", text: "a.txt" } }],
    });
    expect(out.find(tool("end"))).toMatchObject({ output: { text: "a.txt" } });
  });

  it("diffs: every file the call changes, the latest text per path, sent again only when changed", () => {
    const { map } = mapper();
    const diff = (path: string, newText: string, oldText?: string) => ({ type: "diff", path, newText, ...(oldText !== undefined ? { oldText } : {}) });
    const start = map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Edit a", kind: "edit", content: [diff("a.ts", "a2", "a1"), diff("b.ts", "b2")] });
    expect(start[1]).toMatchObject({ stepKind: "edit", diff: [{ path: "a.ts", oldText: "a1", newText: "a2" }, { path: "b.ts", newText: "b2" }] });
    expect(map({ sessionUpdate: "tool_call_update", toolCallId: "t1", content: [diff("a.ts", "a2", "a1")] })).toEqual([]);
    const update = map({ sessionUpdate: "tool_call_update", toolCallId: "t1", content: [diff("a.ts", "a3", "a1"), { type: "diff", newText: "no path" }] });
    expect(update).toEqual([
      {
        kind: "tool",
        callId: "t1",
        name: "edit",
        phase: "update",
        origin: "harness",
        summary: "Edit a",
        diff: [{ path: "a.ts", oldText: "a1", newText: "a3" }, { path: "b.ts", newText: "b2" }],
      },
    ]);
  });

  it("kind: app first, then the profile's own, then the ACP kind", () => {
    const kindOf = (frame: Record<string, unknown>, profile: AcpProfile = TEST_PROFILE) =>
      (mapper(profile).map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "x", ...frame })[1] as { stepKind?: string }).stepKind;
    expect(kindOf({ kind: "execute" })).toBe("terminal");
    for (const k of ["edit", "delete", "move"]) expect(kindOf({ kind: k })).toBe("edit");
    expect(kindOf({ kind: "read" })).toBe("read");
    expect(kindOf({ kind: "search" })).toBe("search");
    expect(kindOf({ kind: "fetch" })).toBe("web");
    for (const k of ["think", "switch_mode", "other", "brand_new"]) expect(kindOf({ kind: k })).toBe("other");
    expect(kindOf({})).toBe("other");
    const own: AcpProfile = { ...TEST_PROFILE, stepKind: (v) => (v.name === "Skill" ? "skill" : null) };
    expect(kindOf({ kind: "other", name: "Skill" }, own)).toBe("skill");
    expect(kindOf({ kind: "read", name: "Read" }, own)).toBe("read");
    expect(kindOf({ kind: "execute", title: "mcp.polvo.page_publish" }, own)).toBe("app");
  });

  it("a kind or summary corrected later is an update", () => {
    const { map } = mapper();
    map({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Working", kind: "other" });
    expect(map({ sessionUpdate: "tool_call_update", toolCallId: "t1", kind: "read", title: "Read a.ts" })).toEqual([
      { kind: "tool", callId: "t1", name: "other", phase: "update", origin: "harness", summary: "Read a.ts", stepKind: "read" },
    ]);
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

  it("a profile that counts its tokens apart reads them itself", () => {
    const usage = (u: Record<string, unknown>) => {
      const n = (k: string) => (typeof u[k] === "number" ? u[k] : 0);
      return { inputTokens: n("inputTokens") + n("cachedReadTokens"), outputTokens: n("outputTokens") };
    };
    const profile = { ...TEST_PROFILE, usage };
    expect(usageOfPrompt({ usage: { inputTokens: 8, outputTokens: 4, cachedReadTokens: 900 } }, profile)).toEqual([
      { kind: "usage", inputTokens: 908, outputTokens: 4, mode: "total" },
    ]);
    expect(usageOfPrompt({ usage: { inputTokens: 8, outputTokens: 4, cachedReadTokens: 900 } }, TEST_PROFILE)).toEqual([
      { kind: "usage", inputTokens: 8, outputTokens: 4, mode: "total" },
    ]);
    expect(usageOfPrompt({ usage: { inputTokens: 8 } }, { ...profile, usage: () => null })).toEqual([]);
    expect(usageOfPrompt({ stopReason: "end_turn" }, profile)).toEqual([]);
  });

  it("passes on the cache reads and writes a profile splits out (#359), and only well-formed ones", () => {
    const split = (cacheReadTokens: unknown, cacheWriteTokens: unknown) => ({
      ...TEST_PROFILE,
      usage: () => ({ inputTokens: 1000, outputTokens: 4, cacheReadTokens, cacheWriteTokens }) as never,
    });
    expect(usageOfPrompt({ usage: {} }, split(900, 50))).toEqual([
      { kind: "usage", inputTokens: 1000, outputTokens: 4, cacheReadTokens: 900, cacheWriteTokens: 50, mode: "total" },
    ]);
    expect(usageOfPrompt({ usage: {} }, split(900, undefined))).toEqual([
      { kind: "usage", inputTokens: 1000, outputTokens: 4, cacheReadTokens: 900, mode: "total" },
    ]);
    expect(usageOfPrompt({ usage: {} }, split(-1, "3"))).toEqual([{ kind: "usage", inputTokens: 1000, outputTokens: 4, mode: "total" }]);
  });
});
