import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Intake } from "@polvo/kernel";
import type { Channel, InboundMessage, OutboundMessage } from "@polvo/kernel";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import {
  archiveAgentThreads,
  deleteAgent,
  getChannelBinding,
  getDefaultThread,
  getSession,
  getThread,
  getThreadByOriginKey,
  listAgentThreads,
  listAgents,
  listAudit,
  listSessionMessages,
  listThreadSegments,
  updateAgent,
  updateSpaceSettings,
} from "@polvo/db";
import type { Agent } from "@polvo/db";

import { NEW_CHAT_HINT } from "../../src/intake/index.js";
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

  /** A top-level direct message by default. */
  const inbound = (text: string, over: Partial<InboundMessage> = {}): InboundMessage => ({
    channelId: "chat",
    externalId: `m-${(n += 1)}`,
    conversationKey: `D1:${n}`,
    place: { id: "D1", kind: "dm" },
    sender: { externalId: "U1", isOwner: true },
    text,
    isThreadReply: false,
    receivedAt: new Date().toISOString(),
    ...over,
  });
  const lastSent = () => chat.sent.at(-1);
  const lastReply = () => lastSent()?.text;
  /** The chat of the direct message D1's top level. */
  const dmChat = async () => (await getThreadByOriginKey(t.space, "chat:dm:D1"))!.id;
  const chatOfKey = (key: string) => getThreadByOriginKey(t.space, `chat:${key}`);
  const boundThread = async (key: string) => {
    const b = await getChannelBinding(t.space, "chat", key);
    return b ? (await getSession(t.space, b.sessionId))?.threadId : null;
  };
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
      config: { intakePerMinute: 40 },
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
    const audit = (await listAudit(t.space)).filter((a) => a.action === "channel.rejected");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorKind: "channel", actorRef: "chat" });
  });

  it("a top-level direct message runs once in the direct message's own chat and is answered top-level", async () => {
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
    // Top-level in the direct message: no thread.
    expect(chat.sent[0]).toEqual({ placeId: "D1", text: expect.any(String) as unknown });
    expect(chat.sent[0]!.text).toContain("All done.");
    expect(chat.sent[0]!.text).not.toContain(SECRET);
    expect(await boundThread(msg.conversationKey)).toBe(await dmChat());
    expect(await getThread(t.space, await dmChat())).toMatchObject({
      agentId: agent.id,
      isDefault: false,
      origin: "channel",
      originKey: "chat:dm:D1",
      title: "chat DM",
      state: "idle",
    });

    // The next top-level direct message continues the same chat and conversation.
    fake.script(fakeScripts.reply("second"));
    await t.engine.intake.receive(t.space, inbound("and the kitchen"));
    await settle();
    expect(fake.calls.at(-1)).toMatchObject({ mode: "resume", req: { prompt: "and the kitchen" } });
    await until(() => lastReply() === "second", "the second reply");
    expect(lastSent()?.conversationKey).toBeUndefined();
    expect(await listAgentThreads(t.space, agent.id)).toHaveLength(1);

    // An archived DM chat comes back for the next top-level direct message.
    await t.engine.threads.archive(t.space, await dmChat());
    fake.script(fakeScripts.reply("back"));
    await t.engine.intake.receive(t.space, inbound("still there?"));
    await settle();
    await until(() => lastReply() === "back", "the reply after unarchive");
    expect(lastSent()?.conversationKey).toBeUndefined();
    expect((await getThread(t.space, await dmChat()))?.archivedAt).toBeNull();
    expect(await listAgentThreads(t.space, agent.id)).toHaveLength(1);
  });

  it("keeps where a conversation answers on its binding, so a restart still knows", async () => {
    fake.script(fakeScripts.reply("here"));
    const first = inbound("where are you");
    await t.engine.intake.receive(t.space, first);
    await settle();
    expect(await getChannelBinding(t.space, "chat", first.conversationKey)).toMatchObject({
      placeId: "D1",
    });
    fake.script(fakeScripts.reply("moved"));
    await t.engine.intake.receive(
      t.space,
      inbound("over here now", {
        conversationKey: first.conversationKey,
        place: { id: "D2", kind: "dm" },
      }),
    );
    await settle();
    expect((await getChannelBinding(t.space, "chat", first.conversationKey))?.placeId).toBe("D2");
  });

  it("a reply in the Slack thread under a direct message gets its own chat, and stays in it", async () => {
    const dm = inbound("start of a thread");
    fake.script(fakeScripts.reply("default answer"));
    await t.engine.intake.receive(t.space, dm);
    await settle();
    expect(await boundThread(dm.conversationKey)).toBe(await dmChat());

    fake.script(fakeScripts.reply("thread answer"));
    await t.engine.intake.receive(
      t.space,
      inbound("a reply in the thread", { conversationKey: dm.conversationKey, isThreadReply: true }),
    );
    await settle();
    const own = await chatOfKey(dm.conversationKey);
    expect(own).toMatchObject({
      agentId: agent.id,
      isDefault: false,
      origin: "channel",
      originKey: `chat:${dm.conversationKey}`,
      title: "a reply in the thread",
    });
    // The binding moved to the thread's chat (an upsert), and the answer went into the thread.
    expect(await boundThread(dm.conversationKey)).toBe(own!.id);
    await until(() => lastReply() === "thread answer", "the thread answer");
    expect(lastSent()).toMatchObject({ conversationKey: dm.conversationKey, placeId: "D1" });
    // A fresh conversation: not the DM chat's.
    expect(fake.calls.at(-1)).toMatchObject({ mode: "start" });

    fake.script(fakeScripts.reply("again"));
    await t.engine.intake.receive(
      t.space,
      inbound("second reply", { conversationKey: dm.conversationKey, isThreadReply: true }),
    );
    await settle();
    expect(fake.calls.at(-1)).toMatchObject({ mode: "resume", req: { prompt: "second reply" } });
    expect(await listThreadSegments(t.space, own!.id)).toHaveLength(1);
    // D1's chat, D2's chat (the binding test above) and this thread's chat.
    expect(await listAgentThreads(t.space, agent.id)).toHaveLength(3);
  });

  it("a chat made by a message the channel keeps is marked with the plugin; it cannot be deleted", async () => {
    fake.script(fakeScripts.reply("kept"));
    await t.engine.intake.receive(
      t.space,
      inbound("hello", { place: { id: "D9", kind: "dm" }, keepChat: true }),
    );
    await settle();
    const kept = (await getThreadByOriginKey(t.space, "chat:dm:D9"))!;
    expect(kept.protectedBy).toEqual(expect.any(String));
    await expect(
      t.engine.threads.delete(t.space, kept.id, { by: { userId: t.ownerId } }),
    ).rejects.toMatchObject({ code: "refused", detail: { reason: "protected" } });
    // Without the flag nothing is kept (the D1 chat above).
    expect((await getThread(t.space, await dmChat()))?.protectedBy).toBeNull();
  });

  it("a top-level message in a channel gets its own chat; replies in its thread stay there", async () => {
    const top = inbound("channel question", {
      conversationKey: "C1:400",
      place: { id: "C1", kind: "channel" },
    });
    fake.script(fakeScripts.reply("channel answer"));
    await t.engine.intake.receive(t.space, top);
    await settle();
    const own = await chatOfKey("C1:400");
    expect(own).toMatchObject({ origin: "channel", isDefault: false, title: "channel question" });
    await until(() => lastReply() === "channel answer", "the answer");
    expect(lastSent()).toMatchObject({ conversationKey: "C1:400", placeId: "C1" });

    fake.script(fakeScripts.reply("follow-up answer"));
    await t.engine.intake.receive(
      t.space,
      inbound("follow-up", {
        conversationKey: "C1:400",
        place: { id: "C1", kind: "channel" },
        isThreadReply: true,
      }),
    );
    await settle();
    expect(await chatOfKey("C1:400")).toMatchObject({ id: own!.id });
    expect(fake.calls.at(-1)).toMatchObject({ mode: "resume" });

    // Archived meanwhile: a new message unarchives it.
    await t.engine.threads.archive(t.space, own!.id);
    fake.script(fakeScripts.reply("back"));
    await t.engine.intake.receive(
      t.space,
      inbound("still there?", {
        conversationKey: "C1:400",
        place: { id: "C1", kind: "channel" },
        isThreadReply: true,
      }),
    );
    await settle();
    expect((await getThread(t.space, own!.id))?.archivedAt).toBeNull();
    await until(() => lastReply() === "back", "the answer after unarchive");
  });

  it("two first messages of one Slack thread at once make one chat", async () => {
    const at = { conversationKey: "C1:500", place: { id: "C1", kind: "channel" as const } };
    fake.script(fakeScripts.reply("a"));
    fake.script(fakeScripts.reply("b"));
    const before = (await listAgentThreads(t.space, agent.id)).length;
    await Promise.all([
      t.engine.intake.receive(t.space, inbound("race one", at)),
      t.engine.intake.receive(t.space, inbound("race two", { ...at, isThreadReply: true })),
    ]);
    await settle();
    expect(await listAgentThreads(t.space, agent.id)).toHaveLength(before + 1);
    expect(fake.runs.filter((r) => r.prompt.startsWith("race "))).toHaveLength(2);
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

  it("understands stop, status and clear; new is answered with a hint and starts nothing", async () => {
    await t.engine.intake.receive(t.space, inbound("stop"));
    expect(lastReply()).toBe("Nothing is running.");
    expect(lastSent()?.conversationKey).toBeUndefined();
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
    await t.engine.intake.receive(t.space, inbound("clear"));
    expect(lastReply()).toBe("A run is active. Send stop first.");
    await t.engine.intake.receive(t.space, inbound("Stop"));
    await until(() => chat.sent.some((m) => m.text === "Stopped."), "the stop reply");
    await until(() => fake.runs.at(-1)?.prompt === "one more thing", "the queued message");
    await settle();
    await until(() => lastReply() === "after the long job", "its reply");

    const segs = async () => (await listThreadSegments(t.space, await dmChat())).length;
    const before = await segs();
    await t.engine.intake.receive(t.space, inbound("/clear"));
    expect(lastReply()).toBe("Started a fresh conversation.");
    expect(await segs()).toBe(before + 1);

    // `new` is no command: a hint, no run, no segment, and no chat for a fresh Slack thread.
    const runsBefore = fake.runs.length;
    const chatsBefore = (await listAgentThreads(t.space, agent.id)).length;
    await t.engine.intake.receive(t.space, inbound("/new"));
    expect(lastReply()).toBe(NEW_CHAT_HINT);
    await t.engine.intake.receive(
      t.space,
      inbound("new", { conversationKey: "C1:600", place: { id: "C1", kind: "channel" } }),
    );
    expect(lastSent()).toMatchObject({ text: NEW_CHAT_HINT, conversationKey: "C1:600" });
    await settle();
    expect(fake.runs).toHaveLength(runsBefore);
    expect(await segs()).toBe(before + 1);
    expect(await listAgentThreads(t.space, agent.id)).toHaveLength(chatsBefore);

    // Words that merely start like a command are messages.
    fake.script(fakeScripts.reply("not a command"));
    await t.engine.intake.receive(t.space, inbound("new ideas for the landing page please"));
    await settle();
    expect(fake.runs.at(-1)!.prompt).toBe("new ideas for the landing page please");
  });

  it("answers a run the host started in Slack when the owner last wrote from Slack", async () => {
    const host = { kind: "delegation" as const, parentRunId: "00000000-0000-4000-8000-000000000001" };
    // The DM chat: the owner's last message came from Slack (the tests above).
    fake.script(fakeScripts.reply("report digested"));
    const woke = await t.engine.threads.send(t.space, await dmChat(), {
      text: "A child reported.",
      origin: host,
    });
    if (woke.kind !== "started") throw new Error("not started");
    await t.done(woke.runId);
    await until(() => lastReply() === "report digested", "the wake-up answer");
    // Top-level in the direct message, where a reply continues the DM chat.
    expect(lastSent()!.conversationKey).toBeUndefined();

    // A chat a channel thread made: the answer goes into its thread.
    const own = (await chatOfKey("C1:400"))!;
    fake.script(fakeScripts.reply("thread wake-up"));
    const second = await t.engine.threads.send(t.space, own.id, { text: "News.", origin: host });
    if (second.kind !== "started") throw new Error("not started");
    await t.done(second.runId);
    await until(() => lastReply() === "thread wake-up", "the thread wake-up answer");
    expect(lastSent()).toMatchObject({ conversationKey: "C1:400", placeId: "C1" });

    // The owner wrote last from the app: Slack hears nothing.
    const sentBefore = chat.sent.length;
    fake.script(fakeScripts.reply("from the app"));
    const app = await t.engine.threads.send(t.space, own.id, {
      text: "typed in the app",
      origin: { kind: "owner", userId: t.ownerId },
    });
    if (app.kind !== "started") throw new Error("not started");
    await t.done(app.runId);
    fake.script(fakeScripts.reply("quiet"));
    const third = await t.engine.threads.send(t.space, own.id, { text: "More news.", origin: host });
    if (third.kind !== "started") throw new Error("not started");
    await t.done(third.runId);
    await new Promise((r) => setTimeout(r, 50));
    expect(chat.sent).toHaveLength(sentBefore);
  });

  it("drops what exceeds the per-minute limit", async () => {
    let heard = 0;
    const sub = t.engine.intake.listen(t.space, "burst", () => {
      heard += 1;
      return Promise.resolve(true);
    });
    for (let i = 0; i < 60; i += 1)
      await t.engine.intake.receive(t.space, inbound("x", { channelId: "burst" }));
    await sub.dispose();
    expect(heard).toBe(40);
  });
});

