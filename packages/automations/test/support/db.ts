// Test database access, the same rules as `@polvo/db`'s own tests: only `TEST_DATABASE_URL` is
// read, the `polvo` database is refused, and every space a file creates has a random id and is
// dropped by `cleanup()`. Without a reachable Postgres the database suites skip and say so.
import { randomBytes, randomUUID } from "node:crypto";

import {
  closePool,
  createPool,
  destroySpace,
  migrateLandlord,
  provisionSpace,
  user,
  withLandlordDb,
  type TenantContext,
} from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";

import { skipOrFail } from "../../../../vitest.shared.js";

export const BASE_URL = process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL;

export const SKIP_MESSAGE =
  "Postgres not reachable: set TEST_DATABASE_URL (e.g. postgres://polvo:polvo@127.0.0.1:5440/polvo_automations). Database tests skipped.";

/** True when TEST_DATABASE_URL is set. With `POLVO_REQUIRE_TEST_DB=1`, throws instead of `false`;
 * an unreachable database then fails in `openTestDb`. */
export function databaseAvailable(): boolean {
  if (!BASE_URL) return skipOrFail(SKIP_MESSAGE);
  const name = new URL(BASE_URL).pathname.slice(1);
  if (name === "polvo")
    throw new Error('TEST_DATABASE_URL points at "polvo", which tests must never use');
  return true;
}

export interface TestDb {
  /** A fresh space with its schema migrated. */
  space(o?: { timezone?: string }): Promise<{ space: SpaceRef; ctx: TenantContext }>;
  cleanup(): Promise<void>;
}

export async function openTestDb(): Promise<TestDb> {
  if (!BASE_URL) throw new Error(SKIP_MESSAGE);
  await closePool();
  createPool(BASE_URL, { max: 8 });
  await migrateLandlord();
  const spaceIds: string[] = [];
  const userIds: string[] = [];
  return {
    async space(o = {}) {
      const userId = `test_${randomUUID()}`;
      await withLandlordDb((db) =>
        db.insert(user).values({ id: userId, name: "Test", email: `${userId}@test.invalid` }),
      );
      userIds.push(userId);
      const row = await provisionSpace({
        name: "Automations test",
        slug: `auto-${randomBytes(5).toString("hex")}`,
        ownerUserId: userId,
        timezone: o.timezone ?? "UTC",
      });
      spaceIds.push(row.id);
      return {
        space: { id: row.id, schemaName: row.schemaName, slug: row.slug, timezone: row.timezone },
        ctx: { spaceId: row.id, schemaName: row.schemaName },
      };
    },
    async cleanup() {
      for (const id of spaceIds) await destroySpace(id).catch(() => undefined);
      await closePool();
    },
  };
}
