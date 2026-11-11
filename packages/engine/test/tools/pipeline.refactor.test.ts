// Characterisation tests for the tool pipeline, written before the H-16 split. No database: every
// dependency is a small fake, so the paths the database suite (pipeline.test.ts) covers thinly
// are pinned here: idempotency replay, a throwing estimate, the execute timeout, the order of the
// early refusals, the audit row's actor, and the output cut.
import { afterEach, describe, expect, it, vi } from "vitest";
import { PluginFailures, defineTool, withSpend } from "@polvo/kernel";
import type {
  Approval,
  Grants,
  Origin,
  PluginFailureSink,
  Registry,
  Services,
  SpaceRef,
  ToolDef,
} from "@polvo/kernel";
import { createFakePluginFailures } from "@polvo/kernel/testing";
import { z } from "zod";

import { MAX_TOOL_TEXT, createSecretRedactor, createToolPipeline } from "../../src/index.js";
import type { ToolPipelineDeps } from "../../src/index.js";

const SECRET = "ghp_Zx81kQ0pLmN7vB3cR5tY9uW2aS4dF6gH8jK0";
const space: SpaceRef = { id: "s1", schemaName: "space_s1", slug: "s1", timezone: "UTC" };
const owner: Origin = { kind: "owner", userId: "u1" };
const auto: Origin = {
  kind: "automation",
  automationId: "a1",
  automationRunId: "r1",
  nodeId: "n1",
};

interface Fakes {
  deps: ToolPipelineDeps;
  audit: { actor: unknown; action: string; target: string | null; detail: unknown }[];
  calls: { checkGrant: number; budget: number; consume: number };
  approvals: Map<string, Approval>;
}

function fakes(
  defs: ToolDef[],
  over: { budgetOk?: boolean; timeoutMs?: number; failures?: PluginFailureSink } = {},
): Fakes {
  const byName = new Map(defs.map((d) => [d.name, d]));
  const audit: Fakes["audit"] = [];
  const calls = { checkGrant: 0, budget: 0, consume: 0 };
  const approvals = new Map<string, Approval>();
  const registry = {
    tool: (name: string) => {
      const value = byName.get(name);
      return value ? { pluginId: "testkit", value } : undefined;
    },
  } as unknown as Registry;
  const silent = {
    child: () => silent,
    info() {},
    warn() {},
    error() {},
    debug() {},
  };
  const deps = {
    registry: () => registry,
    services: {
      get: () => undefined,
      maybe: (key: unknown) => (key === PluginFailures ? over.failures : undefined),
    } as unknown as Services,
    approvals: {
      get: (_s: SpaceRef, id: string) => {
        const a = approvals.get(id);
        return a ? Promise.resolve(a) : Promise.reject(new Error("missing"));
      },
      consume: () => {
        calls.consume += 1;
        return Promise.resolve(true);
      },
      sweep: () => Promise.resolve(),
    },
    budget: {
      check: () => {
        calls.budget += 1;
        return Promise.resolve(
          over.budgetOk === false
            ? { ok: false, cap: "space_week", capMicrousd: 1_000_000 }
            : { ok: true },
        );
      },
      needsCallApproval: () => Promise.resolve(false),
    },
    credentials: {
      checkGrant: (_s: SpaceRef, q: { slots: string[]; granted: Grants["credentials"] }) => {
        calls.checkGrant += 1;
        return Promise.resolve(
          q.granted === "plugin_slots" ? { ok: true } : { ok: false, missing: q.slots },
        );
      },
      toolSecrets: () => ({}),
    },
    redactor: createSecretRedactor({ secrets: [SECRET] }),
    audit: {
      record: (_s: SpaceRef, row: Fakes["audit"][number]) => {
        audit.push(row);
        return Promise.resolve();
      },
    },
    log: silent,
    toolTimeoutMs: over.timeoutMs ?? 5_000,
  } as unknown as ToolPipelineDeps;
  return { deps, audit, calls, approvals };
}

const grantAll = (defs: ToolDef[]): Grants => ({ tools: defs.map((d) => d.name), credentials: [] });

