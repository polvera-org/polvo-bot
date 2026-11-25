import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import pg from "pg";

import { provisionSpace, destroySpace, isUniqueViolation } from "../src/index.js";
import type { Space } from "../src/index.js";
import { bool, ts } from "../src/codec.js";
import type { Db } from "../src/db.js";
import { openDatabase } from "../src/lifecycle.js";
import { migrateLandlord } from "../src/pg/migrate.js";
import { closePool, createPool, getPool, withCleanClient } from "../src/pg/pool.js";
import type { OpenDatabase } from "../src/lifecycle.js";
import { inLandlordTx, inSpaceTx, onLandlord, onSpace } from "../src/scope.js";
import { sql } from "../src/sql.js";
import { useSpaceTemplate } from "../src/sqlite/adapter.js";
import { prepareSqliteDir } from "../src/testing.js";
import { SQLITE_TEST_DB, pgOnly, reachableOrFail, skipOrFail } from "../../../vitest.shared.js";

/**
 * Test database access. Tests run against a real Postgres named by `TEST_DATABASE_URL` only
 * (never `DATABASE_URL`, which may be a real install); without it, or when it does not
 * answer, DB suites are skipped and say so (with `POLVO_REQUIRE_TEST_DB=1`, as in CI, they
 * fail instead). Each test file shares that database: the
 * landlord is migrated under an advisory lock, every space a test creates has a random id,
 * and `cleanup()` drops what the file created. The `polvo` database is refused outright.
 */

export const BASE_URL = process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL;

/**
 * `POLVO_TEST_DB=sqlite` (vitest.shared.ts) runs the repository suites on SQLite instead: each
 * file opens a fresh data directory under the temp dir, and no server is needed. Suites that test
 * Postgres itself (its migrations, pool, schemas, pgvector) skip with `pgOnly`.
 */
export const SQLITE = SQLITE_TEST_DB;
export { pgOnly };

/** A space as these tests name it. */
export interface TenantContext {
  spaceId: string;
  schemaName: string;
}

/** A raw query on the landlord (Postgres-only tests of the database itself). */
export const landlordQ = <R extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<pg.QueryResult<R>> => getPool().query<R>(text, params);

/** A raw query on one space's schema (Postgres-only tests of the database itself). */
export const spaceQ = <R extends pg.QueryResultRow = pg.QueryResultRow>(
  ctx: TenantContext,
  text: string,
  params?: unknown[],
): Promise<pg.QueryResult<R>> =>
  withCleanClient(
    async (c) => void (await c.query(`SET search_path TO "${ctx.schemaName}", public`)),
    (c) => c.query<R>(text, params),
  );

const ref = (ctx: TenantContext) => ({ id: ctx.spaceId, schemaName: ctx.schemaName });

/** One connection on the space for `fn` (the repositories' `(db, …)` forms take it). */
export function withSpaceDb<T>(ctx: TenantContext, fn: (db: Db) => Promise<T>): Promise<T> {
  return onSpace(ref(ctx), fn);
}
/** One transaction on the space for `fn`. */
export function withSpaceTx<T>(ctx: TenantContext, fn: (db: Db) => Promise<T>): Promise<T> {
  return inSpaceTx(ref(ctx), fn);
}
/** One landlord connection for `fn`. */
export function withLandlordDb<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  return onLandlord(fn);
}

/**
 * For `rejects.toSatisfy`: the error is a violation of the named constraint. Postgres names it in
 * `err.constraint`; SQLite names a CHECK in the message and reports a unique one by its columns.
 */
export const violates =
  (name: string) =>
  (err: unknown): boolean => {
    if (isUniqueViolation(err, name)) return true;
    const e = err as { constraint?: unknown; message?: unknown };
    return SQLITE
      ? String(e?.message).endsWith(`constraint failed: ${name}`)
      : e?.constraint === name;
  };

/** A test user (owner of the spaces a test makes) on either backend. */
export async function insertUser(id: string): Promise<void> {
  await inLandlordTx((db) => {
    const now = ts.enc(new Date(), db.kind);
    return db.run(sql`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
      VALUES (${id}, 'Test', ${`${id}@test.invalid`}, ${bool.enc(false, db.kind)}, ${now}, ${now})`);
  });
}

/** The development install's own database; tests must never touch it. */
const FORBIDDEN_DATABASES = new Set(["polvo"]);

/** True when the test database answers. With `POLVO_REQUIRE_TEST_DB=1`, throws instead of `false`. */
export async function postgresReachable(): Promise<boolean> {
  if (SQLITE) return true;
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
  if (SQLITE) return openSqliteTestDb();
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
      await insertUser(userId);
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
        await onLandlord((db) =>
          db.run(sql`DELETE FROM "user" WHERE id IN ${sql.in(userIds)}`),
        ).catch(() => undefined);
      }
      await closePool();
    },
  };
}

/** `openTestDb` on SQLite: a fresh data directory, removed by `cleanup()`. */
async function openSqliteTestDb(): Promise<TestSpaces> {
  await closePool();
  let dir = mkdtempSync(join(tmpdir(), "polvo-test-"));
  await prepareSqliteDir(dir);
  let open: OpenDatabase = openDatabase({ kind: "sqlite", dir });
  return {
    async space(slug = "t") {
      const userId = `test_${randomUUID()}`;
      await insertUser(userId);
      const space = await provisionSpace({
        name: `Test ${slug}`,
        slug: `${slug}-${randomBytes(5).toString("hex")}`,
        ownerUserId: userId,
      });
      return { space, ctx: { spaceId: space.id, schemaName: space.schemaName } };
    },
    async reopen() {
      await open.close();
      open = openDatabase({ kind: "sqlite", dir });
    },
    async cleanup() {
      await open.close();
      useSpaceTemplate(undefined);
      rmSync(dir, { recursive: true, force: true });
      dir = "";
    },
  };
}
