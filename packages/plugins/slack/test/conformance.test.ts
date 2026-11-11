import type { ToolDef, WaitRef } from "@polvo/kernel";
import {
  channelConformance,
  nodeConformance,
  pluginConformance,
  registerConformance,
  toolConformance,
} from "@polvo/kernel/testing";
import { afterAll, beforeAll, describe, it } from "vitest";

import { createFakeSlack, createSlackPluginForFake } from "../src/testing/index.js";
import { connected, OWNER, type Env } from "./support.js";

describe("plugin conformance", async () => {
  const fake = await createFakeSlack();
  const app = fake.addApp();
  afterAll(() => fake.close());
  registerConformance(
    pluginConformance(createSlackPluginForFake(fake), {
      config: { ownerUserId: OWNER },
      secrets: { botToken: app.botToken, appToken: app.appToken },
      // Its settings buttons, pressed against the fake Slack (R-12).
      actions: true,
    }),
    it,
  );
});

describe("channel, tool and node conformance", () => {
  let env: Env;
  beforeAll(async () => {
    env = await connected();
    env.host.fakes.tools.add(env.host.registry.tool("slack_post")!.value, {
      secrets: env.host.secrets("slack"),
    });
  });
  afterAll(() => env.close());

  it("channel", async () => {
    const { fake, app, host } = env;
    const cases = channelConformance(host.registry.channel("slack")!, {
      outbound: { placeId: "C0GENERAL", text: "conformance says hi" },
      async inbound() {
        const root = await fake.message(app.id, { user: OWNER, text: "first" });
        await fake.message(app.id, { user: OWNER, text: "reply", thread_ts: root.ts });
        await fake.waitFor(() => host.fakes.intake.received.length >= 2);
        return host.fakes.intake.received.map((r) => r.msg);
      },
    });
    for (const c of cases) await c.run();
  });

  it("tool slack_post", async () => {
    const tool: ToolDef = env.host.registry.tool("slack_post")!.value;
    const cases = toolConformance(tool, {
      input: { place: "C0GENERAL", text: "hello" },
      invalidInput: { place: "", text: "" },
      pluginId: "slack",
      context: {
        space: env.host.space,
        services: env.host.kernel.services,
        secrets: env.host.secrets("slack"),
      },
      secrets: [env.app.botToken, env.app.appToken],
    });
    for (const c of cases) await c.run();
  });

  it("node slack.message", async () => {
    const node = env.host.registry.nodeType("slack.message")!.value;
    let n = 0;
    const cases = nodeConformance(node, {
      config: { contains: "conformance" },
      invalidConfig: { place: 3 },
      pluginId: "slack",
      services: env.host.kernel.services,
      space: env.host.space,
      async stimulate() {
        n += 1;
        await env.fake.message(env.app.id, { user: OWNER, text: `conformance ${n}` });
        await new Promise((r) => setTimeout(r, 50));
      },
    });
    for (const c of cases) await c.run();
  });

  it("node slack.send", async () => {
    const node = env.host.registry.nodeType("slack.send")!.value;
    const cases = nodeConformance(node, {
      config: { place: "C0GENERAL", text: "from a step" },
      invalidConfig: { place: "C0GENERAL" },
      pluginId: "slack",
      services: env.host.kernel.services,
      space: env.host.space,
      async settle(wait: WaitRef) {
        await env.host.fakes.approvals.decide(env.host.space, wait.ref, "approve", {
          userId: OWNER,
          via: "app",
        });
      },
    });
    for (const c of cases) await c.run();
  });
});