describe.skipIf(!reachable)("channel intake: who answers", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  let configured: string | null = null;
  const slack = fakeChannel("slack");
  slack.channel.answeringAgent = () => configured;
  let n = 0;

  const dm = (over: Partial<InboundMessage> = {}): InboundMessage => ({
    channelId: "slack",
    externalId: `w-${(n += 1)}`,
    conversationKey: `D9:${n}`,
    place: { id: "D9", kind: "dm" },
    sender: { externalId: "U1", isOwner: true },
    text: `hello ${n}`,
    isThreadReply: false,
    receivedAt: new Date().toISOString(),
    ...over,
  });
  const boundAgent = async (key: string) => {
    const b = await getChannelBinding(t.space, "slack", key);
    const s = b ? await getSession(t.space, b.sessionId) : null;
    const threadId = s?.threadId;
    const th = threadId ? await getThread(t.space, threadId) : null;
    return th?.agentId;
  };
  const send = async (msg: InboundMessage) => {
    fake.script(fakeScripts.reply("ok"));
    await t.engine.intake.receive(t.space, msg);
    await until(() => t.engine.runs.activeRunIds().length === 0, "runs to end");
    await t.engine.idle();
    return boundAgent(msg.conversationKey);
  };

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      channels: [slack.channel],
      config: { intakePerMinute: 40 },
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("falls back to the main agent over list order, then follows the channel's setting", async () => {
    // Juno sorts first by name; Polvo is the main agent (`can_lead`, as setup makes it).
    const juno = await t.agent({ name: "Juno" });
    const polvo = await t.agent({ name: "Polvo", canLead: true });
    const hidden = await t.agent({ name: "Aaa", directChat: false });

    expect(await send(dm({ place: { id: "D1", kind: "dm" } }))).toBe(polvo.id);

    // The space default wins over the main agent.
    await updateSpaceSettings(t.space, { defaultAgentId: juno.id });
    expect(await send(dm({ place: { id: "D2", kind: "dm" } }))).toBe(juno.id);

    // The channel's answering agent wins over both, for a top-level DM and a new thread.
    configured = polvo.id;
    const before = dm({ place: { id: "D3", kind: "dm" } });
    expect(await send(before)).toBe(polvo.id);
    expect(await send(dm({ place: { id: "C1", kind: "channel" } }))).toBe(polvo.id);

    // Changing the setting routes a new DM's chat; a DM that has its chat keeps it and its agent.
    await updateSpaceSettings(t.space, { defaultAgentId: null });
    configured = juno.id;
    expect(await send(dm({ place: { id: "D4", kind: "dm" } }))).toBe(juno.id);
    expect(await send(dm({ place: { id: "D3", kind: "dm" } }))).toBe(polvo.id);
    expect(await boundAgent(before.conversationKey)).toBe(polvo.id);

    // An id that is gone or has no direct chat is ignored.
    configured = hidden.id;
    expect(await send(dm({ place: { id: "D5", kind: "dm" } }))).toBe(polvo.id);
    configured = "00000000-0000-4000-8000-000000000000";
    expect(await send(dm({ place: { id: "D6", kind: "dm" } }))).toBe(polvo.id);
  });

  it("with no answering agent set, goes to the main agent, also when an older agent can lead", async () => {
    configured = null;
    // Polvo (made above) is older and can lead; the stored main agent still wins.
    const main = await t.agent({ name: "Zed" });
    await updateSpaceSettings(t.space, { defaultAgentId: main.id });
    expect(await send(dm({ place: { id: "D7", kind: "dm" } }))).toBe(main.id);
    // A main agent that is gone falls back to the oldest agent that can lead.
    await deleteAgent(t.space, main.id);
    const polvo = (await listAgents(t.space)).find((a) => a.name === "Polvo")!;
    expect(await send(dm({ place: { id: "D8", kind: "dm" } }))).toBe(polvo.id);
  });

  it("a stored main agent with direct chat turned off falls back to the oldest agent that can lead", async () => {
    configured = null;
    // Juno (made above) sorts first by name: the fallback is the oldest lead, not the list order.
    const main = await t.agent({ name: "Yara" });
    await updateSpaceSettings(t.space, { defaultAgentId: main.id });
    expect(await send(dm({ place: { id: "D9", kind: "dm" } }))).toBe(main.id);
    await updateAgent(t.space, main.id, { directChat: false });
    const polvo = (await listAgents(t.space)).find((a) => a.name === "Polvo")!;
    expect(await send(dm({ place: { id: "D10", kind: "dm" } }))).toBe(polvo.id);
  });

  // #102: the chat a conversation talks to belongs to an agent that was deleted since.
  it("a message for a deleted agent's chat starts a new chat with the default agent; the old one stays as it was", async () => {
    const gone = await t.agent({ name: "Gone" });
    const kai = await t.agent({ name: "Kai" });
    configured = gone.id;
    await updateSpaceSettings(t.space, { defaultAgentId: null });
    const top = { id: "D11", kind: "dm" } as const;
    const room = { id: "C11", kind: "channel" } as const;
    expect(await send(dm({ place: top }))).toBe(gone.id);
    expect(await send(dm({ place: room, conversationKey: "C11:1" }))).toBe(gone.id);
    const oldDm = (await getThreadByOriginKey(t.space, "slack:dm:D11"))!;
    const oldRoom = (await getThreadByOriginKey(t.space, "slack:C11:1"))!;
    const historyOf = async (threadId: string) => {
      const out: string[] = [];
      for (const s of await listThreadSegments(t.space, threadId))
        for (const m of await listSessionMessages(t.space, s.id))
          out.push(`${m.authorKind}:${m.text}`);
      return out;
    };
    const oldHistory = [await historyOf(oldDm.id), await historyOf(oldRoom.id)];
    expect(oldHistory[0]).not.toHaveLength(0);

    // What the API's delete does: the agent is soft-deleted and its chats archived.
    await deleteAgent(t.space, gone.id);
    await archiveAgentThreads(t.space, gone.id);
    await updateSpaceSettings(t.space, { defaultAgentId: kai.id });

    // The channel still names the deleted agent: it is skipped like any agent that is gone.
    expect(await send(dm({ place: top }))).toBe(kai.id);
    expect(await send(dm({ place: room, conversationKey: "C11:1", isThreadReply: true }))).toBe(
      kai.id,
    );
    const newDm = (await getThreadByOriginKey(t.space, "slack:dm:D11"))!;
    const newRoom = (await getThreadByOriginKey(t.space, "slack:C11:1"))!;
    expect(newDm).toMatchObject({ agentId: kai.id, origin: "channel" });
    expect(newRoom).toMatchObject({ agentId: kai.id, origin: "channel" });
    expect([newDm.id, newRoom.id]).not.toContain(oldDm.id);
    expect([newDm.id, newRoom.id]).not.toContain(oldRoom.id);

    // The old chats keep their agent, their history and stay archived (the "Agent deleted" row).
    for (const [i, old] of [oldDm, oldRoom].entries()) {
      const now = (await getThread(t.space, old.id))!;
      expect(now).toMatchObject({ agentId: gone.id, origin: "channel" });
      expect(now.archivedAt).not.toBeNull();
      expect(await historyOf(old.id)).toEqual(oldHistory[i]);
    }

    // The next message stays in the new chat.
    expect(await send(dm({ place: top }))).toBe(kai.id);
    expect((await getThreadByOriginKey(t.space, "slack:dm:D11"))!.id).toBe(newDm.id);
    expect(await listAgentThreads(t.space, kai.id)).toHaveLength(2);
  });

  it("with no live agent to take over, a deleted agent's chat is left alone and the channel is told", async () => {
    // A space of its own would need a fresh engine; here every other agent loses direct chat.
    const others = await listAgents(t.space, { directChatOnly: true });
    const solo = await t.agent({ name: "Solo" });
    configured = solo.id;
    expect(await send(dm({ place: { id: "D12", kind: "dm" } }))).toBe(solo.id);
    const old = (await getThreadByOriginKey(t.space, "slack:dm:D12"))!;
    await deleteAgent(t.space, solo.id);
    await archiveAgentThreads(t.space, solo.id);
    for (const a of others) await updateAgent(t.space, a.id, { directChat: false });
    try {
      const runsBefore = fake.calls.length;
      await t.engine.intake.receive(t.space, dm({ place: { id: "D12", kind: "dm" } }));
      await t.engine.idle();
      expect(fake.calls.length).toBe(runsBefore);
      expect(slack.sent.at(-1)?.text).toBe("No agent is set up to answer here yet.");
      expect((await getThreadByOriginKey(t.space, "slack:dm:D12"))?.id).toBe(old.id);
      expect((await getThread(t.space, old.id))?.archivedAt).not.toBeNull();
    } finally {
      for (const a of others) await updateAgent(t.space, a.id, { directChat: true });
    }
  });
});

