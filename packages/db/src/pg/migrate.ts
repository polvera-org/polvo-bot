import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import { errorMessage } from "@polvo/base";

import { DbError } from "../db-error.js";
import { getDatabaseUrl } from "./pool.js";
import { SCHEMA_NAME_RE, schemaNameForSpace } from "../tenant.js";

/**
 * Migration runner, ported from `ref-a:packages/db/src/migrate.ts`. Two drizzle-kit folders:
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

/** Minimal injected logger (pino-compatible shape): receives the server's unexpected notices. */
export interface MigrateLogger {
  warn(obj: Record<string, unknown>, msg: string): void;
}

export interface MigrateOptions {
  logger?: MigrateLogger;
}

const LOCK_SQL = "SELECT pg_advisory_lock(hashtext($1))";
const UNLOCK_SQL = "SELECT pg_advisory_unlock(hashtext($1))";

/** A dedicated client (not pooled) holding an advisory lock for the duration of `fn`. */
async function withLockedClient<T>(
  url: string,
  lockKey: string,
  fn: (client: pg.Client) => Promise<T>,
  logger?: MigrateLogger,
): Promise<T> {
  const client = new Client({ connectionString: url });
  client.on("notice", (n) => {
    // CREATE ... IF NOT EXISTS notices are expected on re-runs; anything else is worth seeing.
    if (!/already exists|skipping/i.test(n.message ?? "")) {
      logger?.warn({ lock: lockKey, notice: n.message }, "postgres notice during migration");
    }
  });
  await client.connect();
  try {
    await client.query(LOCK_SQL, [lockKey]);
    try {
      return await fn(client);
    } finally {
      // ignore: a session lock; client.end() below releases it anyway
      await client.query(UNLOCK_SQL, [lockKey]).catch(() => undefined);
    }
  } finally {
    await client.end();
  }
}

/** Applies landlord migrations to `public`. Creates the `vector` and `pgcrypto` extensions. */
export async function migrateLandlord(
  url: string = getDatabaseUrl(),
  options: MigrateOptions = {},
): Promise<void> {
  await withLockedClient(
    url,
    "polvo:migrate:landlord",
    async (client) => {
      await migrate(drizzle(client), { migrationsFolder: LANDLORD_MIGRATIONS });
    },
    options.logger,
  );
}

/**
 * Creates `schemaName` if missing, applies tenant migrations into it, and makes sure the
 * `space_settings` singleton exists. Needs the landlord migrated first (the `vector` type).
 */
export async function migrateTenant(
  schemaName: string,
  url: string = getDatabaseUrl(),
  options: MigrateOptions = {},
): Promise<void> {
  if (!SCHEMA_NAME_RE.test(schemaName)) {
    throw new DbError("invalid", `invalid tenant schema name: ${schemaName}`);
  }
  await withLockedClient(
    url,
    `polvo:migrate:${schemaName}`,
    async (client) => {
      await client.query(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
      await client.query(`SET search_path TO "${schemaName}", public`);
      await migrate(drizzle(client), {
        migrationsFolder: TENANT_MIGRATIONS,
        migrationsSchema: schemaName,
      });
      await client.query("INSERT INTO space_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING");
    },
    options.logger,
  );
}

/** Provisioning: derive the schema name for a space id and migrate it. Returns the name. */
export async function createSpaceSchema(
  spaceId: string,
  url: string = getDatabaseUrl(),
): Promise<string> {
  const schemaName = schemaNameForSpace(spaceId);
  await migrateTenant(schemaName, url);
  return schemaName;
}

/** Drops a space's schema and everything in it. Irreversible. */
export async function dropSpaceSchema(
  schemaName: string,
  url: string = getDatabaseUrl(),
): Promise<void> {
  if (!SCHEMA_NAME_RE.test(schemaName)) {
    throw new DbError("invalid", `invalid tenant schema name: ${schemaName}`);
  }
  await withLockedClient(url, `polvo:migrate:${schemaName}`, async (client) => {
    await client.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
  });
}

/** Raised when one space's migration fails; names the space and keeps the cause. */
export class SpaceMigrationError extends DbError<"migration"> {
  readonly spaceId: string;
  readonly schemaName: string;
  constructor(spaceId: string, schemaName: string, cause: unknown) {
    super("migration", `tenant migration failed for space ${spaceId} (${schemaName}): ${errorMessage(cause)}`, {
      cause,
    });
    this.name = "SpaceMigrationError";
    this.spaceId = spaceId;
    this.schemaName = schemaName;
  }
}

/**
 * Every space in `spaces` (archived ones too, so a restored space is current), oldest
 * first, each under its own lock. Stops at the first failure with a {@link SpaceMigrationError}.
 */
export async function migrateAllSpaces(
  url: string = getDatabaseUrl(),
  options: MigrateOptions = {},
): Promise<number> {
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
      await migrateTenant(schema_name, url, options);
    } catch (err) {
      throw new SpaceMigrationError(id, schema_name, err);
    }
  }
  return rows.length;
}

/** The boot sequence (architecture 11.4): landlord, then every space. One command from empty. */
export async function migrateAll(
  url: string = getDatabaseUrl(),
  options: MigrateOptions = {},
): Promise<{ spaces: number }> {
  await migrateLandlord(url, options);
  const spaces = await migrateAllSpaces(url, options);
  return { spaces };
}
