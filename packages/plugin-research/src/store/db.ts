// Database access for the stages. Everything goes through the space's own schema (`rs_*` tables
// from `@polvo/db/research`): the base repositories where they fit, plain parameterised SQL on the
// same pinned client for the pipeline's own queries (architecture 11.4). A handle is held only for
// a short block of statements, never across a network call.
import { withSpaceDb, withSpaceTx, type TenantDb } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";

export type Row = Record<string, unknown>;

/** A parameterised query on the space's pinned client. */
export type Sql = <R = Row>(text: string, params?: unknown[]) => Promise<R[]>;

export interface Db {
  /** Drizzle, for the `@polvo/db/research` repositories. */
  db: TenantDb;
  sql: Sql;
}

export interface Store {
  /** One client, pinned to the space, for the duration of `fn`. */
  run<T>(space: SpaceRef, fn: (h: Db) => Promise<T>): Promise<T>;
  /** The same inside one transaction. */
  tx<T>(space: SpaceRef, fn: (h: Db) => Promise<T>): Promise<T>;
}

type Client = { query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }> };

const handle = (db: TenantDb, client: Client): Db => ({
  db,
  sql: async <R>(text: string, params?: unknown[]) =>
    (await client.query(text, params)).rows as R[],
});

/** The default: the process-wide pool `apps/api` creates (`createPool`), pinned per space. */
export const spaceStore: Store = {
  run: (space, fn) =>
    withSpaceDb({ spaceId: space.id, schemaName: space.schemaName }, (db, client) =>
      fn(handle(db, client)),
    ),
  tx: (space, fn) =>
    withSpaceTx({ spaceId: space.id, schemaName: space.schemaName }, (db, client) =>
      fn(handle(db, client)),
    ),
};

export const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0) || 0);
export const numOrNull = (v: unknown): number | null =>
  v === null || v === undefined ? null : Number(v);

/** The database's clock. Windows over stored timestamps are measured on it, not on the app's. */
export async function dbNow(h: Db): Promise<Date> {
  const [row] = await h.sql<{ now: Date }>("select now() as now");
  return new Date(row!.now);
}