// An instance whose chats were not carried over (the settings move left `threads` and
// `channel_bindings` empty): the first Slack message makes the chat it talks to, and the next one
// finds it. No main chat is needed, and none is made.
describe.skipIf(!reachable)("channel intake: no chats yet", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  let agent: Agent;
  const slack = fakeChannel("slack");
  let n = 0;

  const msg = (over: Partial<InboundMessage> = {}): InboundMessage => ({
    channelId: "slack",
    externalId: `e-${(n += 1)}`,
    conversationKey: `D7:${n}`,
    place: { id: "D7", kind: "dm" },
    sender: { externalId: "U1", isOwner: true },
    text: `hello ${n}`,
    isThreadReply: false,
    receivedAt: new Date().toISOString(),
    ...over,
  });
  const send = async (m: InboundMessage, answer: string) => {
    fake.script(fakeScripts.reply(answer));
    await t.engine.intake.receive(t.space, m);
    await until(() => t.engine.runs.activeRunIds().length === 0, "runs to end");
    await t.engine.idle();
    await until(() => slack.sent.some((s) => s.text.includes(answer)), `the reply "${answer}"`);
  };
  const boundThread = async (key: string) => {
    const b = await getChannelBinding(t.space, "slack", key);
    return b ? (await getSession(t.space, b.sessionId))?.threadId : null;
  };

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      channels: [slack.channel],
      config: { intakePerMinute: 40 },
    });
    agent = await t.agent({ name: "Polvo", canLead: true });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("the first direct message makes its chat, the second reuses it", async () => {
    expect(await listAgentThreads(t.space, agent.id)).toHaveLength(0);
    const first = msg();
    expect(await getChannelBinding(t.space, "slack", first.conversationKey)).toBeNull();

    await send(first, "first answer");
    const chat = await getThreadByOriginKey(t.space, "slack:dm:D7");
    expect(chat).toMatchObject({ agentId: agent.id, origin: "channel", isDefault: false });
    expect(await boundThread(first.conversationKey)).toBe(chat!.id);
    expect(slack.sent.at(-1)).toEqual({ placeId: "D7", text: expect.stringContaining("first answer") as unknown });

    const second = msg();
    await send(second, "second answer");
    expect(await boundThread(second.conversationKey)).toBe(chat!.id);
    expect((await listAgentThreads(t.space, agent.id)).map((x) => x.id)).toEqual([chat!.id]);
    expect(await getDefaultThread(t.space, agent.id)).toBeNull();
  });

  it("the first mention in a channel makes that Slack thread's chat, and a reply stays in it", async () => {
    const mention = msg({ conversationKey: "C7:100", place: { id: "C7", kind: "channel" } });
    await send(mention, "channel answer");
    const chat = await getThreadByOriginKey(t.space, "slack:C7:100");
    expect(chat).toMatchObject({ agentId: agent.id, origin: "channel" });
    expect(slack.sent.at(-1)).toMatchObject({ placeId: "C7", conversationKey: "C7:100" });

    await send(
      msg({ conversationKey: "C7:100", place: { id: "C7", kind: "channel" }, isThreadReply: true }),
      "reply answer",
    );
    expect(await boundThread("C7:100")).toBe(chat!.id);
    expect(await listAgentThreads(t.space, agent.id)).toHaveLength(2);
  });
});
