import pg from "pg";
import type { PoolClient, PoolConfig, QueryResult, QueryResultRow } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import * as landlordSchema from "../schema/landlord.js";
import * as researchSchema from "../schema/research.js";
import * as tenantSchema from "../schema/tenant.js";
import { sqliteUniqueMatches } from "../sqlite/constraints.js";
import { requireTenant, runWithTenant, SCHEMA_NAME_RE } from "../tenant.js";
import type { TenantContext } from "../tenant.js";
import { withPort } from "./db.js";
import type { WithPort } from "./db.js";

/**
 * The process-wide pool and the helpers that pin a client to a space. Ported from
 * `dex:packages/db/src/pool.ts`. Config is injected: this package never reads env.
 */

const { Pool } = pg;

export const tenantTables = { ...tenantSchema, ...researchSchema };

/**
 * Drizzle bound to a client whose `search_path` is one space's schema, with the `Db` port mixed
 * in (transitional, see `./db.ts`). Repositories take this.
 */
export type TenantDb = WithPort<NodePgDatabase<typeof tenantTables>>;
/** Drizzle on the default `search_path` (`public`), with the `Db` port. Landlord repositories take this. */
export type LandlordDb = WithPort<NodePgDatabase<typeof landlordSchema>>;

let pool: pg.Pool | undefined;
let databaseUrl: string | undefined;

/** Minimal injected logger (pino-compatible shape). */
export interface PoolLogger {
  error(obj: Record<string, unknown>, msg: string): void;
}

export type CreatePoolOptions = Omit<PoolConfig, "connectionString"> & {
  /** Receives idle-client errors. Never receives query text or parameters. */
  logger?: PoolLogger;
};

/** A transaction left open this long (leaked by buggy code) is killed by the server. */
const IDLE_IN_TX_TIMEOUT_MS = 30_000;
const DEFAULT_CONNECTION_TIMEOUT_MS = 5_000;

/**
 * Creates the process-wide `pg` pool. Calling twice throws: `closePool()` first.
 * Defaults: `connectionTimeoutMillis` 5 s (a starved pool errors instead of hanging) and
 * `idle_in_transaction_session_timeout` 30 s on every connection.
 */
export function createPool(url: string, options: CreatePoolOptions = {}): pg.Pool {
  if (pool) throw new Error("pool already created; closePool() first");
  const { logger, ...poolOptions } = options;
  const created = new Pool({
    connectionTimeoutMillis: DEFAULT_CONNECTION_TIMEOUT_MS,
    options: `-c idle_in_transaction_session_timeout=${IDLE_IN_TX_TIMEOUT_MS}`,
    ...poolOptions,
    connectionString: url,
  });
  // Idle-client errors (server restart) must not crash the process.
  created.on("error", (err) => {
    logger?.error({ err: err.message }, "pg pool idle client error");
  });
  pool = created;
  databaseUrl = url;
  return created;
}

export function getPool(): pg.Pool {
  if (!pool) throw new Error("pool not created: call createPool(databaseUrl) at boot");
  return pool;
}

export function getDatabaseUrl(): string {
  if (!databaseUrl) throw new Error("pool not created: call createPool(databaseUrl) at boot");
  return databaseUrl;
}

/** The open pool's URL, or null when no Postgres pool is open (SQLite). */
export function currentDatabaseUrl(): string | null {
  return databaseUrl ?? null;
}

export async function closePool(): Promise<void> {
  const p = pool;
  pool = undefined;
  databaseUrl = undefined;
  if (p) await p.end();
}

const CONNECTION_ERROR_CODES = new Set(["ECONNRESET", "EPIPE", "ETIMEDOUT", "ECONNREFUSED"]);

/** True for server-reported pg errors and broken-connection errors. */
function isPgLevelError(err: unknown): boolean {
  if (err instanceof pg.DatabaseError) return true;
  if (typeof err !== "object" || err === null) return false;
  const { code, message } = err as { code?: unknown; message?: unknown };
  if (typeof code === "string" && CONNECTION_ERROR_CODES.has(code)) return true;
  return typeof message === "string" && /connection terminated|connection error/i.test(message);
}

