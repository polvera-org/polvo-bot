import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import type { Db } from "../db.js";
import { render } from "../sql.js";
import type { Sql } from "../sql.js";

/**
 * The `Db` port over one `DatabaseSync`. `gate` wraps every statement: outside a transaction it
 * takes the file's mutex for that statement; inside one the caller already holds it.
 */
export function sqliteDb(conn: DatabaseSync, gate: <T>(fn: () => T) => Promise<T>): Db {
  const prep = (q: Sql) => {
    const { text, params } = render(q, "sqlite");
    return { stmt: conn.prepare(text), params: params as SQLInputValue[] };
  };
  return {
    kind: "sqlite",
    all: <R>(q: Sql) =>
      gate(() => {
        const { stmt, params } = prep(q);
        return stmt.all(...params) as R[];
      }),
    one: <R>(q: Sql) =>
      gate(() => {
        const { stmt, params } = prep(q);
        return stmt.get(...params) as R | undefined;
      }),
    run: (q: Sql) =>
      gate(() => {
        const { stmt, params } = prep(q);
        return { changes: Number(stmt.run(...params).changes) };
      }),
    // A transaction holds the file's mutex and SQLite's only writer slot: nothing to add.
    lock: async () => undefined,
  };
}
