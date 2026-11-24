import type { DbConfig } from "./config.js";
import { pgAdapter } from "./pg/adapter.js";
import { closePool, createPool } from "./pg/pool.js";
import type { CreatePoolOptions } from "./pg/pool.js";
import { useAdapter } from "./scope.js";

/** An open database. Opaque on purpose: queries go through the repositories. */
export interface OpenDatabase {
  readonly kind: DbConfig["kind"];
  close(): Promise<void>;
}

/** Opens the configured backend for this process. Postgres: creates the process-wide pool. */
export function openDatabase(cfg: DbConfig, options: CreatePoolOptions = {}): OpenDatabase {
  if (cfg.kind === "sqlite") throw new Error("POLVO_DB=sqlite: is not supported yet");
  createPool(cfg.url, options);
  useAdapter(pgAdapter);
  return { kind: "postgres", close: closePool };
}
