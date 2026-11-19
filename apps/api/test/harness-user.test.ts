// A space's harness uid (ops/harness-user.ts): a pool uid that still runs a process is never
// handed to a space (foundation review M1: a daemon a deleted space's agent left behind would
// become the new space's run user), and when that cannot be told the space gets none.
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

  it("skips a pool uid that still runs a process", async () => {
    await clear();
    const busy = vi.fn((uid: number) => Promise.resolve(uid === 61001));
    await ensureHarnessUser(config(), await w.spaceRef(spaceId), { busy });
    expect(await uidOf()).toBe(61002);
    expect(busy.mock.calls.map((c) => c[0])).toEqual([61001, 61002]);
  });

  it("gives no uid when it cannot tell whether one is busy", async () => {
    await clear();
    await expect(
      ensureHarnessUser(config(), await w.spaceRef(spaceId), {
        busy: () => Promise.reject(new Error("setpriv: not found")),
      }),
    ).rejects.toThrow(/Could not check whether pool user 61001 still runs a process/);
    expect(await uidOf()).toBeNull();
  });

  it("says the pool is full when every free uid is busy", async () => {
    await clear();
    await expect(
      ensureHarnessUser(config(), await w.spaceRef(spaceId), { busy: () => Promise.resolve(true) }),
    ).rejects.toThrow(/is full/);
  });
});
