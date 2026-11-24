import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import type { Db } from "../db.js";
import { render } from "../sql.js";
import type { Sql } from "../sql.js";

/**
 * node:sqlite binds every JS number as a double; an integral one goes in as an integer so it
 * matches INTEGER columns exactly (and vec0 rowids, which refuse doubles).
 */
function bind(v: unknown): SQLInputValue {
  return typeof v === "number" && Number.isSafeInteger(v) ? BigInt(v) : (v as SQLInputValue);
}

/**
 * The `Db` port over one `DatabaseSync`. Driver errors pass through unchanged. A unique violation
 * is `{ code: "ERR_SQLITE_ERROR", errcode: 2067 (UNIQUE) | 1555 (PRIMARY KEY), message:
 * "UNIQUE constraint failed: <table>.<col>[, <table>.<col>]" }`: SQLite reports the columns, not
 * the constraint name. `gate` wraps every statement: outside a transaction it
 * takes the file's mutex for that statement; inside one the caller already holds it.
 */
export function sqliteDb(conn: DatabaseSync, gate: <T>(fn: () => T) => Promise<T>): Db {
  const prep = (q: Sql) => {
    const { text, params } = render(q, "sqlite");
    return { stmt: conn.prepare(text), params: params.map(bind) };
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
    lock: () => Promise.resolve(),
  };
}
