import { and, asc, eq, inArray, sql } from "drizzle-orm";

import type { LandlordDb } from "../pg/pool.js";
import { pushPrefs, pushSubscriptions } from "../schema/landlord.js";
import { defined, one } from "./util.js";

/**
 * Web Push: each user's browser subscriptions and what may notify them (landlord, step
 * `web-push`). The endpoint and keys are read only by the sender; routes map rows to DTOs that
 * leave them out.
 */

export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;

export interface PushPrefs {
  approvals: boolean;
  runs: boolean;
}

/** Everything on until the user says otherwise. */
export const DEFAULT_PUSH_PREFS: Readonly<PushPrefs> = Object.freeze({ approvals: true, runs: true });

/**
 * Saves a browser's subscription. The endpoint is unique: subscribing again from the same browser
 * refreshes its keys and label instead of adding a second row.
 */
export async function upsertPushSubscription(
  db: LandlordDb,
  input: { userId: string; endpoint: string; p256dh: string; auth: string; label: string },
): Promise<PushSubscriptionRow> {
  const rows = await db
    .insert(pushSubscriptions)
    .values(input)
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        userId: input.userId,
        p256dh: input.p256dh,
        auth: input.auth,
        label: input.label,
        updatedAt: sql`now()`,
      },
    })
    .returning();
  return one(rows, "upsertPushSubscription");
}

/** A user's devices, oldest first. */
export function listPushSubscriptions(db: LandlordDb, userId: string): Promise<PushSubscriptionRow[]> {
  return db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .orderBy(asc(pushSubscriptions.createdAt), asc(pushSubscriptions.id));
}

/** Removes one of the user's devices. False when it was not theirs or not there. */
export async function deletePushSubscription(
  db: LandlordDb,
  userId: string,
  id: string,
): Promise<boolean> {
  const rows = await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.id, id)))
    .returning({ id: pushSubscriptions.id });
  return rows.length > 0;
}

/** Removes the user's subscription with this endpoint (the browser unsubscribed or replaced it). */
export async function deletePushSubscriptionByEndpoint(
  db: LandlordDb,
  userId: string,
  endpoint: string,
): Promise<boolean> {
  const rows = await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)))
    .returning({ id: pushSubscriptions.id });
  return rows.length > 0;
}

/** The push service answered 404 or 410: the subscription is gone for good. */
export async function removeGonePushSubscriptions(db: LandlordDb, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const rows = await db
    .delete(pushSubscriptions)
    .where(inArray(pushSubscriptions.id, ids))
    .returning({ id: pushSubscriptions.id });
  return rows.length;
}

export async function markPushSent(db: LandlordDb, ids: string[], at = new Date()): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(pushSubscriptions)
    .set({ lastSentAt: at })
    .where(inArray(pushSubscriptions.id, ids));
}

export async function getPushPrefs(db: LandlordDb, userId: string): Promise<PushPrefs> {
  const [row] = await db.select().from(pushPrefs).where(eq(pushPrefs.userId, userId));
  return row ? { approvals: row.approvals, runs: row.runs } : { ...DEFAULT_PUSH_PREFS };
}

/** Saves the switches the patch names (undefined is left alone) and returns all of them. */
export async function setPushPrefs(
  db: LandlordDb,
  userId: string,
  patch: Partial<PushPrefs>,
): Promise<PushPrefs> {
  const set = defined(patch);
  const rows = await db
    .insert(pushPrefs)
    .values({ userId, ...DEFAULT_PUSH_PREFS, ...set })
    .onConflictDoUpdate({ target: pushPrefs.userId, set: { ...set, updatedAt: sql`now()` } })
    .returning();
  const row = one(rows, "setPushPrefs");
  return { approvals: row.approvals, runs: row.runs };
}
