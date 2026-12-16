import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import {
  CARD_KINDS,
  END_REASONS,
  RUN_EVENT_TYPES,
  RUN_STATES,
  SEGMENT_REASONS,
  STEP_KINDS,
  TERMINAL_RUN_STATES,
  automationGraphSchema,
  canonicalJson,
  cardSchema,
  checkBundle,
  contentHash,
  defineNode,
  agentToolGrants,
  defineTool,
  harnessEventSchema,
  isRunEvent,
  isTerminalRunState,
  mcpToolName,
  resolvePluginConfig,
  runEventBodySchema,
  runEventSchema,
  stepKindSchema,
  toolDiffSchema,
  toolOutputSchema,
  validatePluginConfig,
  type Bundle,
  type HarnessDiff,
  type HarnessEvent,
  type KernelEvents,
  type NodeType,
  type RunEvent,
  type RunEventBody,
  type RunEventOf,
  type SettingsSchema,
  type StepKind,
  type ToolDef,
  type ToolDiff,
  type ToolOutput,
} from "../src/index.js";
import { assertRunLog, checkRunLog } from "../src/testing/index.js";

// Plugins add their own events by declaration merging. Other packages write
// `declare module "@polvo/kernel"`; inside this package the public index stands in for it.
declare module "../src/index.js" {
  interface KernelEvents {
    "sample.pinged": { spaceId: string; n: number };
  }
}

describe("run states", () => {
  it("has the architecture's states and end reasons", () => {
    expect(RUN_STATES).toEqual([
      "queued",
      "running",
      "succeeded",
      "failed",
      "cancelled",
      "capped",
      "timed_out",
    ]);
    expect(END_REASONS).toContain("idle");
    expect(TERMINAL_RUN_STATES.every((s) => isTerminalRunState(s))).toBe(true);
    expect(isTerminalRunState("running")).toBe(false);
    expect(isTerminalRunState("queued")).toBe(false);
  });
});

