import type { DbConfig } from "./config.js";
import { pgAdapter } from "./pg/adapter.js";
import { closePool, createPool, getPool } from "./pg/pool.js";
import type { CreatePoolOptions } from "./pg/pool.js";
import { useAuthDatabase } from "./auth.js";
import { useAdapter } from "./scope.js";
import { openSqlite, setActiveSqlite } from "./sqlite/adapter.js";
import type { SqliteOptions } from "./sqlite/adapter.js";

/** An open database. Opaque on purpose: queries go through the repositories. */
export interface OpenDatabase {
  readonly kind: DbConfig["kind"];
  close(): Promise<void>;
}

let current: OpenDatabase | undefined;

/** Closes the database `openDatabase` opened last, if it is still open. */
export async function closeDatabase(): Promise<void> {
  const open = current;
  current = undefined;
  await open?.close();
}

/**
 * Opens the configured backend for this process. Postgres: creates the process-wide pool.
 * SQLite: takes the directory's lockfile and opens (and migrates) the landlord file.
 */
export function openDatabase(
  cfg: DbConfig,
  options: CreatePoolOptions & SqliteOptions = {},
): OpenDatabase {
  const close = cfg.kind === "sqlite" ? openSqliteBackend(cfg.dir, options) : openPg(cfg.url, options);
  let closed = false;
  const open: OpenDatabase = {
    kind: cfg.kind,
    close: async () => {
      if (closed) return;
      closed = true;
      if (current === open) current = undefined;
      await close();
    },
  };
  current = open;
  return open;
}

function openSqliteBackend(dir: string, options: SqliteOptions): () => Promise<void> {
  const db = openSqlite(dir, { onVectorsUnavailable: options.onVectorsUnavailable });
  useAdapter(db.adapter);
  setActiveSqlite(db);
  useAuthDatabase(() => db.landlordConnection());
  return async () => {
    setActiveSqlite(undefined);
    useAuthDatabase(getPool);
    useAdapter(pgAdapter);
    await db.close();
  };
}

function openPg(url: string, options: CreatePoolOptions & SqliteOptions): () => Promise<void> {
  const { onVectorsUnavailable: _unused, ...poolOptions } = options;
  createPool(url, poolOptions);
  useAdapter(pgAdapter);
  return closePool;
}
