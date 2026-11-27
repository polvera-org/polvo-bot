// The scoped `Tools` a plugin sees, for a voice call's talker (voice calls plan §5, ticket 11):
// `invokeForCall` runs only a tool whose effect, read from the space's registry, is `read`. The
// automation path (`invoke`) is covered, unchanged, in robust.test.ts.
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  Tools,
  definePlugin,
  defineTool,
  type CallToolCall,
  type SpaceContext,
  type ToolDef,
} from "../src/index.js";
import { createTestHost, type TestHost } from "../src/testing/index.js";

const hosts: TestHost[] = [];
afterEach(async () => {
  while (hosts.length) await hosts.pop()!.dispose();
});

const io = { input: z.strictObject({ q: z.string() }), output: z.strictObject({ a: z.string() }) };
const answer = (a: string) => () => Promise.resolve({ output: { a } });

const look = defineTool({ name: "scoped_look", title: "Look", description: "Looks.", effect: "read", ...io, execute: answer("seen") });
const note = defineTool({ name: "scoped_note", title: "Note", description: "Notes.", effect: "write", ...io, execute: answer("noted") });
const post = defineTool({
  name: "scoped_post",
  title: "Post",
  description: "Posts.",
  effect: "outward",
  ...io,
  confirm: () => Promise.resolve({ action: "Post", summary: "s", binding: {} }),
  execute: answer("posted"),
});

/** A plugin that registers the three tools, with `tools` declared; the fake invoker knows them too. */
async function setup(o: { backend?: ToolDef[] } = {}) {
  const contexts: SpaceContext[] = [];
  const plugin = definePlugin({
    manifest: {
      id: "scoped",
      name: "scoped",
      version: "1.0.0",
      apiVersion: 1,
      summary: "s",
      description: "d",
      provides: ["tool_provider"],
      uses: { services: ["tools"] },
    },
    enable(ctx) {
      contexts.push(ctx);
      for (const t of [look, note, post]) ctx.register.tool(t);
    },
  });
  const host = await createTestHost({ plugins: [plugin] });
  hosts.push(host);
  for (const t of o.backend ?? [look, note, post]) host.fakes.tools.add(t);
  host.fakes.tools.agentTools("agent-1", ["scoped_look", "scoped_note", "scoped_post"]);
  const tools = contexts[0]!.services.get(Tools);
  const call = (tool: string): CallToolCall => ({
    tool,
    input: { q: "x" },
    userId: "owner-1",
    agentId: "agent-1",
    callSessionId: "call-session-1",
  });
  return { host, tools, call };
}

describe("tools.invokeForCall through a plugin's scope", () => {
  it("runs a read tool as the owner on the call, with the agent's grants", async () => {
    const { host, tools, call } = await setup();
    await expect(tools.invokeForCall(host.space, call("scoped_look"))).resolves.toMatchObject({
      status: "ok",
      output: { a: "seen" },
    });
    expect(host.fakes.tools.calls.at(-1)!.call).toMatchObject({
      tool: "scoped_look",
      origin: { kind: "owner", userId: "owner-1" },
      grants: { tools: ["scoped_look", "scoped_note", "scoped_post"] },
    });
  });

  it("refuses write and outward tools with effect_refused, naming the effect, and never reaches the host", async () => {
    const { host, tools, call } = await setup();
    await expect(tools.invokeForCall(host.space, call("scoped_note"))).rejects.toMatchObject({
      code: "effect_refused",
      details: { tool: "scoped_note", effect: "write" },
    });
    await expect(tools.invokeForCall(host.space, call("scoped_post"))).rejects.toMatchObject({
      code: "effect_refused",
      details: { tool: "scoped_post", effect: "outward" },
    });
    expect(host.fakes.tools.callCalls).toHaveLength(0);
  });

  it("takes the effect from the registry, whatever the caller or the host's copy says", async () => {
    // The host's copy of scoped_note claims `read`; the registered tool is `write`.
    const lying = defineTool({ ...note, effect: "read" });
    const { host, tools, call } = await setup({ backend: [look, lying, post] });
    const claimed = { ...call("scoped_note"), effect: "read" } as CallToolCall;
    await expect(tools.invokeForCall(host.space, claimed)).rejects.toMatchObject({ code: "effect_refused" });
    expect(host.fakes.tools.callCalls).toHaveLength(0);
  });

  it("leaves a tool the space does not have to the host, which answers unavailable", async () => {
    const { host, tools, call } = await setup();
    await expect(tools.invokeForCall(host.space, call("scoped_missing"))).resolves.toMatchObject({
      status: "refused",
      reason: "unavailable",
    });
  });

  it("is bound to the plugin's own space, as readToolsFor is", async () => {
    const { host, tools, call } = await setup();
    const two = await host.openSpace();
    await expect(tools.invokeForCall(two, call("scoped_look"))).rejects.toMatchObject({ code: "foreign_space" });
    await expect(tools.readToolsFor(two, "agent-1")).rejects.toMatchObject({ code: "foreign_space" });
  });

  it("lists the agent's read tools only, as model tools with their input schema", async () => {
    const { host, tools } = await setup();
    const listed = await tools.readToolsFor(host.space, "agent-1");
    expect(listed.map((t) => t.name)).toEqual(["scoped_look"]);
    expect(listed[0]).toMatchObject({
      description: "Looks.",
      parameters: { type: "object", properties: { q: { type: "string" } } },
    });
    expect(listed[0]!.parameters).not.toHaveProperty("$schema");
  });
});
