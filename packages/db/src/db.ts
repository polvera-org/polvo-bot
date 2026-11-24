import type { Dialect, Sql } from "./sql.js";

/**
 * The port every repository and usecase is written against. One adapter per backend
 * (`./pg/`, later `./sqlite/`) yields it, already bound to one space or to the landlord.
 * Internal to `@polvo/db`: nothing the package index exports mentions it.
 */
export interface Db {
  readonly kind: Dialect;
  all<R = Record<string, unknown>>(q: Sql): Promise<R[]>;
  one<R = Record<string, unknown>>(q: Sql): Promise<R | undefined>;
  run(q: Sql): Promise<{ changes: number }>;
  /**
   * Exclusion for the rest of the transaction. Postgres: `pg_advisory_xact_lock(hashtext(key))`.
   * SQLite: nothing to do, a transaction already holds the file's only writer.
   */
  lock(key: string): Promise<void>;
}

/** A space as the database knows it. The kernel's `SpaceRef` satisfies it. */
export interface SpaceRef {
  id: string;
  schemaName: string;
}

/** True for a `Db` handle, false for a `SpaceRef`. */
export function isDb(x: unknown): x is Db {
  return typeof x === "object" && x !== null && typeof (x as Db).all === "function";
}