describe("tool pipeline characterisation (no database)", () => {
  it("replays the first ok result for an idempotency key, after the grant checks, and never an error", async () => {
    let runs = 0;
    const echo = defineTool({
      name: "t_echo",
      title: "Echo",
      description: "Echoes.",
      input: z.object({ text: z.string() }),
      output: z.object({ text: z.string(), n: z.number() }),
      effect: "read",
      execute: (i) => {
        runs += 1;
        return Promise.resolve({ output: { text: i.text, n: runs } });
      },
    });
    let fails = 0;
    const flaky = defineTool({
      name: "t_flaky",
      title: "Flaky",
      description: "Fails.",
      input: z.object({}),
      output: z.object({}),
      effect: "read",
      execute: () => {
        fails += 1;
        return Promise.reject(new Error("no"));
      },
    });
    const f = fakes([echo, flaky]);
    const tools = createToolPipeline(f.deps);
    const grants = grantAll([echo, flaky]);
    const a = await tools.invoke(space, {
      tool: "t_echo",
      input: { text: "x" },
      origin: owner,
      grants,
      idempotencyKey: "k",
    });
    // A different input under the same key still gets the first result.
    const b = await tools.invoke(space, {
      tool: "t_echo",
      input: { text: "y" },
      origin: owner,
      grants,
      idempotencyKey: "k",
    });
    expect(a).toMatchObject({ status: "ok", output: { text: "x", n: 1 } });
    expect(b).toBe(a);
    expect(runs).toBe(1);
    // The grant check still applies to a replay.
    const refused = await tools.invoke(space, {
      tool: "t_echo",
      input: { text: "x" },
      origin: owner,
      grants: { tools: [], credentials: [] },
      idempotencyKey: "k",
    });
    expect(refused).toMatchObject({ status: "refused", reason: "grant" });
    // Errors are not remembered.
    for (let i = 0; i < 2; i += 1)
      await tools.invoke(space, {
        tool: "t_flaky",
        input: {},
        origin: owner,
        grants,
        idempotencyKey: "e",
      });
    expect(fails).toBe(2);
  });

  it("checks in order: find, grant, credential, input, budget", async () => {
    const slot = defineTool({
      name: "t_slot",
      title: "Slot",
      description: "Needs a slot.",
      input: z.object({ n: z.number() }),
      output: z.object({}),
      effect: "read",
      credentialSlots: ["key"],
      surface: ["automation"],
      execute: () => Promise.resolve({ output: {} }),
    });
    const f = fakes([slot], { budgetOk: false });
    const tools = createToolPipeline(f.deps);
    const grants = grantAll([slot]);
    expect(await tools.invoke(space, { tool: "nope", input: {}, origin: owner, grants })).toEqual({
      status: "refused",
      reason: "unavailable",
      message: 'There is no tool "nope" in this space.',
    });
    expect(
      await tools.invoke(space, {
        tool: "t_slot",
        input: { n: "bad" },
        origin: owner,
        grants: { tools: [], credentials: [] },
      }),
    ).toEqual({
      status: "refused",
      reason: "grant",
      message: 'The tool "t_slot" is not granted to this agent.',
    });
    expect(f.calls.checkGrant).toBe(0);
    expect(
      await tools.invoke(space, { tool: "t_slot", input: { n: "bad" }, origin: owner, grants }),
    ).toEqual({
      status: "refused",
      reason: "grant",
      message: 'The tool "t_slot" needs a credential that is not granted: key.',
    });
    const bad = await tools.invoke(space, {
      tool: "t_slot",
      input: { n: "bad" },
      origin: owner,
      grants: { tools: ["t_slot"], credentials: "plugin_slots" },
    });
    expect(bad.status).toBe("error");
    expect(bad.status === "error" && bad.message).toMatch(/^Invalid input: /);
    expect(f.calls.budget).toBe(0);
    const broke = await tools.invoke(space, {
      tool: "t_slot",
      input: { n: 1 },
      origin: owner,
      grants: { tools: ["t_slot"], credentials: "plugin_slots" },
    });
    expect(broke).toMatchObject({ status: "refused", reason: "budget" });
    expect(broke.status === "refused" && broke.message).toContain(
      "Part of the spend is estimated.",
    );
  });

  it("answers a throwing estimate with a redacted error, before the budget and the tool", async () => {
    let ran = false;
    const t = defineTool({
      name: "t_est",
      title: "Est",
      description: "Bad estimate.",
      input: z.object({}),
      output: z.object({}),
      effect: "read",
      estimateCost: () => {
        throw new Error(`estimate broke ${SECRET}`);
      },
      execute: () => {
        ran = true;
        return Promise.resolve({ output: {} });
      },
    });
    const f = fakes([t]);
    const out = await createToolPipeline(f.deps).invoke(space, {
      tool: "t_est",
      input: {},
      origin: owner,
      grants: grantAll([t]),
    });
    expect(out.status).toBe("error");
    expect(JSON.stringify(out)).toContain("estimate broke");
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(f.calls.budget).toBe(0);
    expect(ran).toBe(false);
  });

  it("times a tool out, aborts its signal, and answers an error", async () => {
    let signal: AbortSignal | null = null;
    const t = defineTool({
      name: "t_slow",
      title: "Slow",
      description: "Never ends.",
      input: z.object({}),
      output: z.object({}),
      effect: "read",
      execute: (_i, ctx) => {
        signal = ctx.signal;
        return new Promise(() => {});
      },
    });
    const f = fakes([t], { timeoutMs: 30 });
    const out = await createToolPipeline(f.deps).invoke(space, {
      tool: "t_slow",
      input: {},
      origin: owner,
      grants: grantAll([t]),
    });
    expect(out).toEqual({ status: "error", message: "Error: The tool did not finish within 0 s." });
    expect(signal!.aborted).toBe(true);
  });

  it("keeps the cost of a failure that spent, and cuts long text", async () => {
    const spend = defineTool({
      name: "t_spend",
      title: "Spend",
      description: "Spends then fails.",
      input: z.object({}),
      output: z.object({}),
      effect: "read",
      execute: () => Promise.reject(withSpend(new Error("second step"), 700)),
    });
    const long = defineTool({
      name: "t_long",
      title: "Long",
      description: "Long.",
      input: z.object({}),
      output: z.object({ s: z.string() }),
      effect: "read",
      execute: () =>
        Promise.resolve({ output: { s: "a".repeat(MAX_TOOL_TEXT) }, costMicrousd: 12.6 }),
    });
    const f = fakes([spend, long]);
    const tools = createToolPipeline(f.deps);
    const grants = grantAll([spend, long]);
    expect(
      await tools.invoke(space, { tool: "t_spend", input: {}, origin: owner, grants }),
    ).toEqual({
      status: "error",
      message: "Error: second step",
      costMicrousd: 700,
    });
    const out = await tools.invoke(space, { tool: "t_long", input: {}, origin: owner, grants });
    expect(out.status).toBe("ok");
    if (out.status !== "ok") return;
    expect(out.costMicrousd).toBe(13);
    expect(out.text.length).toBeGreaterThan(MAX_TOOL_TEXT);
    expect(out.text).toMatch(/\n\[The result was \d+ characters; the rest was cut\.\]$/);
  });

  it("writes one audit row per outward execution, with the caller as actor", async () => {
    const post = defineTool({
      name: "t_post",
      title: "Post",
      description: "Posts.",
      input: z.object({ text: z.string() }),
      output: z.object({ ok: z.boolean() }),
      effect: "outward",
      confirm: (i) => Promise.resolve({ action: "Post", summary: i.text, binding: i }),
      execute: () => Promise.resolve({ output: { ok: true } }),
    });
    const f = fakes([post]);
    const approval = (id: string, origin: Origin): Approval =>
      ({
        id,
        tool: "t_post",
        origin,
        status: "approved",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        binding: { text: "hi" },
      }) as unknown as Approval;
    f.approvals.set("ap1", approval("ap1", auto));
    f.approvals.set("ap2", approval("ap2", owner));
    f.approvals.set("ap3", { ...approval("ap3", owner), status: "denied" });
    f.approvals.set("ap4", { ...approval("ap4", owner), tool: "other" });
    const tools = createToolPipeline(f.deps);
    const grants = grantAll([post]);
    const call = { tool: "t_post", input: { text: "hi" }, grants };
    expect(await tools.invoke(space, { ...call, origin: auto, approvalId: "ap1" })).toMatchObject({
      status: "ok",
    });
    expect(await tools.invoke(space, { ...call, origin: owner, approvalId: "ap2" })).toMatchObject({
      status: "ok",
    });
    expect(await tools.invoke(space, { ...call, origin: owner, approvalId: "ap3" })).toEqual({
      status: "refused",
      reason: "denied",
      message: "The owner did not approve this.",
    });
    expect(await tools.invoke(space, { ...call, origin: owner, approvalId: "ap4" })).toEqual({
      status: "refused",
      reason: "denied",
      message: "That approval is for another action.",
    });
    expect(await tools.invoke(space, { ...call, origin: owner, approvalId: "nope" })).toEqual({
      status: "refused",
      reason: "denied",
      message: "That approval does not exist.",
    });
    expect(f.audit).toEqual([
      {
        actor: { kind: "automation", ref: "a1" },
        action: "tool.t_post",
        target: "ap1",
        detail: { ok: true, automationRunId: "r1", nodeId: "n1", approvalId: "ap1" },
      },
      {
        actor: { kind: "owner", ref: "u1" },
        action: "tool.t_post",
        target: "ap2",
        detail: { ok: true, approvalId: "ap2" },
      },
    ]);
    expect(f.calls.consume).toBe(2);
  });

  it("answers a confirm that throws with a redacted error and asks nothing", async () => {
    const post = defineTool({
      name: "t_post2",
      title: "Post",
      description: "Posts.",
      input: z.object({}),
      output: z.object({}),
      effect: "outward",
      confirm: () => Promise.reject(new Error(`confirm broke ${SECRET}`)),
      execute: () => Promise.resolve({ output: {} }),
    });
    const f = fakes([post]);
    const out = await createToolPipeline(f.deps).invoke(space, {
      tool: "t_post2",
      input: {},
      origin: owner,
      grants: grantAll([post]),
    });
    expect(out.status).toBe("error");
    expect(JSON.stringify(out)).toContain("confirm broke");
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(f.audit).toEqual([]);
  });
});

