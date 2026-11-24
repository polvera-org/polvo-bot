import { ts } from "../codec.js";
import type { Db } from "../db.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import { at, insertValues, strN } from "./sql-write.js";
import type { Raw } from "./sql-write.js";
import { one } from "./util.js";

export interface ChannelBinding {
  channelId: string;
  conversationKey: string;
  sessionId: string;
  placeId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const toBinding = (r: Raw): ChannelBinding => ({
  channelId: r.channel_id as string,
  conversationKey: r.conversation_key as string,
  sessionId: r.session_id as string,
  placeId: strN(r.place_id),
  createdAt: at(r.created_at),
  updatedAt: at(r.updated_at),
});

/** The session a channel conversation (a Slack thread) is bound to. */
async function getChannelBindingImpl(
  db: Db,
  channelId: string,
  conversationKey: string,
): Promise<ChannelBinding | null> {
  const row = await db.one(
    sql`SELECT * FROM channel_bindings
        WHERE channel_id = ${channelId} AND conversation_key = ${conversationKey}`,
  );
  return row ? toBinding(row) : null;
}

/**
 * Binds (or re-binds) a channel conversation to a session. `placeId` (where replies go, e.g. a
 * Slack channel id) is stored when given; omitted, a re-bind keeps the one already stored.
 */
async function bindChannelImpl(
  db: Db,
  b: { channelId: string; conversationKey: string; sessionId: string; placeId?: string | null },
): Promise<ChannelBinding> {
  const t = ts.enc(new Date(), db.kind);
  const values = insertValues({
    channel_id: b.channelId,
    conversation_key: b.conversationKey,
    session_id: b.sessionId,
    place_id: b.placeId ?? null,
    created_at: t,
    updated_at: t,
  });
  const place = b.placeId !== undefined ? sql`, place_id = excluded.place_id` : sql``;
  return toBinding(
    one(
      await db.all(
        sql`INSERT INTO channel_bindings ${values}
            ON CONFLICT (channel_id, conversation_key) DO UPDATE SET
              session_id = excluded.session_id${place}, updated_at = excluded.updated_at
            RETURNING *`,
      ),
      "upsert channel_bindings",
    ),
  );
}

/** Records where replies to a bound conversation go. Null when the conversation is not bound. */
async function setChannelPlaceImpl(
  db: Db,
  channelId: string,
  conversationKey: string,
  placeId: string,
): Promise<ChannelBinding | null> {
  const row = await db.one(
    sql`UPDATE channel_bindings SET place_id = ${placeId}, updated_at = ${ts.enc(new Date(), db.kind)}
        WHERE channel_id = ${channelId} AND conversation_key = ${conversationKey} RETURNING *`,
  );
  return row ? toBinding(row) : null;
}

/** SLK-5 dedup: true the first time an inbound message is seen, false on every repeat. */
async function claimInboundImpl(db: Db, channelId: string, externalId: string): Promise<boolean> {
  const values = insertValues({
    channel_id: channelId,
    external_id: externalId,
    created_at: ts.enc(new Date(), db.kind),
  });
  const { changes } = await db.run(sql`INSERT INTO channel_inbound ${values} ON CONFLICT DO NOTHING`);
  return changes > 0;
}

export const getChannelBinding = spaceFn(getChannelBindingImpl);
export const bindChannel = spaceFn(bindChannelImpl);
export const setChannelPlace = spaceFn(setChannelPlaceImpl);
export const claimInbound = spaceFn(claimInboundImpl);