describe("run events", () => {
  const at = "2026-11-10T04:00:00.000Z";
  const report = {
    state: "succeeded",
    endReason: null,
    summary: "Done.",
    files: [{ path: "a.ts", status: "modified", additions: 2, deletions: 1, hidden: false }],
    additions: 2,
    deletions: 1,
    costMicrousd: 12_000,
    estimated: false,
    turns: 1,
    durationMs: 900,
  } as const;
  const bodies: RunEventBody[] = [
    { type: "run.status", status: "queued" },
    {
      type: "segment.started",
      threadId: "t1",
      segmentIndex: 1,
      reason: "compact",
      previousSessionId: "s0",
      summary: "So far: the hero is done.",
    },
    {
      type: "router.picked",
      harness: "claude",
      model: "sonnet",
      source: "router",
      reason: "A small edit.",
    },
    { type: "run.status", status: "running" },
    { type: "text.delta", messageId: "m1", text: "Hi" },
    { type: "text.done", messageId: "m1" },
    {
      type: "tool.started",
      toolCallId: "c1",
      name: "page_publish",
      origin: "app",
      summary: "Publish page",
      input: { page: "launch" },
      kind: "app",
    },
    {
      type: "tool.updated",
      toolCallId: "c1",
      summary: "Publish the launch page",
      kind: "app",
      input: { page: "launch", version: 3 },
    },
    {
      type: "approval.requested",
      approvalId: "a1",
      toolCallId: "c1",
      action: "Publish page",
      summary: "launch v3",
      expiresAt: at,
    },
    { type: "approval.resolved", approvalId: "a1", status: "approved", via: "app" },
    { type: "tool.progress", toolCallId: "c1", message: "Uploading" },
    {
      type: "card",
      toolCallId: "c1",
      card: { kind: "link", title: "Launch", url: "http://x/p" },
    },
    { type: "tool.finished", toolCallId: "c1", name: "page_publish", ok: true, durationMs: 12 },
    { type: "run.queue", ahead: 0 },
    {
      type: "child.started",
      childId: "c1",
      childThreadId: "t2",
      agentId: "a2",
      title: "Fix the dates",
      kind: "stacked",
      branch: "agent/fix-dates",
      task: "Fix the date parsing.",
    },
    {
      type: "child.merged",
      childId: "c1",
      childThreadId: "t2",
      title: "Fix the dates",
      sha: "abc123",
      files: 2,
      additions: 10,
      deletions: 3,
    },
    {
      type: "review.requested",
      reviewItemId: "r1",
      childId: "c1",
      childThreadId: "t2",
      title: "Fix the dates",
      kind: "child_merge",
      reasons: ["lines"],
      files: 30,
      lines: 1200,
    },
    { type: "context.compacted", trigger: "auto", preTokens: 190_000 },
    {
      type: "context.compacted",
      trigger: "manual",
      preTokens: 136_000,
      postTokens: 9_000,
      postTokensEstimated: true,
    },
    {
      type: "usage",
      turns: 1,
      costMicrousd: 12_000,
      estimated: false,
      inputTokens: 1200,
      outputTokens: 80,
      cacheReadTokens: 100,
      cacheWriteTokens: 40,
      contextTokens: 40_000,
      contextLimitTokens: 200_000,
    },
    {
      type: "usage.request",
      requestIndex: 1,
      mode: "delta",
      inputTokens: 20,
      outputTokens: 3,
      cacheReadTokens: 10,
      cacheWriteTokens: 4,
      costMicrousd: 42,
      estimated: true,
      contextTokens: 20,
    },
    {
      type: "notice",
      code: "guard_refused",
      message: "Refused",
      toolName: "write",
      rule: "control",
      matchedText: "settings",
    },
    { type: "notice", code: "commits_folded", message: "2 commits were folded into your changes." },
    { type: "notice", code: "auto_approved", message: "Allowed: run a command.", toolCallId: "c1" },
    { type: "error", message: "A tool failed." },
    { type: "report", report: { ...report, files: [...report.files] } },
    { type: "run.status", status: "succeeded" },
  ];
  const log: RunEvent[] = bodies.map((b, i) => ({ runId: "r1", seq: i + 1, at, ...b }));

  it("has a schema for every event type, and the type list matches the union", () => {
    expect(new Set(bodies.map((b) => b.type))).toEqual(new Set(RUN_EVENT_TYPES));
    expect(runEventBodySchema.options.map((o) => o.shape.type.value).sort()).toEqual(
      [...RUN_EVENT_TYPES].sort(),
    );
    for (const b of bodies) expect(runEventBodySchema.parse(b)).toEqual(b);
    for (const e of log) expect(runEventSchema.parse(e)).toEqual(e);
    expect(isRunEvent(log[0])).toBe(true);
  });

  it("requires positive usage request indexes and validates the cache counts", () => {
    const request = bodies.find((body) => body.type === "usage.request")!;
    for (const invalid of [
      { requestIndex: 0 },
      { mode: "average" },
      { cacheReadTokens: -1 },
      { cacheWriteTokens: 0.5 },
      { extra: true },
    ]) {
      expect(runEventBodySchema.safeParse({ ...request, ...invalid }).success).toBe(false);
    }
  });

  it("rejects unknown types, unknown fields, missing envelope fields and bad values", () => {
    expect(isRunEvent({ runId: "r", seq: 1, at, type: "diff.summary" })).toBe(false);
    expect(
      isRunEvent({ runId: "r", seq: 1, at, type: "text.done", messageId: "m", extra: 1 }),
    ).toBe(false);
    expect(isRunEvent({ runId: "r", seq: 0, at, type: "text.done", messageId: "m" })).toBe(false);
    expect(isRunEvent({ seq: 1, at, type: "text.done", messageId: "m" })).toBe(false);
    expect(isRunEvent({ runId: "r", seq: 1, at, type: "run.status", status: "canceled" })).toBe(
      false,
    );
    expect(
      isRunEvent({
        runId: "r",
        seq: 1,
        at,
        type: "usage",
        turns: 1,
        costMicrousd: 0.5,
        estimated: false,
      }),
    ).toBe(false);
    expect(
      isRunEvent({
        runId: "r",
        seq: 1,
        at,
        type: "segment.started",
        threadId: "t",
        segmentIndex: 0,
        reason: "new",
        previousSessionId: null,
      }),
    ).toBe(false);
    expect(
      isRunEvent({
        runId: "r",
        seq: 1,
        at,
        type: "segment.started",
        threadId: "t",
        segmentIndex: 1,
        reason: "restart",
        previousSessionId: null,
      }),
    ).toBe(false);
  });

  it("names the four reasons a segment starts", () => {
    expect(SEGMENT_REASONS).toEqual(["new", "clear", "compact", "workspace-changed"]);
  });

  it("narrows by type", () => {
    expectTypeOf<RunEventOf<"segment.started">["reason"]>().toEqualTypeOf<
      "new" | "clear" | "compact" | "workspace-changed"
    >();
    expectTypeOf<RunEventOf<"usage">["costMicrousd"]>().toEqualTypeOf<number>();
  });

  it("keeps the card set closed", () => {
    expect(cardSchema.options.map((o) => o.shape.kind.value)).toEqual([...CARD_KINDS]);
    expect(cardSchema.safeParse({ kind: "html", body: "<b>x</b>" }).success).toBe(false);
    expect(
      cardSchema.safeParse({ kind: "document", title: "T", body: "md", script: "x" }).success,
    ).toBe(false);
  });

  it("takes a voice call's card, with its work, whether it was carried and its summary when it has one", () => {
    const call = {
      kind: "call",
      callSessionId: "s1",
      startedAt: "2026-11-27T10:00:00.000Z",
      durationMs: 65_000,
      tasks: [{ title: "Open invoices", state: "running", sessionId: "s2" }],
      carried: false,
    };
    expect(cardSchema.safeParse(call).success).toBe(true);
    expect(cardSchema.safeParse({ ...call, tasks: [{ title: "x", state: "lost", sessionId: "s2" }] }).success).toBe(false);
    expect(cardSchema.safeParse({ ...call, transcript: "everything" }).success).toBe(false);
    expect(cardSchema.safeParse({ ...call, durationMs: -1 }).success).toBe(false);
    // The summary is optional: a card from before summaries still parses.
    expect(cardSchema.safeParse({ ...call, summary: "The owner asked about invoices." }).success).toBe(true);
    expect(cardSchema.safeParse({ ...call, summary: 42 }).success).toBe(false);
  });

  it("takes the files an agent delivered: one to ten attachments by id, name, type and size", () => {
    const file = (n: number) => ({ id: `a${n}`, name: `f${n}.pdf`, mediaType: "application/pdf", sizeBytes: n });
    const files = { kind: "files", files: [file(1), file(0)] };
    expect(cardSchema.safeParse(files).success).toBe(true);
    expect(cardSchema.safeParse({ ...files, files: [] }).success).toBe(false);
    expect(cardSchema.safeParse({ ...files, files: Array.from({ length: 11 }, (_, i) => file(i)) }).success).toBe(false);
    expect(cardSchema.safeParse({ ...files, files: [{ ...file(1), sizeBytes: -1 }] }).success).toBe(false);
    // The card carries no URL and no path: the chat it is drawn in builds them.
    expect(cardSchema.safeParse({ ...files, files: [{ ...file(1), url: "/x" }] }).success).toBe(false);
    expect(cardSchema.safeParse({ ...files, files: [{ ...file(1), path: "/data/x" }] }).success).toBe(false);
  });

  describe("tool rows: kind, late input, diff and output", () => {
    const started = {
      type: "tool.started",
      toolCallId: "c1",
      name: "Bash",
      origin: "harness",
      summary: "Run a command",
    } as const;
    const finished = { type: "tool.finished", toolCallId: "c1", name: "Bash", ok: true } as const;
    const parses = (v: unknown) => runEventBodySchema.safeParse(v).success;

    it("has the closed list of step kinds, and puts tool.updated right after tool.started", () => {
      expect(STEP_KINDS).toEqual(["terminal", "edit", "read", "search", "web", "skill", "app", "other"]);
      expect(stepKindSchema.options).toEqual([...STEP_KINDS]);
      expect(RUN_EVENT_TYPES.indexOf("tool.updated")).toBe(RUN_EVENT_TYPES.indexOf("tool.started") + 1);
      expectTypeOf<StepKind>().toEqualTypeOf<(typeof STEP_KINDS)[number]>();
      expectTypeOf<RunEventOf<"tool.updated">["kind"]>().toEqualTypeOf<StepKind | undefined>();
      expectTypeOf<RunEventOf<"tool.finished">["output"]>().toEqualTypeOf<ToolOutput | undefined>();
      expectTypeOf<RunEventOf<"tool.started">["diff"]>().toEqualTypeOf<ToolDiff[] | undefined>();
    });

    it("keeps every new field optional, so stored runs still parse", () => {
      expect(parses(started)).toBe(true);
      expect(parses(finished)).toBe(true);
      expect(parses({ type: "tool.updated", toolCallId: "c1" })).toBe(true);
      expect(parses({ type: "notice", code: "auto_approved", message: "m" })).toBe(true);
    });

    it("takes a kind and a diff on start and update, and output on finish", () => {
      const diff = [
        { path: "a.ts", oldText: "a\nb\n", newText: "a\nc\n", startLine: 12 },
        { path: "new.ts", newText: "export {};\n" },
        { path: ".env", omitted: "sensitive" },
        { path: "logo.png", omitted: "binary" },
        { path: "big.json", omitted: "too_large" },
      ];
      const output = { text: "ok\n", truncated: false, exitCode: 0 };
      const ok = [
        { ...started, kind: "edit", diff },
        { type: "tool.updated", toolCallId: "c1", summary: "Edit a.ts", kind: "edit", input: { file_path: "a.ts" }, diff },
        { ...finished, output },
        { ...finished, output: { text: "…tail", truncated: true } },
      ];
      for (const b of ok) expect(runEventBodySchema.parse(b)).toEqual(b);
      expect(toolDiffSchema.parse(diff[0])).toEqual(diff[0]);
      expect(toolOutputSchema.parse(output)).toEqual(output);
    });

    it("rejects a kind outside the list, a malformed diff or output, and unknown fields", () => {
      expect(parses({ ...started, kind: "shell" })).toBe(false);
      expect(parses({ type: "tool.updated", toolCallId: "c1", kind: "Bash" })).toBe(false);
      expect(parses({ type: "tool.updated", summary: "no id" })).toBe(false);
      expect(parses({ type: "tool.updated", toolCallId: "c1", name: "Bash" })).toBe(false);
      // A diff entry is either text or an omission, never both, never neither.
      expect(toolDiffSchema.safeParse({ path: "a.ts" }).success).toBe(false);
      expect(toolDiffSchema.safeParse({ path: "a.ts", oldText: "a" }).success).toBe(false);
      expect(toolDiffSchema.safeParse({ path: "a", newText: "b", omitted: "binary" }).success).toBe(false);
      expect(toolDiffSchema.safeParse({ path: "a", omitted: "secret" }).success).toBe(false);
      expect(toolDiffSchema.safeParse({ path: "a", newText: "b", startLine: 0 }).success).toBe(false);
      expect(toolDiffSchema.safeParse({ path: "a", newText: "b", startLine: 1.5 }).success).toBe(false);
      expect(toolDiffSchema.safeParse({ path: "a", newText: "b", hunks: [] }).success).toBe(false);
      // Output says whether it was cut; the exit code is an integer.
      expect(toolOutputSchema.safeParse({ text: "x" }).success).toBe(false);
      expect(toolOutputSchema.safeParse({ text: "x", truncated: false, exitCode: 1.5 }).success).toBe(false);
      expect(toolOutputSchema.safeParse({ text: "x", truncated: false, stderr: "" }).success).toBe(false);
      // Output belongs on the finish, a diff on start or update.
      expect(parses({ ...started, output: { text: "x", truncated: false } })).toBe(false);
      expect(parses({ ...finished, diff: [] })).toBe(false);
      expect(parses({ ...finished, kind: "terminal" })).toBe(false);
      expect(parses({ type: "notice", code: "auto_approved", message: "m", toolCallId: 3 })).toBe(false);
    });
  });

  it("checkRunLog accepts a well-formed log and names each broken invariant", () => {
    expect(checkRunLog(log)).toEqual([]);
    expect(() => assertRunLog(log)).not.toThrow();
    expect(checkRunLog(log.slice(0, 5), { complete: false })).toEqual([]);

    const renumber = (events: RunEventBody[]) =>
      events.map((b, i) => ({ runId: "r1", seq: i + 1, at, ...b }));
    const without = (type: string) => renumber(bodies.filter((b) => b.type !== type));
    expect(checkRunLog(log.slice(0, 5))).toEqual([
      "the log does not end with a terminal run.status",
    ]);
    expect(checkRunLog(log.slice(1))[0]).toMatch(/seq is 2, expected 1/);
    expect(checkRunLog(renumber(bodies.slice(1)))).toContain(
      "the first event must be run.status queued",
    );
    expect(checkRunLog(without("report"))).toContain(
      "report must come immediately before the terminal run.status",
    );
    expect(checkRunLog(without("tool.finished")).join("\n")).toMatch(
      /tool call c1 \(page_publish\) has no tool.finished/,
    );
    expect(checkRunLog(renumber([...bodies, { type: "error", message: "late" }]))).toContain(
      "nothing may follow the terminal run.status",
    );
    expect(
      checkRunLog(renumber([bodies[0]!, bodies[3]!, bodies[1]!, ...bodies.slice(4)])).join("\n"),
    ).toMatch(/segment.started must be the second event/);
    // A tool.updated only between its call's tool.started and tool.finished.
    const updated: RunEventBody = { type: "tool.updated", toolCallId: "c1", input: { page: "x" } };
    const finishedAt = bodies.findIndex((b) => b.type === "tool.finished");
    expect(
      checkRunLog(
        renumber([...bodies.slice(0, finishedAt + 1), updated, ...bodies.slice(finishedAt + 1)]),
      ),
    ).toContain(`event ${finishedAt + 2}: tool.updated for c1 outside its call`);
    expect(
      checkRunLog(renumber([...bodies.slice(0, 2), { ...updated, toolCallId: "c9" }, ...bodies.slice(2)])),
    ).toContain("event 3: tool.updated for c9 outside its call");
    expect(() => assertRunLog([])).toThrow(/empty/);
  });
});

