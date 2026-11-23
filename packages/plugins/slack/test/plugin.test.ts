import { createKernel, type Channel, type NodeType, type SpaceRef } from "@polvo/kernel";
import {
  createFakeSecrets,
  createFakeServices,
  createMemoryLogger,
  createMemoryPluginStateStore,
  createTestHost,
  testSpace,
} from "@polvo/kernel/testing";
import { afterEach, describe, expect, it } from "vitest";

import { createSlackPlugin } from "../src/plugin.js";
import { createFakeSlack, createSlackPluginForFake } from "../src/testing/index.js";
import { connected, OWNER, tick, type Env } from "./support.js";

let env: Env | null = null;
afterEach(async () => {
  await env?.close();
  env = null;
});

const channelOf = (e: Env): Channel => e.host.registry.channel("slack")!;
const received = (e: Env) => e.host.fakes.intake.received.map((r) => r.msg);

describe("inbound", () => {
  it("hands the owner's direct message to Intake and marks it as being worked on", async () => {
    env = await connected();
    const { ts } = await env.fake.message(env.app.id, { user: OWNER, text: "what is on today?" });
    await env.fake.waitFor(() => received(env!).length === 1);
    expect(received(env)[0]).toMatchObject({
      channelId: "slack",
      externalId: `${env.dm}:${ts}`,
      conversationKey: `${env.dm}:${ts}`,
      place: { id: env.dm, kind: "dm" },
      sender: { externalId: OWNER, isOwner: true },
      text: "what is on today?",
    });
    await env.fake.waitFor(() => env!.fake.reactions.length === 1);
    expect(env.fake.reactions[0]).toMatchObject({ op: "add", ts, name: "eyes" });
  });

  it("dedups a redelivered message and the mention event of the same message", async () => {
    env = await connected();
    const { ts } = await env.fake.message(env.app.id, { user: OWNER, text: "once" });
    await env.fake.message(env.app.id, { user: OWNER, text: "once", ts });
    const m = await env.fake.message(env.app.id, {
      user: OWNER,
      channel: "C0GENERAL",
      text: `<@${env.app.botUserId}> also once`,
    });
    await env.fake.message(env.app.id, {
      type: "app_mention",
      user: OWNER,
      channel: "C0GENERAL",
      text: `<@${env.app.botUserId}> also once`,
      ts: m.ts,
    });
    await env.fake.waitFor(() => received(env!).length === 2);
    await tick(100);
    expect(received(env).map((r) => r.text)).toEqual(["once", "also once"]);
  });

  it("ignores anyone but the owner, counts and audits them, and never answers", async () => {
    env = await connected();
    await env.fake.message(env.app.id, { user: "U0STRANGER", text: "hi bot" });
    await env.fake.waitFor(() => env!.host.fakes.audit.rows.length === 1);
    expect(env.host.fakes.audit.rows[0]).toMatchObject({
      action: "channel.rejected",
      detail: { sender: "U0STRANGER" },
    });
    expect(received(env)).toHaveLength(0);
    const health = await env.host.kernel.health(env.host.space.id, "slack");
    expect(health.detail?.ignoredMessages).toBe("1");
    expect(env.fake.posts).toHaveLength(0);
    expect(env.fake.reactions).toHaveLength(0);
  });

  it("ignores its own posts, other bots and edits", async () => {
    env = await connected();
    await env.fake.message(env.app.id, {
      user: env.app.botUserId,
      text: "me",
      bot_id: env.app.botId,
    });
    await env.fake.message(env.app.id, { user: OWNER, text: "edited", subtype: "message_changed" });
    await env.fake.message(env.app.id, { user: "U0OTHERBOT", text: "beep", bot_id: "B9" });
    await env.fake.message(env.app.id, { user: OWNER, text: "real" });
    await env.fake.waitFor(() => received(env!).length === 1);
    await tick(100);
    expect(received(env).map((r) => r.text)).toEqual(["real"]);
  });

  it("maps a Slack thread to one conversation across several messages", async () => {
    env = await connected();
    const root = await env.fake.message(env.app.id, { user: OWNER, text: "start" });
    await env.fake.message(env.app.id, { user: OWNER, text: "and then", thread_ts: root.ts });
    await env.fake.message(env.app.id, { user: OWNER, text: "one more", thread_ts: root.ts });
    const other = await env.fake.message(env.app.id, { user: OWNER, text: "new topic" });
    await env.fake.waitFor(() => received(env!).length === 4);
    const keys = received(env).map((r) => r.conversationKey);
    expect(keys.slice(0, 3)).toEqual(Array(3).fill(`${env.dm}:${root.ts}`));
    expect(keys[3]).toBe(`${env.dm}:${other.ts}`);
    expect(received(env).map((r) => r.isThreadReply)).toEqual([false, true, true, false]);
  });

  it("in a channel, follows a thread it is in without a mention, and nothing else", async () => {
    env = await connected();
    const root = await env.fake.message(env.app.id, {
      user: OWNER,
      channel: "C0GENERAL",
      text: `<@${env.app.botUserId}> look at this`,
    });
    await env.fake.waitFor(() => received(env!).length === 1);
    await env.fake.message(env.app.id, { user: OWNER, channel: "C0GENERAL", text: "chatter" });
    await env.fake.message(env.app.id, {
      user: OWNER,
      channel: "C0GENERAL",
      text: "and in the thread",
      thread_ts: root.ts,
    });
    await env.fake.waitFor(() => received(env!).length === 2);
    await tick(100);
    expect(received(env).map((r) => r.text)).toEqual(["look at this", "and in the thread"]);
  });

  it("reads every owner message in a watched channel", async () => {
    env = await connected({ config: { places: "C0WATCH, #C0OTHER" } });
    await env.fake.message(env.app.id, { user: OWNER, channel: "C0WATCH", text: "deploy report" });
    await env.fake.waitFor(() => received(env!).length === 1);
    expect(received(env)[0]!.place).toEqual({ id: "C0WATCH", kind: "channel" });
  });
});

