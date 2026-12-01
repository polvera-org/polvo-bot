// Unit tests for each step of the invoke pipeline (H-16), on a hand-built call state. No
// database: the steps that write to one (asking for an approval, recording a run's cost) are
// covered end to end by pipeline.test.ts.
import { describe, expect, it } from "vitest";
import { defineTool, withSpend } from "@polvo/kernel";
import type {
  Approval,
  Origin,
  Registry,
  SpaceRef,
  ToolCallContext,
  ToolDef,
  ToolOutcome,
} from "@polvo/kernel";
import { z } from "zod";

import { createSecretRedactor } from "../../src/index.js";
import type { RunScope } from "../../src/tools/scope.js";
import { sameOrigin, settleApproval, useApproval } from "../../src/tools/steps/approval.js";
import { checkBudget, estimateOf } from "../../src/tools/steps/budget.js";
import { openCall } from "../../src/tools/steps/context.js";
import { executeTool } from "../../src/tools/steps/execute.js";
import { findTool, onSurface } from "../../src/tools/steps/find.js";
import { checkGrants } from "../../src/tools/steps/grants.js";
import { cutText, shapeOutput } from "../../src/tools/steps/output.js";
import { auditActor, recordCall } from "../../src/tools/steps/record.js";
import { createReplayMemo, idempotencyKey, replay } from "../../src/tools/steps/replay.js";
import type { CallState, LiveCall, ToolPipelineDeps } from "../../src/tools/steps/types.js";
import { CONTINUE, MAX_TOOL_TEXT } from "../../src/tools/steps/types.js";
import { validateInput } from "../../src/tools/steps/validate.js";

const space: SpaceRef = { id: "s1", schemaName: "space_s1", slug: "s1", timezone: "UTC" };
const owner: Origin = { kind: "owner", userId: "u1" };
const redactor = createSecretRedactor({ secrets: ["s3cr3t-value-0123456789"] });
const ok: ToolOutcome = { status: "ok", output: 1, text: "1", costMicrousd: 0 };

const echo = defineTool({
  name: "t_echo",
  title: "Echo",
  description: "Echoes.",
  input: z.object({ text: z.string() }),
  output: z.object({ text: z.string() }),
  effect: "read",
  execute: (i) => Promise.resolve({ output: { text: i.text } }),
});

function state(over: Partial<CallState> = {}, deps: Partial<ToolPipelineDeps> = {}): CallState {
  return {
    deps: {
      redactor,
      toolTimeoutMs: 1000,
      services: { maybe: () => undefined },
      ...deps,
    } as unknown as ToolPipelineDeps,
    space,
    call: {
      tool: "t_echo",
      input: { text: "hi" },
      origin: owner,
      grants: { tools: ["t_echo"], credentials: [] },
    },
    scope: null,
    tool: echo,
    pluginId: "testkit",
    key: null,
    input: { text: "hi" },
    estimate: 0,
    execInput: { text: "hi" },
    ...over,
  };
}

function live(over: Partial<CallState> = {}, deps: Partial<ToolPipelineDeps> = {}): LiveCall {
  const s = state(over, deps);
  const abort = new AbortController();
  return Object.assign(s, { abort, ctx: { signal: abort.signal } as ToolCallContext });
}

describe("1 find", () => {
  const registry = {
    tool: (n: string) => (n === "t_echo" ? { pluginId: "p", value: echo } : undefined),
  };
  const deps = { registry: () => registry as unknown as Registry } as unknown as ToolPipelineDeps;
  it("answers the registered tool, or unavailable", () => {
    const call = state().call;
    expect(findTool(deps, space, call, null)).toEqual({ pluginId: "p", value: echo });
    expect(findTool(deps, space, { ...call, tool: "x" }, null)).toMatchObject({
      status: "refused",
      reason: "unavailable",
    });
  });
  it("keeps tools to their surface", () => {
    const autoOnly = { ...echo, surface: ["automation"] } as ToolDef;
    expect(onSurface(autoOnly, "automation")).toBe(true);
    expect(onSurface(autoOnly, "agent")).toBe(false);
    expect(onSurface(echo as ToolDef, "agent")).toBe(true);
  });
});

