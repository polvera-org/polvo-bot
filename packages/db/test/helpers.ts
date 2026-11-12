import { randomBytes, randomUUID } from "node:crypto";

import { inArray } from "drizzle-orm";
import pg from "pg";

import {
  closePool,
  createPool,
  migrateLandlord,
  provisionSpace,
  destroySpace,
  withLandlordDb,
} from "../src/index.js";
import type { Space, TenantContext } from "../src/index.js";
import { user } from "../src/schema/landlord.js";
import { reachableOrFail, skipOrFail } from "../../../vitest.shared.js";

/**
 * Test database access. Tests run against a real Postgres named by `TEST_DATABASE_URL` only
 * (never `DATABASE_URL`, which may be a real install); without it, or when it does not
 * answer, DB suites are skipped and say so (with `POLVO_REQUIRE_TEST_DB=1`, as in CI, they
 * fail instead). Each test file shares that database: the
 * landlord is migrated under an advisory lock, every space a test creates has a random id,
 * and `cleanup()` drops what the file created. The `polvo` database is refused outright.
 */

export const BASE_URL = process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL;

/** The development install's own database; tests must never touch it. */
const FORBIDDEN_DATABASES = new Set(["polvo"]);

/** True when the test database answers. With `POLVO_REQUIRE_TEST_DB=1`, throws instead of `false`. */
export async function postgresReachable(): Promise<boolean> {
  if (!BASE_URL) return skipOrFail(SKIP_MESSAGE);
  const url = BASE_URL;
  const name = new URL(url).pathname.slice(1);
  if (FORBIDDEN_DATABASES.has(name)) {
    throw new Error(`TEST_DATABASE_URL points at "${name}", which tests must never use`);
  }
  return reachableOrFail(async () => {
    const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 2000 });
    try {
      await c.connect();
      await c.query("SELECT 1");
    } finally {
      await c.end().catch(() => undefined);
    }
  }, SKIP_MESSAGE);
}

export const SKIP_MESSAGE =
  "Postgres not reachable: set TEST_DATABASE_URL (e.g. postgres://polvo:polvo@127.0.0.1:5440/polvo_db). DB tests skipped.";

/** A database URL with another database name. */
export function withDatabase(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

export async function admin<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

export interface TestSpaces {
  /** A fresh space (own owner user) with its schema migrated. */
  space(slug?: string): Promise<{ space: Space; ctx: TenantContext }>;
  /** Re-creates the pool with other options (e.g. one connection). */
  reopen(options: { max?: number }): Promise<void>;
  /** Drops every space and user this file created, then closes the pool. */
  cleanup(): Promise<void>;
}

/** Opens the pool on the test database, migrates the landlord, tracks what gets created. */
export async function openTestDb(options: { max?: number } = {}): Promise<TestSpaces> {
  const url = BASE_URL;
  if (!url) throw new Error(SKIP_MESSAGE);
  await closePool();
  createPool(url, { max: options.max ?? 4 });
  await migrateLandlord();
  const spaceIds: string[] = [];
  const userIds: string[] = [];
  return {
    async space(slug = "t") {
      const userId = `test_${randomUUID()}`;
      await withLandlordDb((db) =>
        db.insert(user).values({ id: userId, name: "Test", email: `${userId}@test.invalid` }),
      );
      userIds.push(userId);
      const space = await provisionSpace({
        name: `Test ${slug}`,
        slug: `${slug}-${randomBytes(5).toString("hex")}`,
        ownerUserId: userId,
      });
      spaceIds.push(space.id);
      return { space, ctx: { spaceId: space.id, schemaName: space.schemaName } };
    },
    async reopen(opts) {
      await closePool();
      createPool(url, { max: opts.max ?? 4 });
    },
    async cleanup() {
      for (const id of spaceIds) await destroySpace(id).catch(() => undefined);
      if (userIds.length > 0) {
        await withLandlordDb((db) => db.delete(user).where(inArray(user.id, userIds))).catch(
          () => undefined,
        );
      }
      await closePool();
    },
  };
}
