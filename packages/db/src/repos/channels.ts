import { and, eq } from "drizzle-orm";

import type { TenantDb } from "../pool.js";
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

/** Binds (or re-binds) a channel conversation to a session. */
export async function bindChannel(
  db: TenantDb,
  b: { channelId: string; conversationKey: string; sessionId: string },
): Promise<ChannelBinding> {
  return one(
    await db
      .insert(channelBindings)
      .values(b)
      .onConflictDoUpdate({
        target: [channelBindings.channelId, channelBindings.conversationKey],
        set: { sessionId: b.sessionId, updatedAt: new Date() },
      })
      .returning(),
    "upsert channel_bindings",
  );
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
