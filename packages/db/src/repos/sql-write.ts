import { randomUUID } from "node:crypto";

import { arr, bool, json, ts } from "../codec.js";
import { isDb } from "../db.js";
import type { Db, SpaceRef } from "../db.js";
import { inSpaceTx } from "../scope.js";
import { sql } from "../sql.js";
import type { Dialect, Sql } from "../sql.js";

/**
 * Small pieces the raw-SQL repositories share: a column list and its values from a record, a
 * `SET` list, the row shape the port returns, and the public form of a multi-statement function.
 * Keys are column names (snake_case); values must already be encoded (see `../codec.ts`).
 */

/** A row as the port returns it: column name → driver value. */
export type Raw = Record<string, unknown>;

/** A new primary key. The app supplies ids: no database default is relied on. */
export const newId = (): string => randomUUID();

const present = (row: Raw): [string, unknown][] =>
  Object.entries(row).filter(([, v]) => v !== undefined);

/** `(a, b) VALUES ($1, $2)`. `undefined` values are left out, so the column default applies. */
export function insertValues(row: Raw): Sql {
  const cols = present(row);
  return sql`(${sql.join(cols.map(([c]) => sql`${sql.id(c)}`))}) VALUES (${sql.join(
    cols.map(([, v]) => sql`${v}`),
  )})`;
}

/** `(a, b) VALUES (…), (…)` for rows with the same columns. */
export function insertRows(rows: Raw[]): Sql {
  const cols = Object.keys(rows[0] ?? {});
  return sql`(${sql.join(cols.map((c) => sql`${sql.id(c)}`))}) VALUES ${sql.join(
    rows.map((r) => sql`(${sql.join(cols.map((c) => sql`${r[c] ?? null}`))})`),
  )}`;
}

/** `a = $1, b = $2`. `undefined` values are left out; `null` clears. */
export function setList(row: Raw): Sql {
  return sql.join(present(row).map(([c, v]) => sql`${sql.id(c)} = ${v}`));
}

/** `a = excluded.a, …` for an upsert that writes the named columns. */
export function setExcluded(cols: string[]): Sql {
  return sql.join(cols.map((c) => sql`${sql.id(c)} = excluded.${sql.id(c)}`));
}

/** The non-`undefined` keys of a record, for `setExcluded`. */
export const keysOf = (row: Raw): string[] => present(row).map(([c]) => c);

/** Driver integer (Postgres `bigint` and aggregates come back as text) → number. */
export const num = (v: unknown): number => Number(v);

// Column decoders. Timestamps, booleans and arrays read both backends' values without a dialect;
// JSON cannot (a jsonb string value and SQLite JSON text are both JS strings), so `parsed` takes it.
/** A timestamp column. */
export const at = (v: unknown): Date => ts.dec(v, "pg");
/** A nullable timestamp column. */
export const atN = (v: unknown): Date | null => (v === null || v === undefined ? null : at(v));
/** A boolean column. */
export const flag = (v: unknown): boolean => bool.dec(v, "pg");
/** A JSON column of `d`. */
export const parsed = <T>(v: unknown, d: Dialect): T => json<T>().dec(v, d);
/** A text-array column. */
export const list = (v: unknown): string[] => arr.dec(v, "pg");
/** A nullable text-array column. */
export const listN = (v: unknown): string[] | null =>
  v === null || v === undefined ? null : list(v);
/** A nullable text column. */
export const strN = (v: unknown): string | null => (v as string | null | undefined) ?? null;
/** A nullable integer column. */
export const numN = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));

/** Driver bytes (`Buffer` on Postgres, `Uint8Array` on SQLite) → Buffer. */
export const buf = (v: unknown): Buffer =>
  Buffer.isBuffer(v) ? v : Buffer.from(v as Uint8Array);

/**
 * The public form of a repository function that runs several statements. Given a `SpaceRef` it
 * runs in one transaction; given a handle (the shim, until s5) it joins the caller's.
 */
export function spaceTxFn<A extends unknown[], R>(
  fn: (db: Db, ...args: A) => Promise<R>,
): (target: SpaceRef | Db, ...args: A) => Promise<R> {
  return (target, ...args) =>
    isDb(target) ? fn(target, ...args) : inSpaceTx(target, (db) => fn(db, ...args));
}
