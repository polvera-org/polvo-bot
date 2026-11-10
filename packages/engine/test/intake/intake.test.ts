import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Intake } from "@polvo/kernel";
import type { Channel, InboundMessage, OutboundMessage } from "@polvo/kernel";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import { getChannelBinding, getThread, listAudit, listThreadSegments } from "@polvo/db";
import type { Agent } from "@polvo/db";

import { startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const SECRET = "xoxb-9281736455-abcdefghijklmnopqrstuv";

function fakeChannel(id: string) {
  const sent: OutboundMessage[] = [];
  const channel: Channel = {
    id,
    name: id,
    capabilities: { threads: true, edit: false, maxTextLen: 200 },
    send(msg) {
      sent.push(msg);
      return Promise.resolve({ externalId: `out-${sent.length}` });
    },
  };
  return { channel, sent };
}

describe.skipIf(!reachable)("channel intake", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  let agent: Agent;
  const chat = fakeChannel("chat");
  const burst = fakeChannel("burst");
  let n = 0;

  const inbound = (text: string, over: Partial<InboundMessage> = {}): InboundMessage => ({
    channelId: "chat",
    externalId: `m-${(n += 1)}`,
    conversationKey: "C1:100",
    place: { id: "C1", kind: "channel" },
    sender: { externalId: "U1", isOwner: true },
    text,
    isThreadReply: false,
    receivedAt: new Date().toISOString(),
    ...over,
  });
  const lastReply = () => chat.sent.at(-1)?.text;
  const threadId = async () => (await t.engine.threads.open(t.space, agent.id)).threadId;
  const settle = async () => {
    await until(() => t.engine.runs.activeRunIds().length === 0, "runs to end");
    await t.engine.idle();
  };

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      channels: [chat.channel, burst.channel],
      secrets: [SECRET],
      config: { intakePerMinute: 25 },
    });
    agent = await t.agent({ name: "Front desk" });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("is what the kernel's Intake key provides", () => {
    expect(t.kernel.services.get(Intake)).toBe(t.engine.intake);
  });

  it("lets nobody but the owner reach an agent", async () => {
    await t.engine.intake.receive(
      t.space,
      inbound("do something for me", { sender: { externalId: "U2", isOwner: false } }),
    );
    await t.engine.intake.receive(t.space, { channelId: "chat" } as InboundMessage);
    await new Promise((r) => setTimeout(r, 50));
    expect(fake.runs).toHaveLength(0);
    expect(chat.sent).toHaveLength(0);
    const audit = (await t.db((d) => listAudit(d))).filter((a) => a.action === "channel.rejected");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorKind: "channel", actorRef: "chat" });
  });

  it("starts a run in the default agent's thread once, and answers where the message came from", async () => {
    fake.script(fakeScripts.reply(`All done. The token was ${SECRET}.`));
    const msg = inbound("please tidy up");
    await Promise.all([
      t.engine.intake.receive(t.space, msg),
      t.engine.intake.receive(t.space, msg),
    ]);
    await settle();
    await t.engine.intake.receive(t.space, msg); // a transport retry, later
    await settle();
    expect(fake.runs.map((r) => r.prompt)).toEqual(["please tidy up"]);
    await until(() => chat.sent.length === 1, "the reply");
    expect(chat.sent[0]).toMatchObject({ conversationKey: "C1:100", placeId: "C1" });
    expect(chat.sent[0]!.text).toContain("All done.");
    expect(chat.sent[0]!.text).not.toContain(SECRET);
    expect(await t.db(async (d) => getThread(d, await threadId()))).toMatchObject({
      agentId: agent.id,
      state: "idle",
    });

    // The same conversation continues the same thread and resumes the harness conversation.
    fake.script(fakeScripts.reply("second"));
    await t.engine.intake.receive(t.space, inbound("and the kitchen", { isThreadReply: true }));
    await settle();
    expect(fake.calls.at(-1)).toMatchObject({ mode: "resume", req: { prompt: "and the kitchen" } });
    await until(() => lastReply() === "second", "the second reply");
  });

  it("keeps where a conversation answers on its binding, so a restart still knows", async () => {
    // Bound by the test above, from place C1.
    expect(await t.db((d) => getChannelBinding(d, "chat", "C1:100"))).toMatchObject({
      placeId: "C1",
    });
    fake.script(fakeScripts.reply("moved"));
    await t.engine.intake.receive(
      t.space,
      inbound("over here now", { isThreadReply: true, place: { id: "C2", kind: "channel" } }),
    );
    await settle();
    expect((await t.db((d) => getChannelBinding(d, "chat", "C1:100")))?.placeId).toBe("C2");
  });

  it("gives a listener the first say; one that claims a message keeps it out of chat", async () => {
    const seen: string[] = [];
    const sub = t.engine.intake.listen(t.space, "chat", (m) => {
      seen.push(m.text);
      return Promise.resolve(m.text.startsWith("deploy"));
    });
    expect(t.engine.intake.listeners(t.space.id)).toBe(1);
    const runsBefore = fake.runs.length;
    await t.engine.intake.receive(t.space, inbound("deploy the site"));
    await settle();
    expect(fake.runs).toHaveLength(runsBefore);
    fake.script(fakeScripts.reply("chatted"));
    await t.engine.intake.receive(t.space, inbound("just chatting"));
    await settle();
    expect(fake.runs).toHaveLength(runsBefore + 1);
    expect(seen).toEqual(["deploy the site", "just chatting"]);
    await sub.dispose();
    expect(t.engine.intake.listeners(t.space.id)).toBe(0);
    // A listener that throws does not swallow the message.
    const bad = t.engine.intake.listen(t.space, "chat", () => Promise.reject(new Error("boom")));
    fake.script(fakeScripts.reply("still here"));
    await t.engine.intake.receive(t.space, inbound("deploy again"));
    await settle();
    await bad.dispose();
    expect(fake.runs.at(-1)!.prompt).toBe("deploy again");
  });

  it("understands stop, status, new and clear", async () => {
    await t.engine.intake.receive(t.space, inbound("stop"));
    expect(lastReply()).toBe("Nothing is running.");
    await t.engine.intake.receive(t.space, inbound("/status"));
    expect(lastReply()).toBe("Status: idle.");

    fake.script(fakeScripts.hang());
    await t.engine.intake.receive(t.space, inbound("a long job"));
    await until(() => fake.runs.at(-1)?.prompt === "a long job", "the run");
    await t.engine.intake.receive(t.space, inbound("status"));
    expect(lastReply()).toBe("Status: working.");
    fake.script(fakeScripts.reply("after the long job"));
    await t.engine.intake.receive(t.space, inbound("one more thing"));
    expect(lastReply()).toBe("Queued. It starts when the current run ends.");
    await t.engine.intake.receive(t.space, inbound("new"));
    expect(lastReply()).toBe("A run is active. Send stop first.");
    await t.engine.intake.receive(t.space, inbound("Stop"));
    await until(() => chat.sent.some((m) => m.text === "Stopped."), "the stop reply");
    await until(() => fake.runs.at(-1)?.prompt === "one more thing", "the queued message");
    await settle();
    await until(() => lastReply() === "after the long job", "its reply");

    const before = (await t.db(async (d) => listThreadSegments(d, await threadId()))).length;
    await t.engine.intake.receive(t.space, inbound("/new"));
    expect(lastReply()).toBe("Started a fresh conversation.");
    expect((await t.db(async (d) => listThreadSegments(d, await threadId()))).length).toBe(
      before + 1,
    );
    // Words that merely start like a command are messages.
    fake.script(fakeScripts.reply("not a command"));
    await t.engine.intake.receive(t.space, inbound("new ideas for the landing page please"));
    await settle();
    expect(fake.runs.at(-1)!.prompt).toBe("new ideas for the landing page please");
    expect(fake.calls.at(-1)!.mode).toBe("start");
  });

  it("drops what exceeds the per-minute limit", async () => {
    let heard = 0;
    const sub = t.engine.intake.listen(t.space, "burst", () => {
      heard += 1;
      return Promise.resolve(true);
    });
    for (let i = 0; i < 40; i += 1)
      await t.engine.intake.receive(t.space, inbound("x", { channelId: "burst" }));
    await sub.dispose();
    expect(heard).toBe(25);
  });
});
