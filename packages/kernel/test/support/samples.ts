// Small contributions shared by the tests: one of each extension point.
import { z } from "zod";

import {
  defineNode,
  definePlugin,
  defineTool,
  type Channel,
  type OutboundMessage,
  type Plugin,
  type SpaceContext,
} from "../../src/index.js";
import { createFakeHarness } from "../../src/testing/index.js";

export const echoTool = defineTool({
  name: "sample_echo",
  title: "Echo",
  description: "Returns the text it was given, in upper case.",
  input: z.strictObject({ text: z.string().min(1) }),
  output: z.strictObject({ text: z.string() }),
  effect: "read",
  estimateCost: () => 100,
  execute: (input) =>
    Promise.resolve({ output: { text: input.text.toUpperCase() }, costMicrousd: 100 }),
});

/** An outward tool. `posted` records what execute acted on. */
export function createPostTool() {
  const posted: { place: string; text: string }[] = [];
  const tool = defineTool({
    name: "sample_post",
    title: "Post",
    description: "Posts a message to a place outside the app.",
    input: z.strictObject({ place: z.string().min(1), text: z.string().min(1) }),
    output: z.strictObject({ id: z.string() }),
    effect: "outward",
    confirm: (input) =>
      Promise.resolve(
        input.place === "forbidden"
          ? { blocked: "That place is not allowed." }
          : {
              action: `Post to ${input.place}`,
              summary: input.text,
              binding: { place: input.place, text: input.text },
            },
      ),
    execute(_input, ctx) {
      const binding = ctx.approved!.binding as { place: string; text: string };
      posted.push(binding);
      ctx.emit({
        type: "card",
        card: { kind: "link", title: "Posted", url: "https://example.invalid/1" },
      });
      return Promise.resolve({ output: { id: `post-${posted.length}` } });
    },
  });
  return { tool, posted };
}

export function createSampleChannel(id = "sample") {
  const sent: OutboundMessage[] = [];
  const updated: { externalId: string; msg: OutboundMessage }[] = [];
  const channel: Channel = {
    id,
    name: "Sample",
    capabilities: { threads: true, edit: true, maxTextLen: 500 },
    send(msg) {
      sent.push(msg);
      return Promise.resolve({ externalId: `ext-${sent.length}` });
    },
    update(externalId, msg) {
      updated.push({ externalId, msg });
      return Promise.resolve();
    },
  };
  return { channel, sent, updated };
}

export const branchNode = defineNode({
  type: "sample.branch",
  kind: "action",
  label: "Branch",
  description: "Chooses a port by comparing two values.",
  config: z.strictObject({ left: z.string(), right: z.string() }),
  output: z.strictObject({ result: z.boolean() }),
  ports: ["true", "false"],
  summarize: (c) => `${c.left} = ${c.right}?`,
  run: (ctx) => {
    const result = ctx.config.left === ctx.config.right;
    return Promise.resolve({
      status: "succeeded",
      output: { result },
      port: result ? "true" : "false",
    });
  },
});

/** A plugin that contributes to every extension point, and records its lifecycle in `log`. */
export function createSamplePlugin(
  o: {
    id?: string;
    requires?: string[];
    defaultEnabled?: boolean;
    log?: string[];
    failEnable?: () => boolean;
  } = {},
) {
  const id = o.id ?? "sample";
  const log = o.log ?? [];
  const contexts: SpaceContext[] = [];
  const prefix = id.replaceAll("-", "_");
  const plugin: Plugin = definePlugin({
    manifest: {
      id,
      name: "Sample",
      version: "1.0.0",
      apiVersion: 1,
      uses: { services: [] },
      summary: "One of everything.",
      description: "A plugin that contributes to every extension point, for the kernel's tests.",
      provides: ["harness", "tool_provider", "channel", "automation_node", "bundled_content", "ui"],
      ...(o.requires ? { requires: o.requires } : {}),
      ...(o.defaultEnabled !== undefined ? { defaultEnabled: o.defaultEnabled } : {}),
      settings: {
        fields: [
          { key: "greeting", kind: "text", label: "Greeting", default: "hello" },
          { key: "limit", kind: "number", label: "Limit", required: true, default: 3 },
          { key: "loud", kind: "toggle", label: "Loud" },
          {
            key: "mode",
            kind: "select",
            label: "Mode",
            options: [
              { value: "a", label: "A" },
              { value: "b", label: "B" },
            ],
          },
          { key: "token", kind: "secret", label: "Token", credentialType: "api_key" },
        ],
        actions: [{ id: "ping", label: "Ping" }],
      },
    },
    bundle: {
      skills: [
        {
          key: `${id}/skill`,
          version: 1,
          name: "Skill",
          summary: "A skill.",
          description: "Use it in tests.",
          body: "# Skill",
        },
      ],
    },
    load() {
      log.push(`load ${id}`);
    },
    enable(ctx) {
      log.push(`enable ${id} ${ctx.space.id}`);
      contexts.push(ctx);
      ctx.register.harness(createFakeHarness({ id: `${id}-harness` }));
      ctx.register.tool({ ...echoTool, name: `${prefix}_echo` });
      ctx.register.channel(createSampleChannel(`${id}-channel`).channel);
      ctx.register.node({ ...branchNode, type: `${id}.branch` });
      ctx.onDispose(() => void log.push(`dispose ${id} ${ctx.space.id}`));
      if (o.failEnable?.()) throw new Error("enable exploded");
    },
    async health(ctx) {
      return {
        status: (await ctx.secrets.has("token")) ? "ok" : "degraded",
        message: String(ctx.config.greeting),
      };
    },
    action: (_ctx, actionId) => Promise.resolve({ ok: true, message: `did ${actionId}` }),
  });
  return { plugin, log, contexts };
}
