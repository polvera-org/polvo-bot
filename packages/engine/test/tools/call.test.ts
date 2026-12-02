// A voice call's tool calls through the pipeline (`invokeForCall`, `readToolsFor`; voice calls plan
// §5, ticket 11). No database for the pipeline: the call's grants and the agent's tool list are
// injected, as the composition root's database lookups would answer them (`steps/call.ts`). The
// lookup itself (`callGrantsFromDb`) runs against a test database at the end.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineTool } from "@polvo/kernel";
import { createFakeHarness } from "@polvo/kernel/testing";
import type {
  CallToolCall,
  Grants,
  Registry,
  Services,
  SpaceRef,
  ToolDef,
} from "@polvo/kernel";
import { z } from "zod";

import { createSecretRedactor, createToolPipeline } from "../../src/index.js";
import type { ToolPipelineDeps } from "../../src/index.js";
import { NOT_THIS_CALL, callGrantsFromDb } from "../../src/tools/steps/call.js";
import { startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const SECRET = "ghp_Zx81kQ0pLmN7vB3cR5tY9uW2aS4dF6gH8jK0";
const space: SpaceRef = { id: "s1", schemaName: "space_s1", slug: "s1", timezone: "UTC" };

const io = { input: z.object({ q: z.string() }), output: z.object({ a: z.string() }) };
const tool = (name: string, over: Partial<ToolDef> = {}): ToolDef =>
  defineTool({
    name,
    title: name,
    description: `The ${name} tool.`,
    effect: "read",
    ...io,
    execute: (i: { q: string }) => Promise.resolve({ output: { a: `${name}:${i.q}` }, costMicrousd: 8_000 }),
    ...over,
  });

function fakes(defs: ToolDef[], o: { grants?: Grants | string; allowed?: string[] | null; overCap?: boolean } = {}) {
  const byName = new Map(defs.map((d) => [d.name, d]));
  const audit: { actor: unknown; action: string; target: string | null; detail: Record<string, unknown> }[] = [];
  const spend: Record<string, unknown>[] = [];
  const checks: Record<string, unknown>[] = [];
  const asked: unknown[] = [];
  const grantsAsked: unknown[] = [];
  const registry = {
    tool: (name: string) => {
      const value = byName.get(name);
      return value ? { pluginId: "testkit", value } : undefined;
    },
    tools: () => defs.map((value) => ({ pluginId: "testkit", value })),
  } as unknown as Registry;
  const silent = { child: () => silent, info() {}, warn() {}, error() {}, debug() {} };
  const deps = {
    registry: () => registry,
    services: { get: () => undefined, maybe: () => undefined } as unknown as Services,
    approvals: {
      request: (_s: SpaceRef, d: unknown) => {
        asked.push(d);
        return Promise.resolve({ approvalId: "a1" });
      },
    },
    budget: {
      check: (_s: SpaceRef, q: Record<string, unknown>) => {
        checks.push(q);
        return Promise.resolve({ ok: true });
      },
      needsCallApproval: () => Promise.resolve(o.overCap === true),
      record: (_s: SpaceRef, e: Record<string, unknown>) => {
        spend.push(e);
        return Promise.resolve();
      },
    },
    credentials: { checkGrant: () => Promise.resolve({ ok: true }), toolSecrets: () => ({}) },
    redactor: createSecretRedactor({ secrets: [SECRET] }),
    audit: {
      record: (_s: SpaceRef, row: (typeof audit)[number]) => {
        audit.push(row);
        return Promise.resolve();
      },
    },
    log: silent,
    toolTimeoutMs: 5_000,
    callGrants: (_s: SpaceRef, via: unknown) => {
      grantsAsked.push(via);
      return Promise.resolve(o.grants ?? { tools: defs.map((d) => d.name), credentials: [] });
    },
    allowedTools: () => Promise.resolve(o.allowed === undefined ? defs.map((d) => d.name) : o.allowed),
  } as unknown as ToolPipelineDeps;
  return { deps, audit, spend, checks, asked, grantsAsked };
}

const call = (name: string, over: Partial<CallToolCall> = {}): CallToolCall => ({
  tool: name,
  input: { q: "espresso" },
  userId: "owner-1",
  agentId: "agent-1",
  callSessionId: "call-1",
  ...over,
});

describe("invokeForCall", () => {
  it("runs a read tool as the owner, with the host's grants, and records a voice spend and an audit row naming the call", async () => {
    const f = fakes([tool("look")]);
    const out = await createToolPipeline(f.deps).invokeForCall(space, call("look"));
    expect(out).toMatchObject({ status: "ok", output: { a: "look:espresso" }, costMicrousd: 8_000 });
    expect(f.grantsAsked).toEqual([{ kind: "call", agentId: "agent-1", callSessionId: "call-1", userId: "owner-1" }]);
    // The agent's week is checked, and the cost counts toward it.
    expect(f.checks).toEqual([{ agentId: "agent-1", estimateMicrousd: 0 }]);
    expect(f.spend).toEqual([
      {
        kind: "voice",
        microusd: 8_000,
        estimated: false,
        ref: expect.stringMatching(/^call:call-1:tool:/) as unknown,
        agentId: "agent-1",
      },
    ]);
    expect(f.audit).toEqual([
      {
        actor: { kind: "agent", ref: "agent-1" },
        action: "tool.look",
        target: "call-1",
        detail: { ok: true, via: "call", callSessionId: "call-1", userId: "owner-1" },
      },
    ]);
  });

  it("refuses a write or outward tool by its registered effect, even when the agent is granted it", async () => {
    const note = tool("note", { effect: "write" });
    const post = tool("post", {
      effect: "outward",
      confirm: () => Promise.resolve({ action: "Post", summary: "s", binding: {} }),
    });
    const f = fakes([note, post]);
    const tools = createToolPipeline(f.deps);
    for (const name of ["note", "post"])
      expect(await tools.invokeForCall(space, call(name))).toMatchObject({
        status: "refused",
        reason: "grant",
        message: expect.stringContaining("read tools only") as unknown,
      });
    expect(f.asked).toHaveLength(0);
    expect(f.audit).toHaveLength(0);
  });

  it("refuses what would need an approval (over the per-call cap) instead of asking", async () => {
    const f = fakes([tool("look", { estimateCost: () => 9_000_000 })], { overCap: true });
    const out = await createToolPipeline(f.deps).invokeForCall(space, call("look"));
    expect(out).toMatchObject({ status: "refused", reason: "budget" });
    expect(f.asked).toHaveLength(0);
  });

  it("uses the host's grants, never anything the caller sends", async () => {
    const f = fakes([tool("look"), tool("other")], { grants: { tools: ["other"], credentials: [] } });
    const sneaky = { ...call("look"), grants: { tools: ["look"], credentials: [] } } as CallToolCall;
    expect(await createToolPipeline(f.deps).invokeForCall(space, sneaky)).toMatchObject({
      status: "refused",
      reason: "grant",
    });
  });

  it("refuses a call session that is not this agent's live call", async () => {
    const f = fakes([tool("look")], { grants: "This call is over, so no tool can run for it." });
    expect(await createToolPipeline(f.deps).invokeForCall(space, call("look"))).toEqual({
      status: "refused",
      reason: "unavailable",
      message: "This call is over, so no tool can run for it.",
    });
  });

  it("is on the agent surface: an automation-only tool is not there", async () => {
    const f = fakes([tool("node_only", { surface: ["automation"] }), tool("agent_only", { surface: ["agent"] })]);
    const tools = createToolPipeline(f.deps);
    expect(await tools.invokeForCall(space, call("node_only"))).toMatchObject({ status: "refused", reason: "unavailable" });
    expect(await tools.invokeForCall(space, call("agent_only"))).toMatchObject({ status: "ok" });
  });

  it("redacts the result and replays one idempotency key without running again", async () => {
    let runs = 0;
    const leaky = tool("leaky", {
      execute: () => {
        runs += 1;
        return Promise.resolve({ output: { a: `token ${SECRET}` } });
      },
    });
    const f = fakes([leaky]);
    const tools = createToolPipeline(f.deps);
    const a = await tools.invokeForCall(space, call("leaky", { idempotencyKey: "k" }));
    const b = await tools.invokeForCall(space, call("leaky", { idempotencyKey: "k" }));
    expect(a.status === "ok" && a.text).not.toContain(SECRET);
    expect(b).toBe(a);
    expect(runs).toBe(1);
  });
});

describe("invokeForCall: who the tool runs for", () => {
  // A web search key as the composition root's key source holds them (apps/api/src/web-keys.ts): a
  // space-wide key anyone may use, or a key granted to one agent, used only for that agent and only
  // when its id is among the caller's granted credentials.
  type Key = { id: string; value: string; agentId?: string };
  const lookup = (stored: Key[], caller?: { agentId: string; credentialIds: readonly string[] }) =>
    stored.find((k) => k.agentId && caller?.agentId === k.agentId && caller.credentialIds.includes(k.id))
      ?.value ??
    stored.find((k) => !k.agentId)?.value ??
    "none";

  function searchFor(stored: Key[]) {
    const seen: unknown[] = [];
    const search = tool("search", {
      execute: (_i, ctx) => {
        seen.push({ run: ctx.run, call: ctx.call });
        return Promise.resolve({ output: { a: lookup(stored, ctx.call) } });
      },
    });
    const f = fakes([search]);
    // The agent's own grants, as `callGrantsFromDb` reads them: only agent-a holds the granted key.
    f.deps.callGrants = (_s, via) =>
      Promise.resolve({ tools: ["search"], credentials: via.agentId === "agent-a" ? ["key-a"] : [] });
    return { tools: createToolPipeline(f.deps), seen };
  }

  it("tells the tool the call's agent and its granted credentials, so a key granted to that agent is found", async () => {
    const { tools, seen } = searchFor([{ id: "key-a", value: "tvly-a", agentId: "agent-a" }]);
    const a = await tools.invokeForCall(space, call("search", { agentId: "agent-a", callSessionId: "call-a" }));
    expect(a).toMatchObject({ status: "ok", output: { a: "tvly-a" } });
    expect(seen[0]).toEqual({
      run: undefined,
      call: { callSessionId: "call-a", agentId: "agent-a", credentialIds: ["key-a"] },
    });
    const b = await tools.invokeForCall(space, call("search", { agentId: "agent-b", callSessionId: "call-b" }));
    expect(b).toMatchObject({ status: "ok", output: { a: "none" } });
    expect(seen[1]).toEqual({
      run: undefined,
      call: { callSessionId: "call-b", agentId: "agent-b", credentialIds: [] },
    });
  });

  it("finds a space-wide key for any agent on a call", async () => {
    const { tools } = searchFor([
      { id: "key-a", value: "tvly-a", agentId: "agent-a" },
      { id: "key-space", value: "tvly-space" },
    ]);
    expect(await tools.invokeForCall(space, call("search", { agentId: "agent-a" }))).toMatchObject({
      output: { a: "tvly-a" },
    });
    expect(await tools.invokeForCall(space, call("search", { agentId: "agent-b" }))).toMatchObject({
      output: { a: "tvly-space" },
    });
  });

  it("sets no call on an automation's call", async () => {
    const { tools, seen } = searchFor([{ id: "key-space", value: "tvly-space" }]);
    await tools.invoke(space, {
      tool: "search",
      input: { q: "x" },
      origin: { kind: "owner", userId: "owner-1" },
      grants: { tools: ["search"], credentials: [] },
    });
    expect(seen).toEqual([{ run: undefined, call: undefined }]);
  });
});

describe("readToolsFor", () => {
  it("lists the agent's granted read tools on the agent surface, every-agent tools included, as model tools", async () => {
    const defs = [
      tool("look"),
      tool("note", { effect: "write" }),
      tool("node_only", { surface: ["automation"] }),
      tool("web", { everyAgent: true }),
      tool("unlisted"),
    ];
    const f = fakes(defs, { allowed: ["look", "note", "node_only", "missing"] });
    const listed = await createToolPipeline(f.deps).readToolsFor(space, "agent-1");
    expect(listed.map((t) => t.name)).toEqual(["look", "web"]);
    expect(listed[0]).toEqual({
      name: "look",
      description: "The look tool.",
      parameters: expect.objectContaining({ type: "object", properties: { q: { type: "string" } } }) as unknown,
    });
  });

  it("is empty for an agent that does not exist", async () => {
    const f = fakes([tool("look", { everyAgent: true })], { allowed: null });
    expect(await createToolPipeline(f.deps).readToolsFor(space, "gone")).toEqual([]);
  });
});

describe.skipIf(!reachable)("callGrantsFromDb", () => {
  let db: TestDb;
  let t: TestEngine;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({ space: await db.space(), harnesses: [createFakeHarness()] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  const registry = { tool: () => undefined, tools: () => [] } as unknown as Registry;
  const deps = { registry: () => registry };

  it("gives the agent's grants to the user who placed the call, and refuses anyone else", async () => {
    const agent = await t.agent({ name: "Caller" });
    const { sessionId } = await t.engine.sessions.createCall(t.space, { agentId: agent.id, userId: t.ownerId });
    const via = { kind: "call" as const, agentId: agent.id, callSessionId: sessionId };
    expect(await callGrantsFromDb(deps, t.space, { ...via, userId: t.ownerId })).toMatchObject({ credentials: [] });
    expect(await callGrantsFromDb(deps, t.space, { ...via, userId: "another-member" })).toBe(NOT_THIS_CALL);
  });
});