describe("harness events", () => {
  it("accepts every kind, including context usage and the compaction signal", () => {
    const events: HarnessEvent[] = [
      { kind: "conversation", id: "c1" },
      { kind: "text", messageId: "m1", text: "x", delta: true },
      {
        kind: "tool",
        callId: "t1",
        name: "Edit",
        phase: "start",
        origin: "harness",
        summary: "Edit a.ts",
        input: {},
      },
      {
        kind: "tool",
        callId: "t1",
        name: "Edit",
        phase: "end",
        origin: "harness",
        summary: "Edit a.ts",
        ok: true,
      },
      { kind: "turn", n: 1 },
      { kind: "usage", inputTokens: 1, outputTokens: 1, mode: "delta" },
      { kind: "cost", microusd: 10, mode: "total", estimated: false },
      { kind: "context", usedTokens: 190_000, limitTokens: null },
      { kind: "compacted", trigger: "auto", preTokens: 190_000 },
      {
        kind: "compacted",
        trigger: "manual",
        preTokens: 190_000,
        postTokens: 12_000,
        postTokensEstimated: true,
      },
      { kind: "result", ok: true, text: "done", stopReason: "end_turn" },
      { kind: "error", message: "m", fatal: false },
    ];
    for (const e of events) expect(harnessEventSchema.parse(e)).toEqual(e);
    expect(
      harnessEventSchema.safeParse({ kind: "cost", microusd: 0.5, mode: "total", estimated: false })
        .success,
    ).toBe(false);
    expect(
      harnessEventSchema.safeParse({ kind: "text", text: "no id", delta: false }).success,
    ).toBe(false);
    for (const bad of [
      { postTokens: -1 },
      { postTokens: 1.5 },
      { postTokensEstimated: "yes" },
    ])
      expect(
        harnessEventSchema.safeParse({ kind: "compacted", trigger: "auto", ...bad }).success,
      ).toBe(false);
    for (const bad of [{ postTokens: -1 }, { postTokensEstimated: 1 }])
      expect(
        runEventBodySchema.safeParse({ type: "context.compacted", trigger: "auto", ...bad }).success,
      ).toBe(false);
  });

  it("lets a tool call report its kind, late input, diff and output, all optional", () => {
    const base = { kind: "tool", callId: "t1", name: "Bash", origin: "harness", summary: "Run" } as const;
    const diff: HarnessDiff[] = [
      { path: "a.ts", oldText: "a\n", newText: "b\n" },
      { path: "new.ts", newText: "x\n" },
    ];
    const events: HarnessEvent[] = [
      { ...base, phase: "start", input: {}, stepKind: "terminal" },
      { ...base, phase: "update", input: { command: "sleep 900" }, stepKind: "terminal" },
      { ...base, phase: "update", summary: "Edit", stepKind: "edit", diff },
      { ...base, phase: "end", ok: true, output: { text: "done\n", exitCode: 0 } },
      { ...base, phase: "end", ok: false, output: { text: "" } },
      { ...base, phase: "end", ok: true },
    ];
    for (const e of events) expect(harnessEventSchema.parse(e)).toEqual(e);
    const bad = (extra: Record<string, unknown>) =>
      harnessEventSchema.safeParse({ ...base, phase: "start", ...extra }).success;
    expect(bad({ phase: "progress" })).toBe(false);
    expect(bad({ stepKind: "shell" })).toBe(false);
    expect(bad({ diff: [{ path: "a.ts" }] })).toBe(false);
    expect(bad({ diff: [{ path: "a.ts", newText: "b", startLine: 1 }] })).toBe(false); // the engine trims, not the harness
    expect(bad({ output: { text: "x", exitCode: 1.5 } })).toBe(false);
    expect(bad({ output: { text: "x", truncated: true } })).toBe(false); // raw: the engine cuts it
    expectTypeOf<Extract<HarnessEvent, { kind: "tool" }>["stepKind"]>().toEqualTypeOf<StepKind | undefined>();
  });
});