/**
 * Acquires a client, runs `fn`, and guarantees the client leaves clean: `finally` runs one
 * simple query `ROLLBACK; RESET search_path` (ROLLBACK when idle is only a warning), so a
 * leaked open transaction can neither be inherited by the next borrower nor undo the RESET.
 * The client is destroyed when `fn` threw a pg-level error, when a client-level error fired,
 * or when the cleanup failed. A plain app error with a clean cleanup keeps the connection.
 */
async function withCleanClient<T>(
  setup: ((client: PoolClient) => Promise<void>) | undefined,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await getPool().connect();
  let destroy = false;
  const onError = (): void => void (destroy = true);
  client.on("error", onError);
  try {
    if (setup) await setup(client);
    return await fn(client);
  } catch (err) {
    if (isPgLevelError(err)) destroy = true;
    throw err;
  } finally {
    try {
      await client.query("ROLLBACK; RESET search_path");
    } catch {
      destroy = true;
    }
    client.removeListener("error", onError);
    client.release(destroy);
  }
}

function tenantSchemaOrThrow(): string {
  const { schemaName } = requireTenant();
  // Identifiers cannot be parameterized: validate before any SQL (and before acquiring).
  if (!SCHEMA_NAME_RE.test(schemaName)) {
    throw new Error(`invalid tenant schema name: ${schemaName}`);
  }
  return schemaName;
}

/**
 * Acquires a client, pins `search_path` to the active tenant schema (session level), runs
 * `fn`, then cleans up. Use `withTenantTx` for transactions; do not BEGIN here.
 */
export async function withTenantClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const schemaName = tenantSchemaOrThrow();
  return await withCleanClient(async (c) => {
    await c.query(`SET search_path TO "${schemaName}", public`);
  }, fn);
}

/**
 * Tenant transaction owned by the helper: BEGIN, `search_path` pinned with
 * `set_config(..., true)` (it cannot outlive the transaction), COMMIT. `fn` must not issue
 * its own BEGIN / COMMIT / ROLLBACK.
 */
export async function withTenantTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const schemaName = tenantSchemaOrThrow();
  return await withCleanClient(undefined, async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('search_path', $1, true)", [`"${schemaName}", public`]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  });
}

/** Tenant-scoped parameterized query. Throws TenantContextError without a context. */
export function q<R extends QueryResultRow = QueryResultRow>(
  sql: string,
  params?: unknown[],
): Promise<QueryResult<R>> {
  return withTenantClient((client) => client.query<R>(sql, params));
}

/** The tenant handle over a client the caller already pinned to a space schema. */
export const tenantDrizzle = (client: PoolClient | pg.Client): TenantDb =>
  withPort(drizzle(client, { schema: tenantTables }), client);

/** Drizzle bound to the pinned tenant client. */
export function withTenantDb<T>(fn: (db: TenantDb, client: PoolClient) => Promise<T>): Promise<T> {
  return withTenantClient((client) => fn(tenantDrizzle(client), client));
}

/** Drizzle on the pinned tenant client inside one transaction (owned here; don't call `db.transaction`). */
export function withTenantDbTx<T>(
  fn: (db: TenantDb, client: PoolClient) => Promise<T>,
): Promise<T> {
  return withTenantTx((client) => fn(tenantDrizzle(client), client));
}

/** `runWithTenant(ctx)` + `withTenantDb`: one call for code that holds a space, not a request. */
export function withSpaceDb<T>(
  ctx: TenantContext,
  fn: (db: TenantDb, client: PoolClient) => Promise<T>,
): Promise<T> {
  return runWithTenant(ctx, () => withTenantDb(fn));
}

