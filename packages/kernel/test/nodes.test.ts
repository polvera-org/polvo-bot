import { describe, expect, it } from "vitest";

import {
  Approvals,
  channelMessageTrigger,
  channelSendNode,
  nodeFromTool,
  type InboundMessage,
  type NodeResult,
} from "../src/index.js";
import {
  createFakeServices,
  createNodeRunContext,
  nodeConformance,
  registerConformance,
  testSpace,
} from "../src/testing/index.js";
import { branchNode, createPostTool, createSampleChannel, echoTool } from "./support/samples.js";

const by = { userId: "owner-1", via: "app" as const };
const waitRef = (r: NodeResult<unknown>) => {
  if (r.status !== "waiting") throw new Error(`expected waiting, got ${r.status}`);
  return r.wait;
};

describe("nodeFromTool", () => {
  it("round trip with a read tool: invokes with the node as the grant and returns the tool's output", async () => {
    const fakes = createFakeServices();
    fakes.tools.add(echoTool);
    const node = nodeFromTool(echoTool, { type: "sample.echo", label: "Echo" });
    expect(node).toMatchObject({
      kind: "action",
      description: echoTool.description,
      policy: { retries: 2 },
    });

    const ctx = createNodeRunContext({ text: "hello" }, { services: fakes.services });
    const result = await node.run!(ctx);
    expect(result).toEqual({
      status: "succeeded",
      output: { text: "HELLO" },
      summary: '{"text":"HELLO"}',
      costMicrousd: 100,
    });

    const { call } = fakes.tools.calls[0]!;
    expect(call).toEqual({
      tool: "sample_echo",
      input: { text: "hello" },
      origin: {
        kind: "automation",
        automationId: ctx.automation.id,
        automationRunId: ctx.automationRunId,
        nodeId: ctx.nodeId,
      },
      grants: { tools: ["sample_echo"], credentials: "plugin_slots" },
      idempotencyKey: `${ctx.automationRunId}:${ctx.nodeId}:1`,
    });
  });

  it("an outward tool waits on its approval; resume executes on the approved binding", async () => {
    const fakes = createFakeServices();
    const { tool, posted } = createPostTool();
    fakes.tools.add(tool);
    const node = nodeFromTool(tool, { type: "sample.post", label: "Post" });
    expect(node.policy?.retries).toBe(0);
    const ctx = createNodeRunContext(
      { place: "#launch", text: "We are live" },
      { services: fakes.services },
    );

    const wait = waitRef(await node.run!(ctx));
    expect(wait.kind).toBe("approval");
    expect(posted).toEqual([]);
    const approval = fakes.approvals.all()[0]!;
    expect(approval).toMatchObject({
      id: wait.ref,
      status: "pending",
      tool: "sample_post",
      action: "Post to #launch",
      binding: { place: "#launch", text: "We are live" },
    });
    expect(Date.parse(approval.expiresAt) - Date.now()).toBeGreaterThan(23 * 3600_000); // automation approvals last a day

    // A wake-up before the decision (the runner's 30 s tick) keeps waiting and does not burn the approval.
    expect(await node.resume!(ctx, wait)).toEqual({ status: "waiting", wait });
    expect(fakes.tools.calls).toHaveLength(1);

    await fakes.approvals.decide(ctx.space, wait.ref, "approve", by);
    const done = await node.resume!(ctx, wait);
    expect(done).toMatchObject({ status: "succeeded", output: { id: "post-1" } });
    expect(posted).toEqual([{ place: "#launch", text: "We are live" }]);
    expect(fakes.tools.calls[1]!.call.approvalId).toBe(wait.ref);
    expect(fakes.tools.emitted).toEqual([
      {
        tool: "sample_post",
        event: {
          type: "card",
          card: { kind: "link", title: "Posted", url: "https://example.invalid/1" },
        },
      },
    ]);

    // At-least-once: the same attempt resumed again gets the first result and posts nothing new.
    expect(await node.resume!(ctx, wait)).toMatchObject({
      status: "succeeded",
      output: { id: "post-1" },
    });
    expect(posted).toHaveLength(1);
  });

  it("maps denied, expired, cancelled, budget, grant and tool errors to failures with a reason", async () => {
    const fakes = createFakeServices();
    const { tool, posted } = createPostTool();
    fakes.tools.add(tool);
    fakes.tools.add(echoTool);
    const post = nodeFromTool(tool, { type: "sample.post", label: "Post" });
    const echo = nodeFromTool(echoTool, { type: "sample.echo", label: "Echo" });
    const fresh = () =>
      createNodeRunContext({ place: "#launch", text: "x" }, { services: fakes.services });

    let ctx = fresh();
    let wait = waitRef(await post.run!(ctx));
    await fakes.approvals.decide(ctx.space, wait.ref, "deny", by);
    expect(await post.resume!(ctx, wait)).toMatchObject({ status: "failed", reason: "denied" });

    ctx = fresh();
    wait = waitRef(await post.run!(ctx));
    fakes.approvals.settle(wait.ref, "expired");
    expect(await post.resume!(ctx, wait)).toMatchObject({ status: "failed", reason: "expired" });

    ctx = fresh();
    wait = waitRef(await post.run!(ctx));
    fakes.approvals.settle(wait.ref, "cancelled");
    expect(await post.resume!(ctx, wait)).toMatchObject({ status: "failed", reason: "error" });
    expect(posted).toEqual([]);

    expect(
      await post.run!(
        createNodeRunContext({ place: "forbidden", text: "x" }, { services: fakes.services }),
      ),
    ).toEqual({
      status: "failed",
      error: "That place is not allowed.",
      reason: "error",
    });

    fakes.budget.refuse("space_week");
    expect(
      await echo.run!(createNodeRunContext({ text: "x" }, { services: fakes.services })),
    ).toMatchObject({ status: "failed", reason: "budget" });
    fakes.budget.allow();

    fakes.tools.handle("sample_echo", () => ({ status: "error", message: "upstream is down" }));
    expect(
      await echo.run!(createNodeRunContext({ text: "x" }, { services: fakes.services })),
    ).toEqual({ status: "failed", error: "upstream is down", reason: "error" });

    expect(await post.resume!(fresh(), { kind: "run", ref: "r1" })).toMatchObject({
      status: "failed",
      reason: "error",
    });
  });
});