describe("kernel events", () => {
  it("carries threadId on session and run events, and takes plugin events by declaration merging", () => {
    expectTypeOf<KernelEvents["run.finished"]["threadId"]>().toEqualTypeOf<string | null>();
    expectTypeOf<KernelEvents["thread.changed"]>().toEqualTypeOf<{
      spaceId: string;
      threadId: string;
    }>();
    expectTypeOf<KernelEvents["agent.deleted"]>().toEqualTypeOf<{ spaceId: string; agentId: string }>();
    expectTypeOf<KernelEvents["sample.pinged"]>().toEqualTypeOf<{ spaceId: string; n: number }>();
  });
});

describe("plugin settings", () => {
  const schema: SettingsSchema = {
    fields: [
      { key: "name", kind: "text", label: "Name", required: true },
      { key: "retries", kind: "number", label: "Retries", default: 2 },
      { key: "on", kind: "toggle", label: "On", default: false },
      { key: "agent", kind: "select", label: "Agent", options: { from: "agents" } },
      {
        key: "size",
        kind: "select",
        label: "Size",
        options: [
          { value: "s", label: "S" },
          { value: "l", label: "L" },
        ],
      },
      { key: "apiKey", kind: "secret", label: "Key", credentialType: "api_key", required: true },
    ],
  };

  it("applies defaults and returns only declared, non-secret values", () => {
    expect(validatePluginConfig(schema, { name: "x", agent: "ag1", size: "l" })).toEqual({
      ok: true,
      config: { name: "x", retries: 2, on: false, agent: "ag1", size: "l" },
    });
    expect(validatePluginConfig(undefined, {})).toEqual({ ok: true, config: {} });
  });

  it("reports every problem by field", () => {
    const r = validatePluginConfig(schema, {
      retries: "3",
      on: "yes",
      size: "xl",
      apiKey: "sk",
      stray: 1,
    });
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(Object.fromEntries(r.issues.map((i) => [i.key, i.message]))).toEqual({
        name: "required",
        retries: "must be a number",
        on: "must be on or off",
        size: "must be one of the options",
        apiKey: "secret settings are saved as credentials, not in the config",
        stray: "unknown setting",
      });
  });

  it("resolves stored state leniently for enable", () => {
    expect(
      resolvePluginConfig(schema, { retries: "bad", on: true, stray: 1, apiKey: "sk" }),
    ).toEqual({ retries: 2, on: true });
  });
});

