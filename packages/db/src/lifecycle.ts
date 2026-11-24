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

/**
 * Opens the configured backend for this process. Postgres: creates the process-wide pool.
 * SQLite: takes the directory's lockfile and opens (and migrates) the landlord file.
 */
export function openDatabase(
  cfg: DbConfig,
  options: CreatePoolOptions & SqliteOptions = {},
): OpenDatabase {
  if (cfg.kind === "sqlite") {
    const db = openSqlite(cfg.dir, { onVectorsUnavailable: options.onVectorsUnavailable });
    useAdapter(db.adapter);
    setActiveSqlite(db);
    useAuthDatabase(() => db.landlordConnection());
    return {
      kind: "sqlite",
      close: async () => {
        setActiveSqlite(undefined);
        useAuthDatabase(getPool);
        useAdapter(pgAdapter);
        await db.close();
      },
    };
  }
  const { onVectorsUnavailable: _unused, ...poolOptions } = options;
  createPool(cfg.url, poolOptions);
  useAdapter(pgAdapter);
  return { kind: "postgres", close: closePool };
}
