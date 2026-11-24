import { and, eq } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { channelBindings, channelInbound } from "../schema/tenant.js";
import { one } from "./util.js";

export type ChannelBinding = typeof channelBindings.$inferSelect;

/** The session a channel conversation (a Slack thread) is bound to. */
export async function getChannelBinding(
  db: TenantDb,
  channelId: string,
  conversationKey: string,
): Promise<ChannelBinding | null> {
  const [row] = await db
    .select()
    .from(channelBindings)
    .where(
      and(
        eq(channelBindings.channelId, channelId),
        eq(channelBindings.conversationKey, conversationKey),
      ),
    );
  return row ?? null;
}

/**
 * Binds (or re-binds) a channel conversation to a session. `placeId` (where replies go, e.g. a
 * Slack channel id) is stored when given; omitted, a re-bind keeps the one already stored.
 */
export async function bindChannel(
  db: TenantDb,
  b: { channelId: string; conversationKey: string; sessionId: string; placeId?: string | null },
): Promise<ChannelBinding> {
  return one(
    await db
      .insert(channelBindings)
      .values({ ...b, placeId: b.placeId ?? null })
      .onConflictDoUpdate({
        target: [channelBindings.channelId, channelBindings.conversationKey],
        set: {
          sessionId: b.sessionId,
          ...(b.placeId !== undefined ? { placeId: b.placeId } : {}),
          updatedAt: new Date(),
        },
      })
      .returning(),
    "upsert channel_bindings",
  );
}

/** Records where replies to a bound conversation go. Null when the conversation is not bound. */
export async function setChannelPlace(
  db: TenantDb,
  channelId: string,
  conversationKey: string,
  placeId: string,
): Promise<ChannelBinding | null> {
  const [row] = await db
    .update(channelBindings)
    .set({ placeId, updatedAt: new Date() })
    .where(
      and(
        eq(channelBindings.channelId, channelId),
        eq(channelBindings.conversationKey, conversationKey),
      ),
    )
    .returning();
  return row ?? null;
}

/** SLK-5 dedup: true the first time an inbound message is seen, false on every repeat. */
export async function claimInbound(
  db: TenantDb,
  channelId: string,
  externalId: string,
): Promise<boolean> {
  const rows = await db
    .insert(channelInbound)
    .values({ channelId, externalId })
    .onConflictDoNothing()
    .returning({ id: channelInbound.externalId });
  return rows.length > 0;
}