describe("trigger", () => {
  it("fires slack.message and the message does not also start a chat (SLK-7)", async () => {
    env = await connected();
    const node = env.host.registry.nodeType("slack.message")!.value as NodeType<{
      contains?: string;
    }>;
    const fired: { key: string; payload: unknown }[] = [];
    const armed = await node.arm!({
      space: env.host.space,
      automation: { id: "auto-1", name: "Reports" },
      config: { contains: "Report" },
      services: env.host.kernel.services,
      fire: (e) => Promise.resolve(void fired.push(e)),
    });
    const hit = await env.fake.message(env.app.id, { user: OWNER, text: "daily report please" });
    await env.fake.message(env.app.id, { user: OWNER, text: "just chatting" });
    await env.fake.waitFor(() => received(env!).length === 2);
    expect(fired).toHaveLength(1);
    expect(fired[0]!.key).toBe(`slack:${env.dm}:${hit.ts}`);
    expect(env.host.fakes.intake.unclaimed.map((m) => m.text)).toEqual(["just chatting"]);
    await armed.dispose();
  });

  it("describes its form fields in plain words", () => {
    return connected().then((e) => {
      env = e;
      const send = e.host.registry.nodeType("slack.send")!.value;
      const trigger = e.host.registry.nodeType("slack.message")!.value;
      expect(send.label).toBe("Send to Slack");
      expect(trigger.label).toBe("A Slack message");
      const shape = (trigger.config as unknown as { shape: Record<string, { meta(): unknown }> })
        .shape;
      expect(shape.place!.meta()).toMatchObject({ title: "In channel" });
      expect(send.summarize?.({ place: "#launch", text: "x" })).toBe("Send to #launch on Slack");
    });
  });
});

