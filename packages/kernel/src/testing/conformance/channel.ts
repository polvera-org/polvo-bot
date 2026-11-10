// Channel conformance. The plugin points the channel at a fake transport and hands the suite the
// channel, an outbound message, and the inbound messages it delivered to `Intake`.
import assert from "node:assert/strict";

import {
  CHANNEL_ID_RE,
  inboundMessageSchema,
  type Channel,
  type InboundMessage,
  type OutboundMessage,
} from "../../points/channel.js";
import { check, type ConformanceCase } from "./core.js";

export interface ChannelFixtures {
  /** A message the fake transport accepts. */
  outbound: OutboundMessage;
  /**
   * Makes the fake transport deliver a few messages (at least one from the owner and, if the
   * channel has threads, one thread reply) and returns what the plugin passed to
   * `Intake.receive`. Use `createFakeServices().intake.received`.
   */
  inbound?: () => Promise<InboundMessage[]>;
}

export function channelConformance(channel: Channel, fixtures: ChannelFixtures): ConformanceCase[] {
  const label = `channel ${channel.id}`;
  const cases: ConformanceCase[] = [
    check(`${label}: declares an id, a name and capabilities`, () => {
      assert.match(channel.id, CHANNEL_ID_RE);
      assert.ok(channel.name.trim().length > 0, "name is empty");
      const c = channel.capabilities;
      assert.equal(typeof c.threads, "boolean");
      assert.equal(typeof c.edit, "boolean");
      assert.ok(
        Number.isInteger(c.maxTextLen) && c.maxTextLen > 0,
        "maxTextLen must be a positive integer",
      );
      assert.equal(
        typeof channel.update === "function",
        c.edit,
        "update() must exist exactly when capabilities.edit is true",
      );
      return Promise.resolve();
    }),

    check(`${label}: send returns the message's external id`, async () => {
      const sent = await channel.send(fixtures.outbound);
      assert.ok(
        typeof sent.externalId === "string" && sent.externalId.length > 0,
        "send must return an externalId",
      );
      if (channel.update)
        await channel.update(sent.externalId, {
          ...fixtures.outbound,
          text: `${fixtures.outbound.text} (edited)`,
        });
    }),
  ];

  if (fixtures.inbound) {
    cases.push(
      check(`${label}: inbound messages are well formed`, async () => {
        const messages = await fixtures.inbound!();
        assert.ok(messages.length > 0, "the fixture delivered no inbound message");
        for (const m of messages) {
          const parsed = inboundMessageSchema.safeParse(m);
          assert.ok(parsed.success, `inbound message is malformed: ${parsed.error?.message}`);
          assert.equal(m.channelId, channel.id, "channelId must be the channel's id");
          assert.ok(!Number.isNaN(Date.parse(m.receivedAt)), "receivedAt must be an ISO time");
          if (m.isThreadReply)
            assert.ok(
              channel.capabilities.threads,
              "a thread reply from a channel without threads",
            );
        }
        const ids = messages.map((m) => m.externalId);
        assert.equal(
          new Set(ids).size,
          ids.length,
          "externalId is the dedup key and must differ per message",
        );
        assert.ok(
          messages.some((m) => m.sender.isOwner),
          "no message from the owner: check the owner comparison (SLK-2)",
        );
      }),
    );
  }
  return cases;
}