describe("2 grants", () => {
  it("refuses an ungranted tool without asking the credential store", async () => {
    const s = state({ call: { ...state().call, grants: { tools: [], credentials: [] } } });
    expect(await checkGrants(s)).toMatchObject({ status: "refused", reason: "grant" });
  });
  it("continues with no slots, and checks slots against the store", async () => {
    expect(await checkGrants(state())).toBe(CONTINUE);
    const slotted = { ...echo, credentialSlots: ["a", "b"] } as ToolDef;
    const credentials = {
      checkGrant: (_s: SpaceRef, q: { slots: string[] }) =>
        Promise.resolve({ ok: false, missing: q.slots }),
    };
    const out = await checkGrants(
      state({ tool: slotted }, { credentials } as unknown as Partial<ToolPipelineDeps>),
    );
    expect(out).toMatchObject({ status: "refused", reason: "grant" });
    expect(out !== CONTINUE && out.status === "refused" && out.message).toContain("a, b.");
  });
});

describe("replay", () => {
  it("keys by space, tool and key, and answers the remembered outcome", () => {
    const memo = createReplayMemo(2);
    const s = state({ call: { ...state().call, idempotencyKey: "k" } });
    const key = idempotencyKey(s);
    expect(key).toBe("s1:t_echo:k");
    s.key = key;
    expect(replay(memo)(s)).toBe(CONTINUE);
    memo.remember("s1:t_echo:k", ok);
    expect(replay(memo)(s)).toBe(ok);
    expect(idempotencyKey(state())).toBeNull();
  });
  it("forgets the oldest key past its limit", () => {
    const memo = createReplayMemo(2);
    memo.remember("a", ok);
    memo.remember("b", ok);
    memo.remember("c", ok);
    expect(memo.get("a")).toBeUndefined();
    expect(memo.get("c")).toBe(ok);
  });
});

/**
 * A schema whose error message quotes the value, and a value that puts an obviously fake key across
 * the message's 600-character cut: cut first, only `sk-fake` would be kept.
 */
const quoting = z.string().superRefine((v, ctx) => ctx.addIssue({ code: "custom", message: `bad ${v}` }));
const quotingObject = z.object({ text: quoting });
const SK = "sk-fake-not-a-real-key-0000";
function straddling(): string {
  const at = quotingObject.safeParse({ text: SK }).error!.message.indexOf(SK);
  return `${"x".repeat(591 - at)} ${SK}`;
}

describe("3 validate", () => {
  it("parses the input into the state, or answers an error", () => {
    const s = state({ input: undefined, execInput: undefined });
    expect(validateInput(s)).toBe(CONTINUE);
    expect(s.input).toEqual({ text: "hi" });
    expect(s.execInput).toEqual({ text: "hi" });
    const bad = validateInput(state({ call: { ...state().call, input: { text: 1 } } }));
    expect(bad).toMatchObject({ status: "error" });
  });

  it("redacts an error message that quotes the input whole, then cuts it", () => {
    const tool = { ...echo, input: quotingObject } as ToolDef;
    const bad = validateInput(state({ tool, call: { ...state().call, input: { text: straddling() } } }));
    expect(bad).toMatchObject({ status: "error" });
    expect(bad !== CONTINUE && bad.status === "error" && bad.message).not.toContain("sk-fake");
  });
});