describe("outbound", () => {
  it("posts the reply in the thread as Slack markdown and clears the working mark", async () => {
    env = await connected();
    const root = await env.fake.message(env.app.id, { user: OWNER, text: "summarise" });
    await env.fake.waitFor(() => received(env!).length === 1);
    const sent = await channelOf(env).send({
      conversationKey: received(env)[0]!.conversationKey,
      placeId: env.dm,
      text: "**Done.** See [the doc](https://example.com).\n- one\n- two",
    });
    expect(env.fake.posts).toHaveLength(1);
    expect(env.fake.posts[0]).toMatchObject({
      channel: env.dm,
      threadTs: root.ts,
      text: "*Done.* See <https://example.com|the doc>.\n• one\n• two",
    });
    expect(sent.externalId).toBe(`${env.dm}:${env.fake.posts[0]!.ts}`);
    await env.fake.waitFor(() => env!.fake.reactions.some((r) => r.op === "remove"));
    expect(env.fake.reactions.find((r) => r.op === "remove")).toMatchObject({
      ts: root.ts,
      name: "eyes",
    });
  });

  it("answers a top-level direct message top-level, with no thread_ts, and clears its working mark", async () => {
    env = await connected();
    const root = await env.fake.message(env.app.id, { user: OWNER, text: "what is on today?" });
    await env.fake.waitFor(() => received(env!).length === 1);
    expect(received(env)[0]).toMatchObject({ place: { kind: "dm" }, isThreadReply: false });
    // The engine answers a direct message's default chat without a conversation key.
    await channelOf(env).send({ placeId: env.dm, text: "Two meetings." });
    expect(env.fake.posts).toHaveLength(1);
    expect(env.fake.posts[0]).toMatchObject({ channel: env.dm, text: "Two meetings." });
    expect(env.fake.posts[0]!.threadTs ?? null).toBeNull();
    await env.fake.waitFor(() => env!.fake.reactions.some((r) => r.op === "remove"));
    expect(env.fake.reactions.find((r) => r.op === "remove")).toMatchObject({
      ts: root.ts,
      name: "eyes",
    });
  });

  it("a reply in a direct message's thread keeps that thread's key", async () => {
    env = await connected();
    const root = await env.fake.message(env.app.id, { user: OWNER, text: "top" });
    await env.fake.message(env.app.id, { user: OWNER, text: "in the thread", thread_ts: root.ts });
    await env.fake.waitFor(() => received(env!).length === 2);
    const [top, reply] = received(env);
    expect(top).toMatchObject({ isThreadReply: false, conversationKey: `${env.dm}:${root.ts}` });
    expect(reply).toMatchObject({ isThreadReply: true, conversationKey: `${env.dm}:${root.ts}` });
    await channelOf(env).send({
      conversationKey: reply!.conversationKey,
      placeId: env.dm,
      text: "ok",
    });
    expect(env.fake.posts[0]).toMatchObject({ threadTs: root.ts });
  });

  it("splits a long reply into several posts in the same thread", async () => {
    env = await connected();
    const text = Array.from(
      { length: 60 },
      (_, i) => `Paragraph ${i}. ${"words ".repeat(25)}`,
    ).join("\n\n");
    expect(text.length).toBeGreaterThan(9_000);
    await channelOf(env).send({ conversationKey: `${env.dm}:1.000001`, placeId: env.dm, text });
    expect(env.fake.posts.length).toBeGreaterThanOrEqual(3);
    for (const p of env.fake.posts) {
      expect(p.text.length).toBeLessThanOrEqual(3_900);
      expect(p.threadTs).toBe("1.000001");
    }
  });

  it("edits a message in place", async () => {
    env = await connected();
    const { externalId } = await channelOf(env).send({ placeId: env.dm, text: "working…" });
    await channelOf(env).update!(externalId, { placeId: env.dm, text: "**done**" });
    expect(env.fake.updates[0]).toMatchObject({ channel: env.dm, text: "*done*" });
  });

  it("turns a failed post into plugin health, and the error carries no secret", async () => {
    env = await connected();
    env.fake.failNext("chat.postMessage", "not_in_channel");
    const err: unknown = await channelOf(env)
      .send({ placeId: "C0NOTIN", text: "hello" })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("not_in_channel");
    const health = await env.host.kernel.health(env.host.space.id, "slack");
    expect(health.status).toBe("degraded");
    expect(health.message).toMatch(/could not be posted.*not_in_channel.*invite/i);
    await channelOf(env).send({ placeId: env.dm, text: "ok now" });
    expect((await env.host.kernel.health(env.host.space.id, "slack")).status).toBe("ok");
  });
});