describe("tools and nodes", () => {
  const tool = defineTool({
    name: "sample_sum",
    title: "Sum",
    description: "Adds two numbers.",
    input: z.strictObject({ a: z.number(), b: z.number().default(1) }),
    output: z.strictObject({ sum: z.number() }),
    effect: "read",
    execute: (input) => Promise.resolve({ output: { sum: input.a + input.b } }),
  });

  it("infers input and output types, and a specific tool fits the general registry type", () => {
    expectTypeOf<Parameters<typeof tool.execute>[0]>().toEqualTypeOf<{ a: number; b: number }>();
    const general: ToolDef = tool;
    expect(general.name).toBe("sample_sum");
    expect(mcpToolName(tool.name)).toBe("mcp__polvo__sample_sum");
  });

  it("validates names and the outward rule eagerly", () => {
    expect(() => defineTool({ ...tool, name: "Sum" })).toThrow(/invalid tool name/);
    expect(() => defineTool({ ...tool, name: "sample.sum" })).toThrow(/invalid tool name/);
    expect(() => defineTool({ ...tool, effect: "outward" })).toThrow(/confirm/);
    expect(() => defineTool({ ...tool, everyAgent: true, effect: "write" })).toThrow(/every agent/);
    expect(() => defineTool({ ...tool, everyAgent: true, credentialSlots: ["apiKey"] })).toThrow(/every agent/);
    expect(defineTool({ ...tool, everyAgent: true }).everyAgent).toBe(true);
    expect(() => defineTool({ ...tool, helperKeeps: true, credentialSlots: ["apiKey"] })).toThrow(/kept by a helper/);
    expect(defineTool({ ...tool, helperKeeps: true, effect: "write" }).helperKeeps).toBe(true);
  });

  it("grants an agent its listed tools, then every everyAgent tool", () => {
    const def = (name: string, extra: Partial<ToolDef> = {}): ToolDef => ({ ...tool, name, ...extra });
    const tools = [
      def("page_list"),
      def("search_web", { everyAgent: true }),
      def("ask_web", { everyAgent: true }),
      def("auto_only", { surface: ["automation"] }),
      def("auto_every", { everyAgent: true, surface: ["automation"] }),
    ];
    const registry = {
      tools: () => tools.map((value) => ({ value })),
      tool: (name: string) => {
        const value = tools.find((t) => t.name === name);
        return value ? { value } : undefined;
      },
    };
    expect(agentToolGrants([], registry)).toEqual(["search_web", "ask_web"]);
    expect(agentToolGrants(["ask_web", "page_list", "gone", "auto_only"], registry)).toEqual([
      "ask_web",
      "page_list",
      "search_web",
    ]);
  });

  it("validates node types and kinds eagerly, and a specific node fits the general type", () => {
    const node = defineNode({
      type: "sample.wait",
      kind: "action",
      label: "Wait",
      description: "Waits.",
      config: z.strictObject({ minutes: z.number() }),
      output: z.strictObject({ until: z.string() }),
      run: (ctx) =>
        Promise.resolve({
          status: "waiting",
          wait: {
            kind: "until",
            ref: new Date(Date.now() + ctx.config.minutes * 60_000).toISOString(),
          },
        }),
      resume: (_ctx, wait) => Promise.resolve({ status: "succeeded", output: { until: wait.ref } }),
    });
    const general: NodeType = node;
    expect(general.type).toBe("sample.wait");
    expect(() => defineNode({ ...node, type: "wait" })).toThrow(/invalid node type/);
    expect(() => defineNode({ ...node, kind: "trigger" })).toThrow(/arm/);
  });
});