describe("context", () => {
  it("aborts the call when the run ends, and close unhooks it", () => {
    const run = new AbortController();
    const scope = {
      signal: run.signal,
      runId: "r",
      sessionId: "se",
      agentId: "ag",
      checkoutPath: null,
      workdir: "/w",
      log: { append() {} },
    } as unknown as RunScope;
    const log = { child: () => log };
    const deps = {
      credentials: { toolSecrets: () => ({}) },
      services: {},
      log,
    } as unknown as Partial<ToolPipelineDeps>;
    const a = openCall(state({ scope, call: { ...state().call, toolCallId: "tc" } }, deps));
    expect(a.live.ctx.callId).toBe("tc");
    expect(a.live.ctx.idempotencyKey).toBe("tc");
    expect(a.live.ctx.run).toMatchObject({ runId: "r", agentId: "ag", credentialIds: [] });
    const granted = openCall(
      state({ scope, call: { ...state().call, grants: { tools: ["t_echo"], credentials: ["c1"] } } }, deps),
    );
    expect(granted.live.ctx.run?.credentialIds).toEqual(["c1"]);
    const slots = openCall(
      state({ scope, call: { ...state().call, grants: { tools: ["t_echo"], credentials: "plugin_slots" } } }, deps),
    );
    expect(slots.live.ctx.run?.credentialIds).toEqual([]);
    run.abort();
    expect(a.live.abort.signal.aborted).toBe(true);

    const run2 = new AbortController();
    const b = openCall(state({ scope: { ...scope, signal: run2.signal } }, deps));
    b.close();
    run2.abort();
    expect(b.live.abort.signal.aborted).toBe(false);
    expect(b.live.ctx.run).toBeDefined();
    expect(openCall(state({}, deps)).live.ctx.run).toBeUndefined();
  });
});

describe("4 budget", () => {
  const budget = (ok: boolean) => ({
    check: () =>
      Promise.resolve(ok ? { ok: true } : { ok: false, cap: "space_week", capMicrousd: 1 }),
  });
  it("rounds the estimate up and never below zero", () => {
    expect(estimateOf(live({ tool: { ...echo, estimateCost: () => 1.2 } }))).toBe(2);
    expect(estimateOf(live({ tool: { ...echo, estimateCost: () => -5 } }))).toBe(0);
    expect(estimateOf(live())).toBe(0);
  });
  it("continues when the caps allow, refuses when not", async () => {
    const deps = (ok: boolean) => ({ budget: budget(ok) }) as unknown as Partial<ToolPipelineDeps>;
    expect(await checkBudget(live({}, deps(true)))).toBe(CONTINUE);
    expect(await checkBudget(live({}, deps(false)))).toMatchObject({ reason: "budget" });
  });
  it("refuses an estimate the run's meter cannot fit", async () => {
    const scope = { agentId: "a", meter: { fits: () => false } } as unknown as RunScope;
    const s = live({ scope, tool: { ...echo, estimateCost: () => 10 } }, {
      budget: budget(true),
    } as unknown as Partial<ToolPipelineDeps>);
    const out = await checkBudget(s);
    expect(s.estimate).toBe(10);
    expect(out !== CONTINUE && out.status === "refused" && out.message).toContain(
      "this run's budget",
    );
  });
});

describe("5 approval", () => {
  const approval = (over: Partial<Approval> = {}): Approval =>
    ({
      id: "ap",
      tool: "t_echo",
      origin: owner,
      status: "approved",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      binding: { text: "bound" },
      ...over,
    }) as Approval;
  const deps = (a: Approval, used = true) =>
    ({
      budget: { needsCallApproval: () => Promise.resolve(false) },
      approvals: {
        get: () => Promise.resolve(a),
        sweep: () => Promise.resolve(),
        consume: () => Promise.resolve(used),
      },
    }) as unknown as Partial<ToolPipelineDeps>;

  it("continues for a read tool under the per-call cap", async () => {
    expect(await settleApproval(live({}, deps(approval())))).toBe(CONTINUE);
  });
  it("runs a confirm-less tool on the approved binding", async () => {
    const s = live({}, deps(approval()));
    expect(await useApproval(s, "ap")).toBe(CONTINUE);
    expect(s.execInput).toEqual({ text: "bound" });
    expect(s.ctx.approved).toEqual({ approvalId: "ap", binding: { text: "bound" } });
  });
  it("answers each state that does not let the call run", async () => {
    const reason = async (a: Approval, used = true) => {
      const out = await useApproval(live({}, deps(a, used)), "ap");
      return out === CONTINUE ? "continue" : out.status === "refused" ? out.reason : out.status;
    };
    expect(await reason(approval({ status: "pending" }))).toBe("needs_approval");
    expect(await reason(approval({ status: "expired" }))).toBe("expired");
    expect(await reason(approval({ status: "denied" }))).toBe("denied");
    expect(await reason(approval({ tool: "other" }))).toBe("denied");
    expect(await reason(approval(), false)).toBe("denied");
    expect(await reason(approval({ binding: { text: 5 } }))).toBe("denied");
  });
  it("matches origins by kind, and automations by run and node", () => {
    const a: Origin = { kind: "automation", automationId: "a", automationRunId: "r", nodeId: "n" };
    expect(sameOrigin(owner, { kind: "owner", userId: "other" })).toBe(true);
    expect(sameOrigin(a, owner)).toBe(false);
    expect(sameOrigin(a, { ...a })).toBe(true);
    expect(sameOrigin(a, { ...a, nodeId: "m" })).toBe(false);
  });
});

