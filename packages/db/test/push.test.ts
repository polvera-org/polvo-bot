// Web Push repositories (landlord 0001): one row per browser endpoint, scoped to its user; the
// switches default to on; both go with the user.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deletePushSubscription,
  deletePushSubscriptionByEndpoint,
  getPushPrefs,
  listPushSubscriptions,
  markPushSent,
  removeGonePushSubscriptions,
  setPushPrefs,
  upsertPushSubscription,
  withLandlordDb,
} from "../src/index.js";
import { user } from "../src/schema/landlord.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const sub = (userId: string, n: number) => ({
  userId,
  endpoint: `https://fcm.googleapis.com/fcm/send/test-${userId}-${n}`,
  p256dh: `key${n}`,
  auth: `auth${n}`,
  label: `Device ${n}`,
});

describe.skipIf(!reachable)("push repositories", () => {
  let t: TestSpaces;
  let a: string;
  let b: string;
  beforeAll(async () => {
    t = await openTestDb();
    a = (await t.space("pa")).space.ownerUserId;
    b = (await t.space("pb")).space.ownerUserId;
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("an endpoint is one row: subscribing again refreshes it", async () => {
    const first = await withLandlordDb((db) => upsertPushSubscription(db, sub(a, 1)));
    const again = await withLandlordDb((db) =>
      upsertPushSubscription(db, { ...sub(a, 1), p256dh: "fresh", label: "Renamed" }),
    );
    expect(again.id).toBe(first.id);
    expect(again.p256dh).toBe("fresh");
    expect(again.label).toBe("Renamed");
    await withLandlordDb((db) => upsertPushSubscription(db, sub(a, 2)));
    const list = await withLandlordDb((db) => listPushSubscriptions(db, a));
    expect(list.map((r) => r.label)).toEqual(["Renamed", "Device 2"]);
  });

  it("a user removes only their own devices", async () => {
    const theirs = await withLandlordDb((db) => upsertPushSubscription(db, sub(b, 1)));
    expect(await withLandlordDb((db) => deletePushSubscription(db, a, theirs.id))).toBe(false);
    expect(await withLandlordDb((db) => deletePushSubscription(db, b, theirs.id))).toBe(true);
    expect(await withLandlordDb((db) => listPushSubscriptions(db, b))).toEqual([]);
  });

  it("by endpoint, gone cleanup and the sent stamp", async () => {
    const s3 = await withLandlordDb((db) => upsertPushSubscription(db, sub(a, 3)));
    expect(
      await withLandlordDb((db) => deletePushSubscriptionByEndpoint(db, b, sub(a, 3).endpoint)),
    ).toBe(false);
    await withLandlordDb((db) => markPushSent(db, [s3.id], new Date("2026-11-10T10:00:00Z")));
    const row = (await withLandlordDb((db) => listPushSubscriptions(db, a))).find((r) => r.id === s3.id);
    expect(row?.lastSentAt?.toISOString()).toBe("2026-11-10T10:00:00.000Z");
    expect(await withLandlordDb((db) => removeGonePushSubscriptions(db, [s3.id]))).toBe(1);
    expect(await withLandlordDb((db) => removeGonePushSubscriptions(db, []))).toBe(0);
    await withLandlordDb((db) => upsertPushSubscription(db, sub(a, 4)));
    expect(
      await withLandlordDb((db) => deletePushSubscriptionByEndpoint(db, a, sub(a, 4).endpoint)),
    ).toBe(true);
  });

  it("prefs default to on, patch only what is named", async () => {
    expect(await withLandlordDb((db) => getPushPrefs(db, a))).toEqual({ approvals: true, runs: true });
    expect(await withLandlordDb((db) => setPushPrefs(db, a, { runs: false }))).toEqual({
      approvals: true,
      runs: false,
    });
    expect(await withLandlordDb((db) => setPushPrefs(db, a, { approvals: false }))).toEqual({
      approvals: false,
      runs: false,
    });
    expect(await withLandlordDb((db) => getPushPrefs(db, b))).toEqual({ approvals: true, runs: true });
  });

  it("without a handle, a call borrows its own connection", async () => {
    const row = await upsertPushSubscription(undefined, sub(b, 7));
    expect((await listPushSubscriptions(undefined, b)).map((r) => r.id)).toContain(row.id);
    expect(row.createdAt).toBeInstanceOf(Date);
    expect(await deletePushSubscription(undefined, b, row.id)).toBe(true);
  });

  it("deleting the user deletes their devices and switches", async () => {
    const gone = `test_push_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    await withLandlordDb((db) =>
      db.insert(user).values({ id: gone, name: "Gone", email: `${gone}@test.invalid` }),
    );
    await withLandlordDb((db) => upsertPushSubscription(db, sub(gone, 1)));
    await withLandlordDb((db) => setPushPrefs(db, gone, { runs: false }));
    await withLandlordDb((db) => db.delete(user).where(eq(user.id, gone)));
    expect(await withLandlordDb((db) => listPushSubscriptions(db, gone))).toEqual([]);
    expect(await withLandlordDb((db) => getPushPrefs(db, gone))).toEqual({ approvals: true, runs: true });
  });
});