describe("settings, health and actions", () => {
  it("says what is missing before it is set up, and connects nothing", async () => {
    env = await connected({ secrets: false, config: { ownerUserId: "" } });
    const health = await env.host.kernel.health(env.host.space.id, "slack");
    expect(health).toMatchObject({ status: "unavailable" });
    expect(health.message).toBe(
      "Not set up yet. Add the bot token, the app token and your Slack member ID; the guide shows where to find each one.",
    );
    await tick(100);
    expect(env.fake.calls).toHaveLength(0);
    expect((await env.host.kernel.action(env.host.space.id, "slack", "test")).ok).toBe(false);
  });

  it("reports the connection by name", async () => {
    env = await connected();
    // `connected()` returns when the fake accepts the socket; the hub is connected only after
    // Slack's hello, and the name comes from auth.test. Wait on the health itself.
    const { host } = env;
    const health = await env.fake.waitFor(async () => {
      const h = await host.kernel.health(host.space.id, "slack");
      return h.status === "ok" && h.message.startsWith("Connected as") && h;
    });
    expect(health).toMatchObject({ status: "ok", message: "Connected as @polvo in Team 1." });
  });

  it("names the fix when Slack refuses the app token", async () => {
    const fake = await createFakeSlack();
    const app = fake.addApp();
    fake.revoke(app.id, "app");
    const host = await createTestHost({
      plugins: [createSlackPluginForFake(fake)],
      config: { slack: { ownerUserId: OWNER } },
      secrets: { slack: { botToken: app.botToken, appToken: app.appToken } },
    });
    env = {
      fake,
      app,
      host,
      dm: "",
      close: async () => (await host.dispose(), await fake.close()),
    };
    await fake.waitFor(() => fake.calls.some((c) => c.method === "apps.connections.open"));
    await tick(100);
    const health = await host.kernel.health(host.space.id, "slack");
    expect(health.status).toBe("unavailable");
    expect(health.message).toMatch(
      /^Slack refused the app token: create one with `connections:write`/,
    );
    expect(fake.calls.filter((c) => c.method === "apps.connections.open")).toHaveLength(1);
    const test = await host.kernel.action(host.space.id, "slack", "test");
    expect(test.ok).toBe(false);
    expect(test.message).toMatch(/refused the app token/);
  });

  it("names the fix when Slack refuses the bot token, and does not connect", async () => {
    const fake = await createFakeSlack();
    const app = fake.addApp();
    fake.revoke(app.id, "bot");
    const host = await createTestHost({
      plugins: [createSlackPluginForFake(fake)],
      config: { slack: { ownerUserId: OWNER } },
      secrets: { slack: { botToken: app.botToken, appToken: app.appToken } },
    });
    env = {
      fake,
      app,
      host,
      dm: "",
      close: async () => (await host.dispose(), await fake.close()),
    };
    await fake.waitFor(() => fake.calls.some((c) => c.method === "auth.test"));
    await tick(50);
    const health = await host.kernel.health(host.space.id, "slack");
    expect(health.message).toMatch(/^Slack refused the bot token/);
    expect(fake.opened(app.id)).toBe(0);
  });

  it("says Reconnecting… while the connection is down", async () => {
    const fake = await createFakeSlack();
    const app = fake.addApp();
    const host = await createTestHost({
      plugins: [createSlackPluginForFake(fake, { timing: { backoffMs: 60_000 } })],
      config: { slack: { ownerUserId: OWNER } },
      secrets: { slack: { botToken: app.botToken, appToken: app.appToken } },
    });
    env = {
      fake,
      app,
      host,
      dm: "",
      close: async () => (await host.dispose(), await fake.close()),
    };
    await fake.waitFor(() => fake.connections(app.id) === 1);
    fake.drop(app.id);
    await fake.waitFor(
      async () => (await host.kernel.health(host.space.id, "slack")).message === "Reconnecting…",
    );
    expect((await host.kernel.health(host.space.id, "slack")).status).toBe("degraded");
  });

  it("tests the connection and sends the owner a test message", async () => {
    env = await connected();
    const test = await env.host.kernel.action(env.host.space.id, "slack", "test");
    expect(test).toEqual({
      ok: true,
      message:
        "Slack answered: the bot is signed in as @polvo in Team 1, and the app token can open a connection.",
    });
    const hello = await env.host.kernel.action(env.host.space.id, "slack", "testMessage");
    expect(hello.ok).toBe(true);
    expect(env.fake.posts.at(-1)).toMatchObject({ channel: env.dm });
    expect(env.fake.posts.at(-1)!.text).toMatch(/^Hello from \*polvo\*/);
  });

  it("explains a wrong member id on the test message", async () => {
    env = await connected({ config: { ownerUserId: "someone" } });
    const hello = await env.host.kernel.action(env.host.space.id, "slack", "testMessage");
    expect(hello).toEqual({
      ok: false,
      message: "Slack does not know that member ID. Copy it again from your Slack profile.",
    });
  });

  it("checks the bot token while switched off", async () => {
    env = await connected({ connect: false });
    await env.host.kernel.disable(env.host.space.id, "slack");
    const health = await env.host.kernel.health(env.host.space.id, "slack");
    expect(health).toEqual({
      status: "ok",
      message: "Ready. Switch Slack on to connect as @polvo in Team 1.",
    });
  });
});

