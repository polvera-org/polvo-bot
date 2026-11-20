// A space's harness uid (ops/harness-user.ts): every process of a pool uid is killed before the uid
// is handed to a space (foundation review M1: a daemon a deleted space's agent left behind would
// become the new space's run user; re-check R2: kill rather than look, as hidepid hides a
// non-dumpable process). A uid that cannot be cleared is skipped; when the kill fails, the space
// gets none.
import { getSpace, updateSpace, withLandlordDb } from "@polvo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { ensureHarnessUser } from "../src/ops/harness-user.js";
import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("ensureHarnessUser", () => {
  let w: World;
  let spaceId: string;
  const config = () => ({
    isolation: "users" as const,
    agentPool: { first: 61001, last: 61003 },
    dataDir: w.dataDir,
  });
  const uidOf = async () => (await withLandlordDb((db) => getSpace(db, spaceId)))?.harnessUid;
  const clear = () =>
    withLandlordDb((db) => updateSpace(db, spaceId, { harnessUid: null, harnessGid: null }));

  beforeAll(async () => {
    w = await startWorld();
    spaceId = (await w.setup()).spaceId;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("kills a pool uid's processes before handing it out, and skips one it cannot clear", async () => {
    await clear();
    const stop = vi.fn((uid: number) => Promise.resolve(uid !== 61001));
    await ensureHarnessUser(config(), await w.spaceRef(spaceId), { stop });
    expect(await uidOf()).toBe(61002);
    expect(stop.mock.calls.map((c) => c[0])).toEqual([61001, 61002]);
  });

  it("claims the uid before it kills (review m1): a uid is only signalled once it is this space's", async () => {
    await clear();
    const owners: (number | null | undefined)[] = [];
    const stop = vi.fn(async (uid: number) => {
      owners.push(await uidOf());
      return uid !== 61001;
    });
    await ensureHarnessUser(config(), await w.spaceRef(spaceId), { stop });
    // At each kill the space already held that uid; 61001 was given back, then 61002 kept.
    expect(stop.mock.calls.map((c) => c[0])).toEqual([61001, 61002]);
    expect(owners).toEqual([61001, 61002]);
    expect(await uidOf()).toBe(61002);
  });

  it("gives no uid when the kill fails", async () => {
    await clear();
    await expect(
      ensureHarnessUser(config(), await w.spaceRef(spaceId), {
        stop: () => Promise.reject(new Error("setpriv: not found")),
      }),
    ).rejects.toThrow(/Could not stop the processes of pool user 61001/);
    expect(await uidOf()).toBeNull();
  });

  it("says the pool is full when no free uid can be cleared", async () => {
    await clear();
    await expect(
      ensureHarnessUser(config(), await w.spaceRef(spaceId), {
        stop: () => Promise.resolve(false),
      }),
    ).rejects.toThrow(/is full/);
  });
});
