import pg from "pg";
import type { PoolClient, PoolConfig } from "pg";

import { DbError } from "../db-error.js";
/**
 * The process-wide pool and clean client borrowing, ported from `ref-a:packages/db/src/pool.ts`.
 * `./adapter.ts` pins borrowed clients to a space. Config is injected: this package never reads
 * env.
 */

const { Pool } = pg;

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
  if (pool) throw new DbError("config", "pool already created; closePool() first");
  const { logger, ...poolOptions } = options;
  const created = new Pool({
    connectionTimeoutMillis: DEFAULT_CONNECTION_TIMEOUT_MS,
    options: `-c idle_in_transaction_session_timeout=${IDLE_IN_TX_TIMEOUT_MS}`,
    ...poolOptions,
    connectionString: url,
  });
  // Idle-client errors (server restart) must not crash the process.
  created.on("error", (err) => {
    logger?.error({ err }, "pg pool idle client error");
  });
  pool = created;
  databaseUrl = url;
  return created;
}

export function getPool(): pg.Pool {
  if (!pool) throw new DbError("config", "pool not created: call createPool(databaseUrl) at boot");
  return pool;
}

export function getDatabaseUrl(): string {
  if (!databaseUrl) throw new DbError("config", "pool not created: call createPool(databaseUrl) at boot");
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
export async function withCleanClient<T>(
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
      // ignore: a client that cannot be reset is destroyed instead of reused
      destroy = true;
    }
    client.removeListener("error", onError);
    client.release(destroy);
  }
}