describe("channelMessageTrigger", () => {
  const message = (over: Partial<InboundMessage> = {}): InboundMessage => ({
    channelId: "sample",
    externalId: `C1:${Math.random()}`,
    conversationKey: "C1:1.0",
    place: { id: "C1", kind: "channel", name: "launch" },
    sender: { externalId: "U1", name: "Nico", isOwner: true },
    text: "Deploy please",
    isThreadReply: false,
    receivedAt: new Date().toISOString(),
    ...over,
  });

  it("fires once per matching message with the channel's dedup key, and claims it", async () => {
    const fakes = createFakeServices();
    const { channel } = createSampleChannel();
    const node = channelMessageTrigger(channel, { type: "sample.message", label: "Message" });
    const space = testSpace();
    const fired: { key: string; payload: unknown }[] = [];
    const armed = await node.arm!({
      space,
      automation: { id: "au1", name: "A" },
      config: { place: "#launch", contains: "deploy" },
      services: fakes.services,
      fire: (e) => Promise.resolve(void fired.push(e)),
    });

    const hit = message({ externalId: "C1:10.1" });
    await fakes.intake.receive(space, hit);
    await fakes.intake.receive(space, message({ text: "hello" })); // text does not match
    await fakes.intake.receive(
      space,
      message({ place: { id: "C2", kind: "channel", name: "other" } }),
    ); // place does not match
    await fakes.intake.receive(space, message({ channelId: "elsewhere" })); // another channel
    await fakes.intake.receive(testSpace(), message()); // another space

    expect(fired).toEqual([{ key: "sample:C1:10.1", payload: hit }]);
    expect(fakes.intake.unclaimed).toHaveLength(4); // only the hit was kept away from chat (SLK-7)
    expect(node.summarize!({ place: "#launch", contains: "deploy" })).toBe(
      'Message on Sample in #launch containing "deploy"',
    );

    await armed.dispose();
    await fakes.intake.receive(space, message({ externalId: "C1:10.2" }));
    expect(fired).toHaveLength(1);
  });

  it("passes the trigger conformance suite", async () => {
    const fakes = createFakeServices();
    const space = testSpace();
    const { channel } = createSampleChannel();
    const node = channelMessageTrigger(channel, { type: "sample.message", label: "Message" });
    const cases = nodeConformance(node, {
      config: {},
      invalidConfig: { place: 3 },
      pluginId: "sample",
      services: fakes.services,
      space,
      stimulate: () => fakes.intake.receive(space, message()),
    });
    for (const c of cases) await c.run();
    expect(cases).toHaveLength(4);
  });
});