// R2 (design §5.1): plugin calls in the pipeline run under `guard`, and failures are reported.
describe("tool pipeline plugin guard and failure reports", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const tool = (over: Partial<ToolDef>): ToolDef =>
    defineTool({
      name: "t_g",
      title: "G",
      description: "Guarded.",
      input: z.object({}),
      output: z.object({}),
      effect: "read",
      execute: () => Promise.resolve({ output: {} }),
      ...over,
    });
  const call = (t: ToolDef) => ({ tool: t.name, input: {}, origin: owner, grants: grantAll([t]) });

  it("refuses as blocked when confirm passes its deadline, and reports it", async () => {
    vi.useFakeTimers();
    const sink = createFakePluginFailures();
    const t = tool({ effect: "outward", confirm: () => new Promise(() => {}) });
    const pending = createToolPipeline(fakes([t], { failures: sink }).deps).invoke(space, call(t));
    await vi.advanceTimersByTimeAsync(5_001);
    expect(await pending).toEqual({
      status: "refused",
      reason: "blocked",
      message: "The tool's check took too long.",
    });
    expect(sink.events).toEqual([
      {
        kind: "report",
        spaceId: "s1",
        pluginId: "testkit",
        op: "tool.confirm",
        message: expect.stringContaining("timed out") as unknown,
      },
    ]);
  });

  it("reports a confirm or estimate that throws", async () => {
    const sink = createFakePluginFailures();
    const c = tool({ effect: "outward", confirm: () => Promise.reject(new Error("c broke")) });
    const e = tool({
      name: "t_e",
      estimateCost: () => {
        throw new Error("e broke");
      },
    });
    const tools = createToolPipeline(fakes([c, e], { failures: sink }).deps);
    expect((await tools.invoke(space, call(c))).status).toBe("error");
    expect((await tools.invoke(space, call(e))).status).toBe("error");
    expect(sink.events.map((x) => [x.op, x.kind === "report" && x.message])).toEqual([
      ["tool.confirm", "c broke"],
      ["tool.estimate", "e broke"],
    ]);
  });

  it("reports an execution's error and clears on ok; a refusal reports nothing", async () => {
    const sink = createFakePluginFailures();
    const good = tool({});
    const bad = tool({ name: "t_bad", execute: () => Promise.reject(new Error("x broke")) });
    const tools = createToolPipeline(fakes([good, bad], { failures: sink }).deps);
    await tools.invoke(space, call(bad));
    await tools.invoke(space, call(good));
    await tools.invoke(space, { ...call(good), grants: { tools: [], credentials: [] } });
    await tools.invoke(space, { ...call(good), input: 5 });
    expect(sink.events).toEqual([
      {
        kind: "report",
        spaceId: "s1",
        pluginId: "testkit",
        op: "tool.execute",
        message: "Error: x broke",
      },
      { kind: "ok", spaceId: "s1", pluginId: "testkit", op: "tool.execute" },
    ]);
  });
});
