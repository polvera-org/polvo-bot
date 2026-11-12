// Test database access for the safety suites. Same rules as @polvo/db's tests: only
// TEST_DATABASE_URL is read (never DATABASE_URL), the `polvo` database is refused, and without a
// reachable database the suites are skipped and say so (with POLVO_REQUIRE_TEST_DB=1, as in CI,
// they fail instead).
import { randomBytes, randomUUID } from "node:crypto";

import type { SpaceRef } from "@polvo/kernel";
import {
  closePool,
  createPool,
  destroySpace,
  landlordQ,
  migrateLandlord,
  provisionSpace,
  user,
  withLandlordClient,
  withLandlordDb,
} from "@polvo/db";

import { reachableOrFail, skipOrFail } from "../../../../vitest.shared.js";

export const TEST_URL = process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL;

export const SKIP_MESSAGE =
  "Postgres not reachable: set TEST_DATABASE_URL (e.g. postgres://polvo:polvo@127.0.0.1:5440/polvo_engine_safety). DB tests skipped.";

/** True when the test database answers. With `POLVO_REQUIRE_TEST_DB=1`, throws instead of `false`. */
export async function postgresReachable(): Promise<boolean> {
  if (!TEST_URL) return skipOrFail(SKIP_MESSAGE);
  const url = TEST_URL;
  const name = new URL(url).pathname.slice(1);
  if (name === "polvo")
    throw new Error(`TEST_DATABASE_URL points at "polvo", which tests must never use`);
  return reachableOrFail(async () => {
    await closePool();
    createPool(url, { max: 1, connectionTimeoutMillis: 2000 });
    try {
      await landlordQ("select 1");
    } finally {
      await closePool();
    }
  }, SKIP_MESSAGE);
}

export interface TestDb {
  space(opts?: { timezone?: string }): Promise<SpaceRef>;
  cleanup(): Promise<void>;
}

export async function openTestDb(): Promise<TestDb> {
  if (!TEST_URL) throw new Error(SKIP_MESSAGE);
  await closePool();
  createPool(TEST_URL, { max: 4 });
  await migrateLandlord();
  const spaceIds: string[] = [];
  const userIds: string[] = [];
  return {
    async space(opts = {}) {
      const userId = `test_${randomUUID()}`;
      await withLandlordDb((db) =>
        db.insert(user).values({ id: userId, name: "T", email: `${userId}@test.invalid` }),
      );
      userIds.push(userId);
      const timezone = opts.timezone ?? "UTC";
      const space = await provisionSpace({
        name: "Safety",
        slug: `safety-${randomBytes(5).toString("hex")}`,
        ownerUserId: userId,
        timezone,
      });
      spaceIds.push(space.id);
      return { id: space.id, schemaName: space.schemaName, slug: space.slug, timezone };
    },
    async cleanup() {
      for (const id of spaceIds) await destroySpace(id).catch(() => undefined);
      if (userIds.length > 0) {
        await withLandlordClient((c) =>
          c.query('delete from "user" where id = any($1)', [userIds]),
        ).catch(() => undefined);
      }
      await closePool();
    },
  };
}