describe("channelSendNode", () => {
  it("asks first, sends exactly what was approved, redacted, and writes an audit row", async () => {
    const fakes = createFakeServices();
    fakes.redact.addSecret("sk-live-123456");
    const { channel, sent } = createSampleChannel();
    const node = channelSendNode(channel, { type: "sample.send", label: "Send" });
    const ctx = createNodeRunContext(
      { place: "C1", text: "Key is sk-live-123456", conversationKey: "C1:1.0" },
      { services: fakes.services },
    );

    const wait = waitRef(await node.run!(ctx));
    expect(sent).toEqual([]);
    const approval = await fakes.services.get(Approvals).get(ctx.space, wait.ref);
    expect(approval).toMatchObject({
      action: "Send to Sample",
      binding: {
        channelId: "sample",
        placeId: "C1",
        conversationKey: "C1:1.0",
        text: "Key is [redacted]",
      },
    });
    expect(await node.resume!(ctx, wait)).toEqual({ status: "waiting", wait });

    await fakes.approvals.decide(ctx.space, wait.ref, "approve", by);
    expect(await node.resume!(ctx, wait)).toEqual({
      status: "succeeded",
      output: { externalId: "ext-1" },
      summary: "Sent to C1",
    });
    expect(sent).toEqual([{ placeId: "C1", conversationKey: "C1:1.0", text: "Key is [redacted]" }]);
    expect(fakes.audit.rows[0]).toMatchObject({
      actor: { kind: "automation", automationId: ctx.automation.id },
      action: "channel.send",
      target: "sample:C1",
    });
  });

  it("does not send when denied, when the text is too long, or on an approval for something else", async () => {
    const fakes = createFakeServices();
    const { channel, sent } = createSampleChannel();
    const node = channelSendNode(channel, { type: "sample.send", label: "Send" });

    const ctx = createNodeRunContext({ place: "C1", text: "hi" }, { services: fakes.services });
    const wait = waitRef(await node.run!(ctx));
    await fakes.approvals.decide(ctx.space, wait.ref, "deny", by);
    expect(await node.resume!(ctx, wait)).toMatchObject({ status: "failed", reason: "denied" });

    const long = await node.run!(
      createNodeRunContext({ place: "C1", text: "x".repeat(501) }, { services: fakes.services }),
    );
    expect(long).toMatchObject({ status: "failed", reason: "error" });
    expect(fakes.approvals.all()).toHaveLength(1); // no approval was raised for a message that cannot be sent

    const other = await fakes.approvals.request(ctx.space, {
      origin: { kind: "owner", userId: "o" },
      action: "Other",
      summary: "s",
      binding: { channelId: "elsewhere", placeId: "C9", text: "boo" },
      expiresInMs: 1000,
    });
    await fakes.approvals.decide(ctx.space, other.approvalId, "approve", by);
    expect(await node.resume!(ctx, { kind: "approval", ref: other.approvalId })).toMatchObject({
      status: "failed",
      error: "The approval is not for this message.",
    });
    expect(sent).toEqual([]);
  });
});

describe("node conformance", () => {
  const fakes = createFakeServices();
  const { tool } = createPostTool();
  fakes.tools.add(tool);
  registerConformance(
    nodeConformance(branchNode, {
      config: { left: "a", right: "a" },
      invalidConfig: { left: 1 },
      pluginId: "sample",
    }),
    it,
  );
  registerConformance(
    nodeConformance(nodeFromTool(tool, { type: "sample.post", label: "Post" }), {
      config: { place: "#launch", text: "hi" },
      pluginId: "sample",
      services: fakes.services,
      settle: async (wait) =>
        void (await fakes.approvals.decide(testSpace(), wait.ref, "approve", by)),
    }),
    it,
  );

  it("catches a node that breaks the contract", async () => {
    const broken = {
      ...branchNode,
      type: "other.branch",
      ports: ["yes", "no"],
      summarize: () => "two\nlines",
    };
    const results = await Promise.allSettled(
      nodeConformance(broken, { config: { left: "a", right: "a" }, pluginId: "sample" }).map((c) =>
        c.run(),
      ),
    );
    const reasons = results.flatMap((r) =>
      r.status === "rejected" ? [String((r.reason as Error).message)] : [],
    );
    expect(reasons).toHaveLength(3);
    expect(reasons.join("\n")).toMatch(/must start with "sample\."/);
    expect(reasons.join("\n")).toMatch(/one short line/);
    expect(reasons.join("\n")).toMatch(/port "true" is not one of the node's ports/);
  });
});
