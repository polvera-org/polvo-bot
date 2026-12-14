// The stream mapper against real CLI 2.1.322 output (test/fixtures, scrubbed).
import { describe, expect, it } from "vitest";

import { createStreamState, mapClaudeMessage, toolSummary } from "../src/stream.js";
import { lines, mapFixture, ofKind, sessionOf } from "./support.js";

describe("stream mapping", () => {
  it("reply: deltas, the closing whole message, turn, context, usage, exact cost, one result last", () => {
    const events = mapFixture("reply");
    expect(events.map((e) => e.kind)).toEqual([
      "text",
      "turn",
      "context",
      "text",
      "usage",
      "cost",
      "result",
    ]);
    const [delta, whole] = ofKind(events, "text");
    expect(delta).toMatchObject({ delta: true, text: "ok" });
    expect(whole).toMatchObject({ delta: false, text: "ok", messageId: delta!.messageId });
    expect(ofKind(events, "context")[0]).toEqual({
      kind: "context",
      usedTokens: 18_311,
      limitTokens: 1_000_000,
    });
    expect(ofKind(events, "usage")[0]).toEqual({
      kind: "usage",
      inputTokens: 18_307,
      outputTokens: 4,
      mode: "total",
    });
    expect(ofKind(events, "cost")[0]).toEqual({
      kind: "cost",
      microusd: 1_407,
      mode: "total",
      estimated: false,
    });
    expect(events.at(-1)).toMatchObject({
      kind: "result",
      ok: true,
      text: "ok",
      stopReason: "end_turn",
      numTurns: 1,
    });
  });

  it("resume: the run's own cost, though total_cost_usd is cumulative across --resume", () => {
    const raw = lines("resume").at(-1)!;
    expect(raw.total_cost_usd).toBeCloseTo(0.00210434); // the conversation so far
    const events = mapFixture("resume");
    expect(ofKind(events, "cost")[0]!.microusd).toBe(103); // this process only
    expect(ofKind(events, "error")).toEqual([]);
  });

  it("cost falls back to total minus prior when the per-process usage is missing", () => {
    const state = createStreamState({
      conversationId: "c",
      workdir: "/w",
      priorCostMicrousd: 2_001,
    });
    const { model_usage_since_last_result: _drop, ...result } = lines("resume").at(-1)!;
    const cost = mapClaudeMessage(result, state).find((e) => e.kind === "cost");
    expect(cost).toMatchObject({ microusd: 2_104 - 2_001 }); // total 0.00210434 USD
  });

  it("tool: a harness tool and an app tool through MCP, each paired, with origin", () => {
    const tools = ofKind(mapFixture("tool"), "tool");
    expect(tools.map((t) => [t.name, t.phase, t.origin, t.summary, t.ok])).toEqual([
      ["Write", "start", "harness", "Write x.txt", undefined],
      ["Write", "end", "harness", "Write x.txt", true],
      ["mcp__polvo__echo", "start", "app", "echo", undefined],
      ["mcp__polvo__echo", "end", "app", "echo", true],
    ]);
    expect(tools[0]!.input).toEqual({ file_path: "/work/wt/x.txt", content: "hi" });
    // Kinds, the Write's diff (new text only: the CLI's input has no old text), and the output.
    expect(tools.map((t) => [t.phase, t.stepKind, t.diff, t.output])).toEqual([
      ["start", "edit", [{ path: "/work/wt/x.txt", newText: "hi" }], undefined],
      [
        "end",
        undefined,
        undefined,
        {
          text: "File created successfully at: /work/wt/x.txt (file state is current in your context \u2014 no need to Read it back)",
        },
      ],
      ["start", "app", undefined, undefined],
      ["end", undefined, undefined, { text: "echo: ping" }],
    ]);
  });

  it("CLI 2.1.332: a skill is kind skill, a denied Bash is terminal with the refusal as output", () => {
    const tools = ofKind(mapFixture("cli-2.1.332"), "tool");
    const starts = tools.filter((t) => t.phase === "start");
    expect(starts.map((t) => [t.name, t.stepKind])).toEqual([
      ["Skill", "skill"],
      ["mcp__polvo__echo", "app"],
      ["Write", "edit"],
      ["Read", "read"],
      ["Bash", "terminal"],
      ["Bash", "terminal"],
    ]);
    expect(tools.find((t) => t.phase === "end" && t.summary === "Bash touch /outside/outside.txt")).toMatchObject({
      ok: false,
      output: { text: "Denied by the probe." },
    });
  });

  it("an Edit is one diff with its old text; a MultiEdit is one per edit; no update is ever sent", () => {
    const state = createStreamState({ conversationId: "c", workdir: "/w", priorCostMicrousd: 0 });
    const use = (id: string, name: string, input: unknown) => ({
      type: "assistant",
      message: { id: `msg_${id}`, content: [{ type: "tool_use", id, name, input }] },
    });
    const startOf = (msg: unknown) =>
      mapClaudeMessage(msg, state).find((e) => e.kind === "tool" && e.phase === "start");
    expect(startOf(use("e1", "Edit", { file_path: "/w/a.ts", old_string: "a", new_string: "b" }))).toMatchObject({
      stepKind: "edit",
      diff: [{ path: "/w/a.ts", oldText: "a", newText: "b" }],
    });
    expect(
      startOf(
        use("e2", "MultiEdit", {
          file_path: "/w/a.ts",
          edits: [
            { old_string: "a", new_string: "b" },
            { old_string: "c", new_string: "d" },
            { nope: true },
          ],
        }),
      ),
    ).toMatchObject({
      diff: [
        { path: "/w/a.ts", oldText: "a", newText: "b" },
        { path: "/w/a.ts", oldText: "c", newText: "d" },
      ],
    });
    // A Bash call: terminal, no diff; its result's text blocks are its output.
    const bash = startOf(use("b1", "Bash", { command: "ls" }));
    expect(bash).toMatchObject({ stepKind: "terminal" });
    expect(bash).not.toHaveProperty("diff");
    // An Edit with input the CLI would not send has no diff.
    expect(startOf(use("e3", "Edit", { file_path: "/w/a.ts" }))).not.toHaveProperty("diff");
    const result = mapClaudeMessage(
      {
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "b1", content: [{ type: "text", text: "a.ts" }, { type: "text", text: "b.ts" }] },
          ],
        },
      },
      state,
    );
    expect(result).toEqual([
      { kind: "tool", callId: "b1", name: "Bash", phase: "end", origin: "harness", summary: "Bash ls", ok: true, output: { text: "a.ts\nb.ts" } },
    ]);
  });

  it("CLI 2.1.332 (the pin, O-1): skill, app tool, write, two deny rules and a permission-tool no, then the reply", () => {
    // Recorded on Linux on 2026-11-26 with buildClaudeArgs' argv for an edit run with the
    // permission tool; the probe's permission tool answered deny.
    const events = mapFixture("cli-2.1.332");
    const ends = ofKind(events, "tool").filter((t) => t.phase === "end");
    expect(ends.map((t) => [t.name, t.origin, t.summary, t.ok])).toEqual([
      ["Skill", "harness", "Skill polvo:sentinel", true],
      ["mcp__polvo__echo", "app", "echo", true],
      ["Write", "harness", "Write out.txt", true],
      ["Read", "harness", "Read .env", false],
      ["Bash", "harness", "Bash curl -s https://example.com", false],
      ["Bash", "harness", "Bash touch /outside/outside.txt", false],
    ]);
    expect(ofKind(events, "turn")).toHaveLength(7);
    expect(ofKind(events, "error")).toEqual([]);
    expect(ofKind(events, "usage")[0]).toEqual({
      kind: "usage",
      inputTokens: 80_553,
      outputTokens: 762,
      mode: "total",
    });
    expect(ofKind(events, "cost")[0]).toMatchObject({ microusd: 3_477, estimated: false });
    expect(events.at(-1)).toMatchObject({
      kind: "result",
      ok: true,
      text: "QUOKKA-7731",
      stopReason: "end_turn",
      numTurns: 8,
    });
  });

  it("text deltas add up to the whole message", () => {
    const events = mapFixture("summary");
    const texts = ofKind(events, "text");
    const whole = texts.find((t) => !t.delta)!;
    const deltas = texts
      .filter((t) => t.delta && t.messageId === whole.messageId)
      .map((t) => t.text);
    expect(deltas.length).toBeGreaterThan(5);
    expect(deltas.join("")).toBe(whole.text);
  });

  it("max turns: a failed result with the CLI's subtype as stop reason", () => {
    const result = ofKind(mapFixture("error-max-turns"), "result")[0]!;
    expect(result).toMatchObject({
      ok: false,
      stopReason: "error_max_turns",
      text: "Reached maximum number of turns (1)",
    });
  });

  it("a refused harness tool ends with ok false", () => {
    const ends = ofKind(mapFixture("permission-tool"), "tool").filter((t) => t.phase === "end");
    expect(ends.map((t) => t.ok)).toEqual([true, false]);
  });

  it("an app tool that outlives MCP_TOOL_TIMEOUT ends with ok false and the run goes on", () => {
    const events = mapFixture("mcp-timeout");
    const end = ofKind(events, "tool").find((t) => t.phase === "end")!;
    expect(end).toMatchObject({ name: "mcp__polvo__slow", origin: "app", ok: false });
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
  });

  it("skills: the Skill tool call is a harness tool, and the injected skill body is not text", () => {
    const events = mapFixture("skill-sentinel");
    expect(ofKind(events, "tool")[0]).toMatchObject({
      name: "Skill",
      summary: "Skill polvo-run:sentinel",
    });
    expect(
      ofKind(events, "text").every((t) => !t.text.includes("Base directory for this skill")),
    ).toBe(true);
    expect(events.at(-1)).toMatchObject({ kind: "result", text: "PERIWINKLE-42" });
  });

  it("manual compaction: compacted with the token count before, context after, cost of the summary", () => {
    const events = mapFixture("compact-manual");
    expect(ofKind(events, "compacted")).toEqual([
      { kind: "compacted", trigger: "manual", preTokens: 9_112, postTokens: 620 },
    ]);
    expect(ofKind(events, "context")).toEqual([
      { kind: "context", usedTokens: 620, limitTokens: 1_000_000 },
    ]);
    expect(ofKind(events, "usage")[0]).toMatchObject({ inputTokens: 22_312, outputTokens: 382 });
    expect(ofKind(events, "cost")[0]!.microusd).toBe(792);
    expect(ofKind(events, "text")).toEqual([]); // the summary the CLI replays as a user message
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
  });

  it("automatic compaction the CLI tried on resume and could not do is a non-fatal error", () => {
    const events = mapFixture("compact-auto-failed");
    expect(ofKind(events, "error")).toEqual([
      {
        kind: "error",
        message: "claude could not compact its context (too_few_groups)",
        fatal: false,
      },
    ]);
    expect(ofKind(events, "context")[0]!.usedTokens).toBe(300_046);
  });

  it("an auto compact boundary maps to trigger auto", () => {
    const state = createStreamState({
      conversationId: "c",
      workdir: "/w",
      priorCostMicrousd: 0,
      model: "claude-opus-5-5",
    });
    const events = mapClaudeMessage(
      {
        type: "system",
        subtype: "compact_boundary",
        compact_metadata: { trigger: "auto", pre_tokens: 812_000, post_tokens: 31_000 },
      },
      state,
    );
    expect(events).toEqual([
      { kind: "compacted", trigger: "auto", preTokens: 812_000, postTokens: 31_000 },
      { kind: "context", usedTokens: 31_000, limitTokens: 1_000_000 },
    ]);
  });

  it("init with the expected id adds nothing; another id is reported", () => {
    const init = lines("reply")[0]!;
    const same = createStreamState({
      conversationId: sessionOf("reply"),
      workdir: "/w",
      priorCostMicrousd: 0,
    });
    expect(mapClaudeMessage(init, same)).toEqual([]);
    expect(same.model).toBe("claude-haiku-5-5");
    const fresh = createStreamState({ conversationId: null, workdir: "/w", priorCostMicrousd: 0 });
    expect(mapClaudeMessage(init, fresh)).toEqual([
      { kind: "conversation", id: sessionOf("reply") },
    ]);
  });

  it("not signed in: is_error with subtype success is a failure", () => {
    const state = createStreamState({ conversationId: "c", workdir: "/w", priorCostMicrousd: 0 });
    const events = mapClaudeMessage(
      {
        type: "result",
        subtype: "success",
        is_error: true,
        result: "Not logged in",
        api_error_status: 401,
        total_cost_usd: 0,
      },
      state,
    );
    expect(events.at(-1)).toMatchObject({
      kind: "result",
      ok: false,
      text: "Not logged in",
      stopReason: "error",
    });
  });

  it("nothing follows a result, and subagent messages are not this run's", () => {
    const state = createStreamState({ conversationId: "c", workdir: "/w", priorCostMicrousd: 0 });
    const assistant = lines("reply").find((l) => l.type === "assistant")!;
    expect(mapClaudeMessage({ ...assistant, parent_tool_use_id: "toolu_x" }, state)).toEqual([]);
    mapClaudeMessage(lines("reply").at(-1), state);
    expect(mapClaudeMessage(assistant, state)).toEqual([]);
  });

  it("summaries are one line, relative to the workdir, and never cut (the run log redacts, then cuts)", () => {
    expect(toolSummary("Read", { file_path: "/work/wt/src/a.ts" }, "/work/wt")).toBe(
      "Read src/a.ts",
    );
    expect(toolSummary("Read", { file_path: "/etc/hosts" }, "/work/wt")).toBe("Read /etc/hosts");
    expect(toolSummary("Bash", { command: `echo ${"x".repeat(200)}\nsecond` })).toBe(
      `Bash echo ${"x".repeat(200)}`,
    );
    // An obviously fake key across the old 80-character cut stays whole for the redactor.
    const secret = "sk-fake-not-a-real-key-0000";
    expect(toolSummary("Bash", { command: `echo ${"x".repeat(60)} ${secret}` })).toContain(secret);
    expect(toolSummary("mcp__polvo__page_publish", { page: "x" })).toBe("page_publish");
  });
});
