// The deletes stop the space's run user first (purge.ts, foundation review M1; re-check R5): in
// users isolation, when its processes cannot be killed, deleteSpace and deleteInstall delete
// nothing, hold no uid, and open the space again. stopRunUser alone is tested in purge.test.ts.
import { getSpace, listSpaces, updateSpace, withLandlordDb } from "@polvo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ApiDeps } from "../src/deps.js";
import { heldUids } from "../src/ops/held-uids.js";
import { deleteInstall, deleteSpace } from "../src/purge.js";
import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const UID = 61001;

describe.skipIf(!reachable)("purge: the deletes stop the run user first (users isolation)", () => {
  let w: World;
  let spaceId: string;
  const log = { warn: vi.fn(), error: vi.fn() };
  /** The world's deps in users isolation, with the space lifecycle recorded. */
  const usersDeps = () => {
    const spaces = {
      ...w.deps.spaces,
      open: vi.fn(() => Promise.resolve()),
      close: vi.fn(() => Promise.resolve()),
    };
    const deps: ApiDeps = {
      ...w.deps,
      config: { ...w.deps.config, isolation: "users" },
      workspaces: { removeDirectory: vi.fn(() => Promise.resolve()) },
      spaces,
    };
    return { deps, spaces };
  };
  const spaceRow = async () => withLandlordDb((db) => getSpace(db, spaceId));

  beforeAll(async () => {
    w = await startWorld();
    spaceId = (await w.setup()).spaceId;
    await withLandlordDb((db) => updateSpace(db, spaceId, { harnessUid: UID, harnessGid: UID }));
  });
  afterAll(async () => {
    await w?.close();
  });

  it("deleteSpace: a kill that leaves a process deletes nothing and opens the space again", async () => {
    const { deps, spaces } = usersDeps();
    const kill = vi.fn(() => Promise.resolve(false));
    const space = (await spaceRow())!;
    await expect(deleteSpace(deps, space, log, { kill })).rejects.toThrow(
      /could not be stopped, so nothing was deleted/,
    );
    expect(kill).toHaveBeenCalledWith(UID);
    expect(await spaceRow()).not.toBeNull();
    expect(await heldUids(w.dataDir)).toEqual(new Set());
    expect(spaces.open).toHaveBeenCalledWith(expect.objectContaining({ id: spaceId }));
  });

  it("deleteInstall: a kill that leaves a process deletes nothing and opens every space again", async () => {
    const { deps, spaces } = usersDeps();
    const kill = vi.fn(() => Promise.resolve(false));
    const before = await withLandlordDb((db) => listSpaces(db, { includeArchived: true }));
    await expect(deleteInstall(deps, log, { kill })).rejects.toThrow(
      /could not be stopped, so nothing was deleted/,
    );
    expect(kill).toHaveBeenCalledWith(UID);
    expect(await withLandlordDb((db) => listSpaces(db, { includeArchived: true }))).toHaveLength(
      before.length,
    );
    expect(await heldUids(w.dataDir)).toEqual(new Set());
    expect(spaces.open).toHaveBeenCalledWith(expect.objectContaining({ id: spaceId }));
  });
});