describe("6 execute and 7 output", () => {
  it("answers ok with redacted, wrapped and rounded output", async () => {
    const out = await executeTool(live());
    expect(out).toEqual({
      status: "ok",
      output: { text: "hi" },
      text: '{"text":"hi"}',
      costMicrousd: 0,
    });
    const web = { ...echo, untrusted: true } as ToolDef;
    const wrapped = shapeOutput(web, { output: { text: "x" }, costMicrousd: 1.6 }, redactor);
    expect(wrapped).toMatchObject({ status: "ok", costMicrousd: 2 });
    expect(wrapped.status === "ok" && wrapped.text).toMatch(/^<untrusted-/);
    expect(shapeOutput(echo as ToolDef, { output: { nope: 1 } }, redactor).status).toBe("error");
  });
  it("redacts an invalid output's message whole, then cuts it", () => {
    const tool = { ...echo, output: quotingObject } as ToolDef;
    const bad = shapeOutput(tool, { output: { text: straddling() } }, redactor);
    expect(bad.status).toBe("error");
    expect(bad.status === "error" && bad.message).not.toContain("sk-fake");
  });
  it("keeps what a failure spent", async () => {
    const tool = {
      ...echo,
      execute: () => Promise.reject(withSpend(new Error("x"), 9)),
    } as ToolDef;
    expect(await executeTool(live({ tool }))).toMatchObject({ status: "error", costMicrousd: 9 });
  });
  it("cuts text past the limit", () => {
    expect(cutText("ab")).toBe("ab");
    expect(cutText("a".repeat(MAX_TOOL_TEXT + 1))).toContain("the rest was cut");
  });
});

describe("8 record", () => {
  it("names the caller", () => {
    const s = state();
    expect(auditActor(s)).toEqual({ kind: "owner", ref: "u1" });
    expect(auditActor({ ...s, scope: { agentId: "ag" } as RunScope })).toEqual({
      kind: "agent",
      ref: "ag",
    });
    const delegation: Origin = { kind: "delegation", parentRunId: "p" };
    expect(auditActor({ ...s, call: { ...s.call, origin: delegation } })).toEqual({
      kind: "system",
    });
  });
  it("audits outward tools only", async () => {
    const rows: unknown[] = [];
    const audit = { record: (_s: SpaceRef, r: unknown) => (rows.push(r), Promise.resolve()) };
    const deps = { audit } as unknown as Partial<ToolPipelineDeps>;
    await recordCall(live({}, deps), ok);
    expect(rows).toEqual([]);
    const outward = { ...echo, effect: "outward" } as ToolDef;
    await recordCall(live({ tool: outward }, deps), { status: "error", message: "m" });
    expect(rows).toEqual([
      {
        actor: { kind: "owner", ref: "u1" },
        action: "tool.t_echo",
        target: null,
        detail: { ok: false, error: "m", approvalId: null },
      },
    ]);
  });
});