/** `runWithTenant(ctx)` + `withTenantDbTx`. */
export function withSpaceTx<T>(
  ctx: TenantContext,
  fn: (db: TenantDb, client: PoolClient) => Promise<T>,
): Promise<T> {
  return runWithTenant(ctx, () => withTenantDbTx(fn));
}

/** Public-schema query; no tenant context. */
export function landlordQ<R extends QueryResultRow = QueryResultRow>(
  sql: string,
  params?: unknown[],
): Promise<QueryResult<R>> {
  return getPool().query<R>(sql, params);
}

/** Client on the default search_path; same clean-release guarantees as the tenant helpers. */
export function withLandlordClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return withCleanClient(undefined, fn);
}

/** Landlord transaction owned by the helper. `fn` must not issue its own BEGIN / COMMIT / ROLLBACK. */
export function withLandlordTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return withCleanClient(undefined, async (client) => {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  });
}

const landlordDrizzle = (client: PoolClient): LandlordDb =>
  withPort(drizzle(client, { schema: landlordSchema }), client);

/** Drizzle on a landlord client (public schema typed). */
export function withLandlordDb<T>(
  fn: (db: LandlordDb, client: PoolClient) => Promise<T>,
): Promise<T> {
  return withLandlordClient((client) => fn(landlordDrizzle(client), client));
}

/** Drizzle on a landlord client inside one transaction. */
export function withLandlordDbTx<T>(
  fn: (db: LandlordDb, client: PoolClient) => Promise<T>,
): Promise<T> {
  return withLandlordTx((client) => fn(landlordDrizzle(client), client));
}

/**
 * The driver's error behind `err`. drizzle-orm ≥ 0.44 wraps a failed query in a
 * `DrizzleQueryError` whose `cause` is pg's own error, so the code sits one or more levels down.
 * node:sqlite errors carry `code: "ERR_SQLITE_ERROR"` and the SQLite result code in `errcode`.
 */
function driverError(
  err: unknown,
): { code: string; errcode?: unknown; constraint?: unknown; message?: unknown } | undefined {
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && typeof cur === "object" && cur !== null; depth++) {
    const { code, cause } = cur as { code?: unknown; cause?: unknown };
    if (typeof code === "string") return cur as { code: string };
    cur = cause;
  }
  return undefined;
}

/** SQLite extended result codes for a unique violation: UNIQUE and PRIMARY KEY constraints. */
const SQLITE_UNIQUE_CODES = new Set([2067, 1555]);

/** SQLite extended result codes of the other constraint failures → their Postgres codes. */
const SQLITE_PG_CODES = new Map<number, string>([
  [2067, "23505"], // UNIQUE
  [1555, "23505"], // PRIMARY KEY
  [787, "23503"], // FOREIGN KEY
  [275, "23514"], // CHECK
  [1299, "23502"], // NOT NULL
]);

/**
 * Postgres error code of a thrown error, if any (e.g. `23505` unique violation). SQLite
 * constraint failures (unique, foreign key, check, not null) map to the same codes, so callers
 * branch once.
 */
export function pgErrorCode(err: unknown): string | undefined {
  const e = driverError(err);
  if (e?.code === "ERR_SQLITE_ERROR") return SQLITE_PG_CODES.get(Number(e.errcode));
  return e?.code;
}

/**
 * True for a unique violation; `constraint` narrows it to one index or constraint name.
 * SQLite reports columns, not names: there the name is looked up in the SQLite migrations, and
 * a `table.col` substring of the message matches too.
 */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const e = driverError(err);
  if (e?.code === "ERR_SQLITE_ERROR") {
    if (!SQLITE_UNIQUE_CODES.has(Number(e.errcode))) return false;
    if (constraint === undefined) return true;
    if (typeof e.message !== "string") return false;
    return e.message.includes(constraint) || sqliteUniqueMatches(e.message, constraint);
  }
  if (e?.code !== "23505") return false;
  if (constraint === undefined) return true;
  return e.constraint === constraint;
}
