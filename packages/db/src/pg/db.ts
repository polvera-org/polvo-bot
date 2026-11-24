import type { ClientBase } from "pg";

import type { Db } from "../db.js";
import { render } from "../sql.js";
import type { Sql } from "../sql.js";

/** The `Db` port over one pinned `pg` client. */
export function pgDb(client: ClientBase): Db {
  const exec = async <R>(q: Sql): Promise<{ rows: R[]; rowCount: number | null }> => {
    const { text, params } = render(q, "pg");
    const res = await client.query(text, params);
    return { rows: res.rows as R[], rowCount: res.rowCount };
  };
  return {
    kind: "pg",
    all: async <R>(q: Sql) => (await exec<R>(q)).rows,
    one: async <R>(q: Sql) => (await exec<R>(q)).rows[0],
    run: async (q: Sql) => ({ changes: (await exec(q)).rowCount ?? 0 }),
    lock: async (key: string) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
    },
  };
}

/**
 * Transitional (removed in s5): the Drizzle handle the old helpers yield, with the `Db` port
 * mixed in and `orm` pointing at itself, so converted repositories and not-yet-converted
 * callers take the same value.
 */
export type WithPort<T> = T & Db & { readonly orm: T };

export function withPort<T extends object>(orm: T, client: ClientBase): WithPort<T> {
  return Object.assign(orm, pgDb(client), { orm });
}
