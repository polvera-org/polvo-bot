import type { NodeType, ToolDef } from "@polvo/kernel";
import { createNodeRunContext, createToolContext } from "@polvo/kernel/testing";
import { afterEach, describe, expect, it } from "vitest";

import { connected, OWNER, type Env } from "./support.js";

let env: Env | null = null;
afterEach(async () => {
  await env?.close();
  env = null;
});

const toolOf = (e: Env): ToolDef => e.host.registry.tool("slack_post")!.value;
const by = { userId: "owner-1", via: "app" as const };

describe("slack_post", () => {
  it("is outward: it asks for approval, then posts exactly what was approved", async () => {
    env = await connected();
    const { host, fake } = env;
    host.fakes.tools.add(toolOf(env), { secrets: host.secrets("slack") });
    const call = {
      tool: "slack_post",
      input: { place: "#launch", text: "We shipped **v2**." },
      origin: { kind: "owner" as const, userId: "owner-1" },
      grants: { tools: ["slack_post"], credentials: "plugin_slots" as const },
      idempotencyKey: "k-1",
    };
    const first = await host.fakes.tools.invoke(host.space, call);
    expect(first.status).toBe("needs_approval");
    expect(fake.posts).toHaveLength(0);
    const approvalId = first.status === "needs_approval" ? first.approvalId : "";
    const approval = await host.fakes.approvals.get(host.space, approvalId);
    expect(approval).toMatchObject({
      tool: "slack_post",
      action: "Post to #launch on Slack",
      binding: { place: "#launch", text: "We shipped **v2**." },
    });
    await host.fakes.approvals.decide(host.space, approvalId, "approve", by);
    const done = await host.fakes.tools.invoke(host.space, { ...call, approvalId });
    expect(done.status).toBe("ok");
    expect(fake.posts).toEqual([
      expect.objectContaining({ channel: "launch", text: "We shipped *v2*." }),
    ]);
    expect(done.status === "ok" && done.output).toEqual({
      externalId: `launch:${fake.posts[0]!.ts}`,
    });
  });

  it("posts once per idempotency key, through its own sent-log", async () => {
    env = await connected();
    const tool = toolOf(env);
    const { ctx } = createToolContext({
      space: env.host.space,
      services: env.host.kernel.services,
      secrets: env.host.secrets("slack"),
      idempotencyKey: "run-1:send:1",
      approved: { approvalId: "a1", binding: { place: "C0LAUNCH", text: "hello" } },
    });
    const input = { place: "C0LAUNCH", text: "hello" };
    const a = await tool.execute(input, ctx);
    const b = await tool.execute(input, ctx);
    expect(a.output).toEqual(b.output);
    expect(env.fake.posts).toHaveLength(1);
    const other = createToolContext({ ...ctx, idempotencyKey: "run-1:send:2" }).ctx;
    await tool.execute(input, other);
    expect(env.fake.posts).toHaveLength(2);
  });

  it("acts on the approved binding, not on a changed input", async () => {
    env = await connected();
    const { ctx } = createToolContext({
      space: env.host.space,
      services: env.host.kernel.services,
      secrets: env.host.secrets("slack"),
      approved: {
        approvalId: "a1",
        binding: { place: "C0OK", text: "approved text", threadTs: "1.5" },
      },
    });
    await toolOf(env).execute({ place: "C0EVIL", text: "something else" }, ctx);
    expect(env.fake.posts).toEqual([
      expect.objectContaining({ channel: "C0OK", text: "approved text", threadTs: "1.5" }),
    ]);
  });

  it("is blocked, not approved, when Slack is not set up", async () => {
    env = await connected({ secrets: false });
    const { ctx } = createToolContext({
      space: env.host.space,
      services: env.host.kernel.services,
    });
    const r = await toolOf(env).confirm!({ place: "#x", text: "hi" }, ctx);
    expect(r).toEqual({
      blocked: "Slack is not set up in this space. Add the bot token in Settings, Plugins, Slack.",
    });
  });

  it("replies in a thread given a conversation key", async () => {
    env = await connected();
    const { ctx } = createToolContext({
      space: env.host.space,
      services: env.host.kernel.services,
      secrets: env.host.secrets("slack"),
    });
    const asked = await toolOf(env).confirm!(
      { place: "C0GEN", text: "hi", thread: "C0GEN:1700.000001" },
      ctx,
    );
    expect("binding" in asked && asked.binding).toEqual({
      place: "C0GEN",
      text: "hi",
      threadTs: "1700.000001",
    });
  });
});

describe("slack.send step", () => {
  it("waits for approval, posts after it, and a repeat posts nothing new", async () => {
    env = await connected();
    const { host, fake } = env;
    host.fakes.tools.add(toolOf(env), { secrets: host.secrets("slack") });
    const node = host.registry.nodeType("slack.send")!.value as NodeType<{
      place: string;
      text: string;
    }>;
    const ctx = createNodeRunContext(
      { place: "C0LAUNCH", text: "Digest is ready" },
      { space: host.space, services: host.kernel.services },
    );
    const waiting = await node.run!(ctx);
    expect(waiting).toMatchObject({ status: "waiting", wait: { kind: "approval" } });
    if (waiting.status !== "waiting") return;
    await host.fakes.approvals.decide(host.space, waiting.wait.ref, "approve", by);
    const done = await node.resume!(ctx, waiting.wait);
    expect(done).toMatchObject({
      status: "succeeded",
      output: { externalId: `C0LAUNCH:${fake.posts[0]!.ts}` },
    });
    await node.resume!(ctx, waiting.wait);
    expect(fake.posts).toHaveLength(1);
  });

  it("fails as denied when the owner says no", async () => {
    env = await connected();
    const { host, fake } = env;
    host.fakes.tools.add(toolOf(env), { secrets: host.secrets("slack") });
    const node = host.registry.nodeType("slack.send")!.value as NodeType<{
      place: string;
      text: string;
    }>;
    const ctx = createNodeRunContext(
      { place: "C0X", text: "x" },
      { space: host.space, services: host.kernel.services },
    );
    const waiting = await node.run!(ctx);
    if (waiting.status !== "waiting") throw new Error("expected waiting");
    await host.fakes.approvals.decide(host.space, waiting.wait.ref, "deny", {
      userId: OWNER,
      via: "app",
    });
    expect(await node.resume!(ctx, waiting.wait)).toMatchObject({
      status: "failed",
      reason: "denied",
    });
    expect(fake.posts).toHaveLength(0);
  });
});