describe("lifecycle and isolation", () => {
  it("disable closes the connection and stops reading", async () => {
    env = await connected();
    await env.host.kernel.disable(env.host.space.id, "slack");
    await env.fake.waitFor(() => env!.fake.connections(env!.app.id) === 0);
    await tick(150);
    expect(env.fake.opened(env.app.id)).toBe(1);
    expect(env.host.registry.channel("slack")).toBeUndefined();
    await env.host.kernel.enable(env.host.space.id, "slack");
    await env.fake.waitFor(() => env!.fake.connections(env!.app.id) === 1);
  });

  it("two spaces with two apps never see each other's messages", async () => {
    const fake = await createFakeSlack();
    const appA = fake.addApp();
    const appB = fake.addApp();
    const store = createMemoryPluginStateStore();
    const secrets = new Map([
      ["a", createFakeSecrets({ botToken: appA.botToken, appToken: appA.appToken })],
      ["b", createFakeSecrets({ botToken: appB.botToken, appToken: appB.appToken })],
    ]);
    const kernel = createKernel({
      store,
      log: createMemoryLogger(),
      secrets: (space: SpaceRef) => secrets.get(space.slug)!,
    });
    const fakes = createFakeServices({ into: kernel.services, events: kernel.events });
    await kernel.load([createSlackPluginForFake(fake)]);
    const a = testSpace({ slug: "a" });
    const b = testSpace({ slug: "b" });
    for (const s of [a, b]) {
      store.rows.set(s.id, [{ pluginId: "slack", enabled: true, config: { ownerUserId: OWNER } }]);
      await kernel.openSpace(s);
    }
    try {
      await fake.waitFor(() => fake.connections(appA.id) === 1 && fake.connections(appB.id) === 1);
      await fake.message(appA.id, { user: OWNER, text: "for A" });
      await fake.message(appB.id, { user: OWNER, text: "for B" });
      await fake.waitFor(() => fakes.intake.received.length === 2);
      const by = (s: SpaceRef) =>
        fakes.intake.received.filter((r) => r.space.id === s.id).map((r) => r.msg.text);
      expect(by(a)).toEqual(["for A"]);
      expect(by(b)).toEqual(["for B"]);
      await kernel.registry(b.id).channel("slack")!.send({ placeId: "C0B", text: "from B" });
      expect(fake.posts.map((p) => [p.appId, p.text])).toEqual([[appB.id, "from B"]]);
      expect((await kernel.health(a.id, "slack")).message).toBe("Connected as @polvo in Team 1.");
      expect((await kernel.health(b.id, "slack")).message).toBe("Connected as @polvo2 in Team 2.");
      await kernel.disable(a.id, "slack");
      await fake.waitFor(() => fake.connections(appA.id) === 0);
      expect(fake.connections(appB.id)).toBe(1);
    } finally {
      await kernel.dispose();
      await fake.close();
    }
  });

  it("shutdown closes every connection", async () => {
    env = await connected();
    await env.host.dispose();
    await env.fake.waitFor(() => env!.fake.connections(env!.app.id) === 0);
    await env.fake.close();
    env = null;
  });
});

