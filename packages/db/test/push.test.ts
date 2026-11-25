// Web Push repositories (landlord 0001): one row per browser endpoint, scoped to its user; the
// switches default to on; both go with the user.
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
} from "../src/index.js";
import { sql } from "../src/sql.js";
import {
  openTestDb,
  postgresReachable,
  SKIP_MESSAGE,
  withLandlordDb,
  insertUser,
} from "./helpers.js";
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
    const first = await upsertPushSubscription(sub(a, 1));
    const again = await upsertPushSubscription({ ...sub(a, 1), p256dh: "fresh", label: "Renamed" });
    expect(again.id).toBe(first.id);
    expect(again.p256dh).toBe("fresh");
    expect(again.label).toBe("Renamed");
    await upsertPushSubscription(sub(a, 2));
    const list = await listPushSubscriptions(a);
    expect(list.map((r) => r.label)).toEqual(["Renamed", "Device 2"]);
  });

  it("a user removes only their own devices", async () => {
    const theirs = await upsertPushSubscription(sub(b, 1));
    expect(await deletePushSubscription(a, theirs.id)).toBe(false);
    expect(await deletePushSubscription(b, theirs.id)).toBe(true);
    expect(await listPushSubscriptions(b)).toEqual([]);
  });

  it("by endpoint, gone cleanup and the sent stamp", async () => {
    const s3 = await upsertPushSubscription(sub(a, 3));
    expect(await deletePushSubscriptionByEndpoint(b, sub(a, 3).endpoint)).toBe(false);
    await markPushSent([s3.id], new Date("2026-11-10T10:00:00Z"));
    const row = (await listPushSubscriptions(a)).find((r) => r.id === s3.id);
    expect(row?.lastSentAt?.toISOString()).toBe("2026-11-10T10:00:00.000Z");
    expect(await removeGonePushSubscriptions([s3.id])).toBe(1);
    expect(await removeGonePushSubscriptions([])).toBe(0);
    await upsertPushSubscription(sub(a, 4));
    expect(await deletePushSubscriptionByEndpoint(a, sub(a, 4).endpoint)).toBe(true);
  });

  it("prefs default to on, patch only what is named", async () => {
    expect(await getPushPrefs(a)).toEqual({ approvals: true, runs: true });
    expect(await setPushPrefs(a, { runs: false })).toEqual({
      approvals: true,
      runs: false,
    });
    expect(await setPushPrefs(a, { approvals: false })).toEqual({
      approvals: false,
      runs: false,
    });
    expect(await getPushPrefs(b)).toEqual({ approvals: true, runs: true });
  });

  it("without a handle, a call borrows its own connection", async () => {
    const row = await upsertPushSubscription(sub(b, 7));
    expect((await listPushSubscriptions(b)).map((r) => r.id)).toContain(row.id);
    expect(row.createdAt).toBeInstanceOf(Date);
    expect(await deletePushSubscription(b, row.id)).toBe(true);
  });

  it("deleting the user deletes their devices and switches", async () => {
    const gone = `test_push_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    await insertUser(gone);
    await upsertPushSubscription(sub(gone, 1));
    await setPushPrefs(gone, { runs: false });
    await withLandlordDb((db) => db.run(sql`delete from "user" where id = ${gone}`));
    expect(await listPushSubscriptions(gone)).toEqual([]);
    expect(await getPushPrefs(gone)).toEqual({ approvals: true, runs: true });
  });
});