describe("graphs and bundles", () => {
  const graph = {
    nodes: [
      {
        id: "start",
        type: "core.schedule",
        config: { at: "daily 09:00" },
        position: { x: 0, y: 0 },
      },
      {
        id: "ask",
        type: "core.prompt_agent",
        config: { agentId: "a", prompt: "{{trigger.firedAt}}" },
        position: { x: 200, y: 0 },
        policy: { retries: 1 },
      },
    ],
    edges: [{ id: "e1", source: "start", target: "ask" }],
  };

  it("checks the graph's shape and limits", () => {
    expect(automationGraphSchema.parse(graph)).toEqual(graph);
    expect(
      automationGraphSchema.safeParse({ ...graph, nodes: [{ ...graph.nodes[0], id: "Start" }] })
        .success,
    ).toBe(false);
    const many = Array.from({ length: 101 }, (_, i) => ({ ...graph.nodes[0]!, id: `n${i}` }));
    expect(automationGraphSchema.safeParse({ nodes: many, edges: [] }).success).toBe(false);
  });

  it("checks a bundle and names its problems", () => {
    const bundle: Bundle = {
      skills: [
        {
          key: "research/digest",
          version: 1,
          name: "Digest",
          summary: "s",
          description: "d",
          body: "# b",
          files: [{ path: "refs/a.md", content: "a" }],
        },
      ],
      agents: [
        {
          key: "research/editor",
          version: 2,
          name: "Editor",
          summary: "s",
          description: "d",
          instructions: "i",
          avatarSeed: "ed",
          tools: ["research_web"],
          skills: ["research/digest"],
          directChat: true,
        },
      ],
      automations: [
        {
          key: "research/routine",
          version: 1,
          name: "Routine",
          summary: "s",
          graph,
          agents: ["research/editor"],
          installOnEnable: true,
        },
      ],
    };
    expect(checkBundle(bundle)).toEqual([]);
    expect(checkBundle({ skills: [bundle.skills![0]!, bundle.skills![0]!] })).toEqual([
      'skills: duplicate key "research/digest"',
    ]);
    expect(
      checkBundle({
        skills: [{ ...bundle.skills![0]!, files: [{ path: "../x", content: "" }] }],
      })[0],
    ).toMatch(/must stay inside the skill/);
    expect(checkBundle({ agents: [{ ...bundle.agents![0]!, version: 0 }] })[0]).toMatch(/version/);
  });

  it("hashes content the same whatever the key order", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: undefined, c: null }], e: undefined })).toBe(
      '{"a":[2,{"c":null}],"b":1}',
    );
    expect(contentHash({ name: "x", body: "y" })).toBe(contentHash({ body: "y", name: "x" }));
    expect(contentHash({ name: "x", body: "y" })).not.toBe(contentHash({ name: "x", body: "z" }));
    expect(contentHash("x")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("engine-gaps additions", () => {
  it("capabilities may say whether the harness asks the permission tool; absent stays valid", async () => {
    const { harnessCapabilitiesSchema } = await import("../src/index.js");
    const base = {
      resume: true,
      tools: true,
      cost: "none",
      usage: false,
      textDeltas: false,
      images: false,
      hardBudget: false,
      toolCallHoldMs: 1000,
      contextUsage: false,
      compaction: "engine",
    };
    expect(harnessCapabilitiesSchema.safeParse(base).success).toBe(true);
    expect(harnessCapabilitiesSchema.safeParse({ ...base, permissionPrompt: true }).success).toBe(
      true,
    );
    expect(harnessCapabilitiesSchema.safeParse({ ...base, permissionPrompt: "yes" }).success).toBe(
      false,
    );
    expect(harnessCapabilitiesSchema.safeParse({ ...base, hostPrompts: true }).success).toBe(true);
    expect(harnessCapabilitiesSchema.safeParse({ ...base, unaskedWrites: true }).success).toBe(true);
    expect(harnessCapabilitiesSchema.safeParse({ ...base, unaskedWrites: "yes" }).success).toBe(false);
    for (const key of ["manualCompact", "compactionDropDetect"]) {
      expect(harnessCapabilitiesSchema.safeParse({ ...base, [key]: true }).success).toBe(true);
      expect(harnessCapabilitiesSchema.safeParse({ ...base, [key]: "yes" }).success).toBe(false);
    }
  });

  it("an agent can be an author; the removed delegate tool's events and notices are gone (#666)", async () => {
    const { runEventBodySchema } = await import("../src/index.js");
    const author: import("../src/index.js").Author = { kind: "agent", agentId: "a1" };
    expect(author.kind).toBe("agent");
    for (const code of ["delegation_refused", "delegation_stopped", "delegation_interrupted"])
      expect(runEventBodySchema.safeParse({ type: "notice", code, message: "m" }).success).toBe(
        false,
      );
    for (const type of ["delegation.started", "delegation.finished"])
      expect(runEventBodySchema.safeParse({ type }).success).toBe(false);
  });
});
