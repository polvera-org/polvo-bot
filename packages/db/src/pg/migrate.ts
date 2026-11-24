import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import { getDatabaseUrl } from "./pool.js";
import type { TenantDb } from "./pool.js";
import * as researchSchema from "../schema/research.js";
import * as tenantSchema from "../schema/tenant.js";
import { SCHEMA_NAME_RE, schemaNameForSpace } from "../tenant.js";

/**
 * Migration runner, ported from `dex:packages/db/src/migrate.ts`. Two drizzle-kit folders:
 * `drizzle/landlord` (applied to `public`, bookkeeping in `drizzle.__drizzle_migrations`)
 * and `drizzle/tenant` (applied inside each `space_<hex>` schema, bookkeeping in that
 * schema, so dropping a space drops its history with it).
 *
 * Every run takes a Postgres advisory lock (one for the landlord, one per space schema), so
 * two processes booting at once, or test files running in parallel, serialize instead of
 * racing on `CREATE TABLE`. All functions are idempotent.
 */

const { Client } = pg;

// Resolves from both `src/` and `dist/`.
const drizzleRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "drizzle");
export const LANDLORD_MIGRATIONS = resolve(drizzleRoot, "landlord");
export const TENANT_MIGRATIONS = resolve(drizzleRoot, "tenant");

const LOCK_SQL = "SELECT pg_advisory_lock(hashtext($1))";
const UNLOCK_SQL = "SELECT pg_advisory_unlock(hashtext($1))";

/** A dedicated client (not pooled) holding an advisory lock for the duration of `fn`. */
async function withLockedClient<T>(
  url: string,
  lockKey: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString: url });
  client.on("notice", (n) => {
    // CREATE ... IF NOT EXISTS notices are expected on re-runs; anything else is worth seeing.
    if (!/already exists|skipping/i.test(n.message ?? "")) {
      console.warn(`[migrate ${lockKey}] ${n.message}`);
    }
  });
  await client.connect();
  try {
    await client.query(LOCK_SQL, [lockKey]);
    try {
      return await fn(client);
    } finally {
      await client.query(UNLOCK_SQL, [lockKey]).catch(() => undefined);
    }
  } finally {
    await client.end();
  }
}

/** Applies landlord migrations to `public`. Creates the `vector` and `pgcrypto` extensions. */
export async function migrateLandlord(url: string = getDatabaseUrl()): Promise<void> {
  await withLockedClient(url, "polvo:migrate:landlord", async (client) => {
    await migrate(drizzle(client), { migrationsFolder: LANDLORD_MIGRATIONS });
  });
}

/** Optional work run after a space's migrations, in one transaction on the same client. */
export type TenantSeed = (db: TenantDb) => Promise<void>;

/**
 * Creates `schemaName` if missing, applies tenant migrations into it, and makes sure the
 * `space_settings` singleton exists. Needs the landlord migrated first (the `vector` type).
 *
 * `seed` runs after migration on the SAME dedicated client, inside one transaction, with
 * `search_path` pinned to the space. Callers never need a second pooled client (holding
 * one pooled client while acquiring another deadlocks the pool under load).
 */
export async function migrateTenant(
  schemaName: string,
  seed?: TenantSeed,
  url: string = getDatabaseUrl(),
): Promise<void> {
  if (!SCHEMA_NAME_RE.test(schemaName)) {
    throw new Error(`invalid tenant schema name: ${schemaName}`);
  }
  await withLockedClient(url, `polvo:migrate:${schemaName}`, async (client) => {
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
    await client.query(`SET search_path TO "${schemaName}", public`);
    await migrate(drizzle(client), {
      migrationsFolder: TENANT_MIGRATIONS,
      migrationsSchema: schemaName,
    });
    await client.query("INSERT INTO space_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING");
    if (seed) {
      await client.query("BEGIN");
      try {
        await seed(drizzle(client, { schema: { ...tenantSchema, ...researchSchema } }));
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      }
    }
  });
}

/** Provisioning: derive the schema name for a space id and migrate it. Returns the name. */
export async function createSpaceSchema(
  spaceId: string,
  seed?: TenantSeed,
  url: string = getDatabaseUrl(),
): Promise<string> {
  const schemaName = schemaNameForSpace(spaceId);
  await migrateTenant(schemaName, seed, url);
  return schemaName;
}

/** Drops a space's schema and everything in it. Irreversible. */
export async function dropSpaceSchema(
  schemaName: string,
  url: string = getDatabaseUrl(),
): Promise<void> {
  if (!SCHEMA_NAME_RE.test(schemaName)) {
    throw new Error(`invalid tenant schema name: ${schemaName}`);
  }
  await withLockedClient(url, `polvo:migrate:${schemaName}`, async (client) => {
    await client.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
  });
}

/** Raised when one space's migration fails; names the space and keeps the cause. */
export class SpaceMigrationError extends Error {
  readonly spaceId: string;
  readonly schemaName: string;
  constructor(spaceId: string, schemaName: string, cause: unknown) {
    const why = cause instanceof Error ? cause.message : String(cause);
    super(`tenant migration failed for space ${spaceId} (${schemaName}): ${why}`, { cause });
    this.name = "SpaceMigrationError";
    this.spaceId = spaceId;
    this.schemaName = schemaName;
  }
}

/**
 * Every space in `spaces` (archived ones too, so a restored space is current), oldest
 * first, each under its own lock. Stops at the first failure with a {@link SpaceMigrationError}.
 */
export async function migrateAllSpaces(url: string = getDatabaseUrl()): Promise<number> {
  const client = new Client({ connectionString: url });
  await client.connect();
  let rows: { id: string; schema_name: string }[];
  try {
    ({ rows } = await client.query<{ id: string; schema_name: string }>(
      "SELECT id, schema_name FROM spaces ORDER BY created_at, id",
    ));
  } finally {
    await client.end();
  }
  for (const { id, schema_name } of rows) {
    try {
      await migrateTenant(schema_name, undefined, url);
    } catch (err) {
      throw new SpaceMigrationError(id, schema_name, err);
    }
  }
  return rows.length;
}

/** The boot sequence (architecture 11.4): landlord, then every space. One command from empty. */
export async function migrateAll(url: string = getDatabaseUrl()): Promise<{ spaces: number }> {
  await migrateLandlord(url);
  const spaces = await migrateAllSpaces(url);
  return { spaces };
}