describe("secrets", () => {
  it("never appear in logs, stored state, health, action results or errors", async () => {
    env = await connected();
    const { fake, app, host } = env;
    const tokens = [app.botToken, app.appToken];
    const seen: string[] = [];
    await fake.message(app.id, { user: OWNER, text: "hi" });
    await fake.message(app.id, { user: "U0STRANGER", text: "hi" });
    fake.failNext("chat.postMessage", "channel_not_found");
    seen.push(
      await channelOf(env)
        .send({ placeId: "C0X", text: "x" })
        .then(
          () => "sent",
          (e: unknown) => (e as Error).message,
        ),
    );
    fake.drop(app.id);
    await fake.waitFor(() => fake.opened(app.id) === 2);
    fake.revoke(app.id, "app");
    fake.disconnect(app.id, "refresh_requested");
    await fake.waitFor(
      async () => (await host.kernel.health(host.space.id, "slack")).status === "unavailable",
    );
    seen.push(JSON.stringify(await host.kernel.health(host.space.id, "slack")));
    seen.push(JSON.stringify(await host.kernel.action(host.space.id, "slack", "test")));
    seen.push(JSON.stringify(await host.kernel.action(host.space.id, "slack", "testMessage")));
    seen.push(JSON.stringify(host.kernel.status(host.space.id)));
    seen.push(JSON.stringify([...host.store.rows.values()]));
    seen.push(JSON.stringify(host.fakes.audit.rows), JSON.stringify(host.fakes.intake.received));
    seen.push(host.log.text());
    for (const s of seen) for (const tok of tokens) expect(s).not.toContain(tok);
    // The connection URL carries a one-use ticket: it is not logged either.
    expect(host.log.text()).not.toContain("ticket=");
  });
});

describe("plugin object", () => {
  it("reads the API base from the host env", async () => {
    const fake = await createFakeSlack();
    const app = fake.addApp();
    const host = await createTestHost({
      plugins: [createSlackPlugin({ timing: { postGapMs: 0, apiRetries: 0 } })],
      env: { POLVO_SLACK_API_BASE: fake.apiBase },
      config: { slack: { ownerUserId: OWNER } },
      secrets: { slack: { botToken: app.botToken, appToken: app.appToken } },
    });
    env = {
      fake,
      app,
      host,
      dm: "",
      close: async () => (await host.dispose(), await fake.close()),
    };
    await fake.waitFor(() => fake.connections(app.id) === 1);
  });
});

describe("sender allowlist (design 19)", () => {
  it("empty by default: nobody", async () => {
    env = await connected();
    expect(channelOf(env).trustedSenders?.()).toEqual([]);
  });

  it("the owner's list of member IDs, trimmed and without duplicates", async () => {
    env = await connected({ config: { trustedSenders: ` ${OWNER}, U0FRIEND\n${OWNER},, ` } });
    expect(channelOf(env).trustedSenders?.()).toEqual([OWNER, "U0FRIEND"]);
  });

  it("is a field on the settings form that says what it hands out", () => {
    const field = createSlackPlugin().manifest.settings!.fields.find(
      (f) => f.key === "trustedSenders",
    )!;
    expect(field).toMatchObject({ kind: "text", label: "Who gets the agent's computer" });
    expect(field.required).toBeFalsy();
    expect(field.help).toMatch(/git push and gh/);
    expect(field.help).toMatch(/empty and no Slack message does/);
    expect(field.help).toMatch(/Only the space's owner/);
  });
});

describe("who answers in Slack", () => {
  it("unset: null, so intake uses the space's default", async () => {
    env = await connected();
    expect(channelOf(env).answeringAgent?.()).toBeNull();
  });

  it("the agent picked under Who answers in Slack", async () => {
    env = await connected({ config: { defaultAgent: " agent-1 " } });
    expect(channelOf(env).answeringAgent?.()).toBe("agent-1");
  });
});
