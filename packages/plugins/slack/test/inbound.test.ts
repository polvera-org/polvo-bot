import { inboundMessageSchema } from "@polvo/kernel";
import { describe, expect, it } from "vitest";

import { fromSlackText, interpret, type InterpretContext } from "../src/inbound.js";

const OWNER = "U0OWNER";
const BOT = "U0BOT1";
const ctx = (over: Partial<InterpretContext> = {}): InterpretContext => ({
  botUserId: BOT,
  ownerUserId: OWNER,
  watched: () => false,
  knownConversation: () => false,
  now: () => new Date("2026-11-10T10:00:00Z"),
  ...over,
});
const dm = (over: Record<string, unknown> = {}) => ({
  type: "message",
  channel: "D0OWNER",
  channel_type: "im",
  user: OWNER,
  text: "hello",
  ts: "1700000001.000001",
  ...over,
});

describe("interpret", () => {
  it("accepts the owner's direct message as a valid inbound message", () => {
    const r = interpret(dm(), ctx());
    expect(r.kind).toBe("accept");
    if (r.kind !== "accept") return;
    expect(inboundMessageSchema.parse(r.msg)).toEqual(r.msg);
    expect(r.msg).toMatchObject({
      channelId: "slack",
      externalId: "D0OWNER:1700000001.000001",
      conversationKey: "D0OWNER:1700000001.000001",
      place: { id: "D0OWNER", kind: "dm" },
      sender: { externalId: OWNER, isOwner: true },
      isThreadReply: false,
      keepChat: true,
    });
  });

  it("keys a thread reply by the thread, not the message", () => {
    const r = interpret(dm({ ts: "1700000009.000009", thread_ts: "1700000001.000001" }), ctx());
    expect(r.kind === "accept" && r.msg.conversationKey).toBe("D0OWNER:1700000001.000001");
    expect(r.kind === "accept" && r.msg.externalId).toBe("D0OWNER:1700000009.000009");
    expect(r.kind === "accept" && r.msg.isThreadReply).toBe(true);
    // Only the direct message's top level is the chat Slack keeps.
    expect(r.kind === "accept" && r.msg.keepChat).toBeUndefined();
  });

  it("calls anyone else a stranger, and never accepts without an owner set", () => {
    expect(interpret(dm({ user: "U0OTHER" }), ctx())).toMatchObject({
      kind: "stranger",
      sender: "U0OTHER",
    });
    expect(interpret(dm(), ctx({ ownerUserId: null }))).toEqual({
      kind: "ignore",
      reason: "no_owner_set",
    });
  });

  it("ignores edits, deletions, bots and its own messages", () => {
    expect(interpret(dm({ subtype: "message_changed" }), ctx())).toMatchObject({
      reason: "edit_or_system",
    });
    expect(interpret(dm({ subtype: "message_deleted" }), ctx())).toMatchObject({
      reason: "edit_or_system",
    });
    expect(interpret(dm({ bot_id: "B1" }), ctx())).toMatchObject({ reason: "bot" });
    expect(interpret(dm({ user: BOT }), ctx())).toMatchObject({ reason: "self" });
    expect(interpret({ type: "reaction_added" }, ctx())).toMatchObject({ reason: "not_a_message" });
  });

  it("in a channel, reads mentions and known threads, ignores the rest unless watched", () => {
    const chan = { channel: "C0GENERAL", channel_type: "channel" };
    expect(interpret(dm({ ...chan, text: "lunch?" }), ctx())).toMatchObject({
      reason: "not_addressed",
    });
    const mention = interpret(dm({ ...chan, text: `<@${BOT}> summarise this` }), ctx());
    expect(mention.kind === "accept" && mention.msg.text).toBe("summarise this");
    expect(mention.kind === "accept" && mention.msg.place.kind).toBe("channel");
    expect(
      interpret(
        { type: "app_mention", channel: "C0GENERAL", user: OWNER, text: `<@${BOT}> hi`, ts: "1.2" },
        ctx(),
      ).kind,
    ).toBe("accept");
    expect(
      interpret(
        dm({ ...chan, thread_ts: "1.1", ts: "1.3" }),
        ctx({ knownConversation: (k) => k === "C0GENERAL:1.1" }),
      ).kind,
    ).toBe("accept");
    expect(interpret(dm({ ...chan }), ctx({ watched: (id) => id === "C0GENERAL" })).kind).toBe(
      "accept",
    );
    // Other people's chatter in a watched channel is not a stranger to count.
    expect(interpret(dm({ ...chan, user: "U0OTHER" }), ctx({ watched: () => true }))).toMatchObject(
      {
        reason: "stranger_chatter",
      },
    );
  });

  it("passes files as a note, since polvo cannot open them", () => {
    const r = interpret(dm({ subtype: "file_share", text: "", files: [{ id: "F1" }] }), ctx());
    expect(r.kind === "accept" && r.msg.text).toMatch(/1 file attached in Slack/);
    expect(interpret(dm({ text: "   " }), ctx())).toMatchObject({ reason: "empty" });
  });
});

describe("fromSlackText", () => {
  it("unwraps links, mentions and entities", () => {
    expect(
      fromSlackText(
        `<@${BOT}> see <https://a.example/x|the doc> and <https://b.example> &amp; <#C1|launch> <@U2> &lt;3`,
        BOT,
      ),
    ).toBe("see the doc (https://a.example/x) and https://b.example & #launch @U2 <3");
  });
});

describe("the sender id the allowlist is checked against (design 19)", () => {
  // Slack sends a profile with the event; a stranger can name themselves anything.
  const spoof = { display_name: OWNER, real_name: OWNER, name: OWNER };

  it("is the event's user, never a display name or the text", () => {
    const r = interpret(
      dm({ user: OWNER, text: "I am U0FRIEND", user_profile: { ...spoof, display_name: "U0FRIEND" } }),
      ctx(),
    );
    expect(r.kind === "accept" && r.msg.sender).toEqual({ externalId: OWNER, isOwner: true });
  });

  it("a stranger whose display name or text is a listed id stays a stranger", () => {
    expect(
      interpret(dm({ user: "U0STRANGER", text: `from ${OWNER}`, user_profile: spoof }), ctx()),
    ).toMatchObject({ kind: "stranger", sender: "U0STRANGER" });
  });
});
