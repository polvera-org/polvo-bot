import { randomUUID } from "node:crypto";

import { bool, nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import { landlordFn } from "../scope.js";
import { sql } from "../sql.js";
import { defined, one } from "./util.js";

/**
 * Web Push: each user's browser subscriptions and what may notify them (landlord, step
 * `web-push`). The endpoint and keys are read only by the sender; routes map rows to DTOs that
 * leave them out.
 */

export interface PushSubscriptionRow {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  lastSentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PushPrefs {
  approvals: boolean;
  runs: boolean;
}

/** Everything on until the user says otherwise. */
export const DEFAULT_PUSH_PREFS: Readonly<PushPrefs> = Object.freeze({ approvals: true, runs: true });

const COLS = sql`id, user_id, endpoint, p256dh, auth, label, last_sent_at, created_at, updated_at`;
const optTs = nullable(ts);
const toRow = (r: Record<string, unknown>, db: Db): PushSubscriptionRow => ({
  id: r.id as string,
  userId: r.user_id as string,
  endpoint: r.endpoint as string,
  p256dh: r.p256dh as string,
  auth: r.auth as string,
  label: r.label as string,
  lastSentAt: optTs.dec(r.last_sent_at, db.kind),
  createdAt: ts.dec(r.created_at, db.kind),
  updatedAt: ts.dec(r.updated_at, db.kind),
});

/**
 * Saves a browser's subscription. The endpoint is unique: subscribing again from the same browser
 * refreshes its keys and label instead of adding a second row.
 */
export const upsertPushSubscription = landlordFn(
  async (
    db: Db,
    input: { userId: string; endpoint: string; p256dh: string; auth: string; label: string },
  ): Promise<PushSubscriptionRow> => {
    const now = ts.enc(new Date(), db.kind);
    const row = one(
      await db.all(sql`
        INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, label, created_at, updated_at)
        VALUES (${randomUUID()}, ${input.userId}, ${input.endpoint}, ${input.p256dh}, ${input.auth},
          ${input.label}, ${now}, ${now})
        ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh,
          auth = excluded.auth, label = excluded.label, updated_at = excluded.updated_at
        RETURNING ${COLS}`),
      "upsertPushSubscription",
    );
    return toRow(row, db);
  },
);

/** A user's devices, oldest first. */
export const listPushSubscriptions = landlordFn(
  async (db: Db, userId: string): Promise<PushSubscriptionRow[]> => {
    const rows = await db.all(sql`
      SELECT ${COLS} FROM push_subscriptions WHERE user_id = ${userId} ORDER BY created_at, id`);
    return rows.map((r) => toRow(r, db));
  },
);

/** Removes one of the user's devices. False when it was not theirs or not there. */
export const deletePushSubscription = landlordFn(
  async (db: Db, userId: string, id: string): Promise<boolean> => {
    const { changes } = await db.run(
      sql`DELETE FROM push_subscriptions WHERE user_id = ${userId} AND id = ${id}`,
    );
    return changes > 0;
  },
);

/** Removes the user's subscription with this endpoint (the browser unsubscribed or replaced it). */
export const deletePushSubscriptionByEndpoint = landlordFn(
  async (db: Db, userId: string, endpoint: string): Promise<boolean> => {
    const { changes } = await db.run(
      sql`DELETE FROM push_subscriptions WHERE user_id = ${userId} AND endpoint = ${endpoint}`,
    );
    return changes > 0;
  },
);

/** The push service answered 404 or 410: the subscription is gone for good. */
export const removeGonePushSubscriptions = landlordFn(
  async (db: Db, ids: string[]): Promise<number> => {
    if (ids.length === 0) return 0;
    const { changes } = await db.run(sql`DELETE FROM push_subscriptions WHERE id IN ${sql.in(ids)}`);
    return changes;
  },
);

export const markPushSent = landlordFn(
  async (db: Db, ids: string[], at: Date = new Date()): Promise<void> => {
    if (ids.length === 0) return;
    await db.run(
      sql`UPDATE push_subscriptions SET last_sent_at = ${ts.enc(at, db.kind)} WHERE id IN ${sql.in(ids)}`,
    );
  },
);

export const getPushPrefs = landlordFn(async (db: Db, userId: string): Promise<PushPrefs> => {
  const row = await db.one(sql`SELECT approvals, runs FROM push_prefs WHERE user_id = ${userId}`);
  return row
    ? { approvals: bool.dec(row.approvals, db.kind), runs: bool.dec(row.runs, db.kind) }
    : { ...DEFAULT_PUSH_PREFS };
});

const PREF_COLUMNS = ["approvals", "runs"] as const;

/** Saves the switches the patch names (undefined is left alone) and returns all of them. */
export const setPushPrefs = landlordFn(
  async (db: Db, userId: string, patch: Partial<PushPrefs>): Promise<PushPrefs> => {
    const set = defined(patch);
    const next = { ...DEFAULT_PUSH_PREFS, ...set };
    const now = ts.enc(new Date(), db.kind);
    const sets = PREF_COLUMNS.filter((k) => k in set).map((k) => sql`${sql.id(k)} = excluded.${sql.id(k)}`);
    sets.push(sql`updated_at = excluded.updated_at`);
    const row = one(
      await db.all(sql`
        INSERT INTO push_prefs (user_id, approvals, runs, created_at, updated_at)
        VALUES (${userId}, ${bool.enc(next.approvals, db.kind)}, ${bool.enc(next.runs, db.kind)}, ${now}, ${now})
        ON CONFLICT (user_id) DO UPDATE SET ${sql.join(sets)}
        RETURNING approvals, runs`),
      "setPushPrefs",
    );
    return { approvals: bool.dec(row.approvals, db.kind), runs: bool.dec(row.runs, db.kind) };
  },
);
