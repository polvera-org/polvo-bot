import { randomUUID } from "node:crypto";

import { arr, bool, json, ts } from "../codec.js";
import type { Codec } from "../codec.js";
import type { Db } from "../db.js";
import { Sql, sql } from "../sql.js";
import type { Dialect } from "../sql.js";

/**
 * What every repository shares to read and write rows: new ids, the app clock, column decoders,
 * the pieces of an INSERT or UPDATE from a record of columns, and table specs (a row type mapped
 * to its columns and codecs). Values in a record of columns must already be encoded (see
 * `../codec.ts`); a table spec encodes them itself.
 */

// ── ids and the clock ───────────────────────────────────────────────────────

/** A new primary key. The app supplies ids: no database default is relied on. */
export const newId = (): string => randomUUID();

let last = 0;

/**
 * The app clock for rows: never earlier than the previous call in this process, so two rows
 * written back to back keep their order on a `created_at` sort (the column has millisecond
 * precision on SQLite, and a JS `Date` has nothing finer). Every timestamp a repository writes
 * comes from here.
 */
export function now(): Date {
  last = Math.max(Date.now(), last + 1);
  return new Date(last);
}

/** {@link now} as a parameter of `d`. */
export const stamp = (d: Dialect): unknown => ts.enc(now(), d);

// ── column decoders ─────────────────────────────────────────────────────────
// Timestamps, booleans and arrays read both backends' values without a dialect; JSON cannot (a
// jsonb string value and SQLite JSON text are both JS strings), so `parsed` takes it.

/** A row as the port returns it: column name → driver value. */
export type Raw = Record<string, unknown>;

/** Driver integer (Postgres `bigint` and aggregates come back as text) → number. */
export const num = (v: unknown): number => Number(v);
/** A nullable integer column. */
export const numN = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));
/** A text column. */
export const str = (v: unknown): string => v as string;
/** A nullable text column. */
export const strN = (v: unknown): string | null => (v as string | null | undefined) ?? null;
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
/** Driver bytes (`Buffer` on Postgres, `Uint8Array` on SQLite) → Buffer. */
export const buf = (v: unknown): Buffer => (Buffer.isBuffer(v) ? v : Buffer.from(v as Uint8Array));

/** A number on both backends, as a codec for table specs. */
export const int: Codec<number> = {
  enc: (v) => v,
  dec: (v) => Number(v),
};

// ── statement pieces from a record of columns ──────────────────────────────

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

/** `WHERE a AND b …` over the given conditions, skipping `undefined`; empty when none is left. */
export function where(...conds: (Sql | undefined | false)[]): Sql {
  const parts = conds.filter((c): c is Sql => c instanceof Sql);
  return parts.length === 0 ? sql`` : sql`WHERE ${sql.join(parts, sql` AND `)}`;
}

// ── table specs ─────────────────────────────────────────────────────────────
// A spec names, per field of the row type, its column and (when the value needs one) its codec.
// From it: decoding a `SELECT *` / `RETURNING *` row, the column and value lists of an INSERT,
// and the assignments of an UPDATE. `undefined` fields are left out (a partial patch never
// writes NULL over a field it did not name), and so are keys that are not fields of the row;
// `null` is written as is.

type Col<T> = string | readonly [column: string, codec: Codec<T>];
export type Spec<R> = { readonly [K in keyof R]-?: Col<R[K]> };

export interface Table<R> {
  /** `"name"`, for FROM / UPDATE / INSERT INTO. */
  readonly ref: Sql;
  dec(row: Record<string, unknown>, d: Dialect): R;
  /**
   * `("a", "b") VALUES ($1, $2)` for the defined fields of `values`, then one column per key of
   * `exprs` whose value is that SQL expression (a sub-select, say).
   */
  values(values: Partial<R>, d: Dialect, exprs?: Record<string, Sql>): Sql;
  /** `"a" = $1, "b" = $2` for the defined fields of `patch` (empty list when none). */
  set(patch: Partial<R>, d: Dialect): Sql[];
  /** The columns of the defined fields of `values`, for `setExcluded`. */
  columns(values: Partial<R>): string[];
  /** Every row of `q`, decoded. */
  all(db: Db, q: Sql): Promise<R[]>;
  /** The first row of `q`, decoded, or null. */
  one(db: Db, q: Sql): Promise<R | null>;
}

export function table<R>(name: string, spec: Spec<R>): Table<R> {
  const cols = Object.entries(spec as Record<string, Col<unknown>>).map(([field, c]) =>
    typeof c === "string"
      ? { field, column: c, codec: undefined }
      : { field, column: c[0], codec: c[1] },
  );
  const byField = new Map(cols.map((c) => [c.field, c]));
  const ref = sql`${sql.id(name)}`;
  const defined = (obj: Partial<R>): { column: string; codec?: Codec<unknown>; v: unknown }[] =>
    Object.entries(obj as Record<string, unknown>).flatMap(([field, v]) => {
      const c = byField.get(field);
      return !c || v === undefined ? [] : [{ column: c.column, codec: c.codec, v }];
    });
  const encoded = (obj: Partial<R>, d: Dialect): { column: Sql; value: unknown }[] =>
    defined(obj).map((c) => ({
      column: sql`${sql.id(c.column)}`,
      value: c.codec && c.v !== null ? c.codec.enc(c.v, d) : c.v,
    }));
  const dec = (row: Record<string, unknown>, d: Dialect): R => {
    const out: Record<string, unknown> = {};
    for (const c of cols) {
      const v = row[c.column];
      out[c.field] = c.codec ? c.codec.dec(v, d) : (v ?? null);
    }
    return out as R;
  };
  return {
    ref,
    dec,
    values: (values, d, exprs = {}) => {
      const pairs = [
        ...encoded(values, d),
        ...Object.entries(exprs).map(([c, e]) => ({ column: sql`${sql.id(c)}`, value: e })),
      ];
      return sql`(${sql.join(pairs.map((p) => p.column))}) VALUES ${sql.in(pairs.map((p) => p.value))}`;
    },
    set: (patch, d) => encoded(patch, d).map((p) => sql`${p.column} = ${p.value}`),
    columns: (values) => defined(values).map((c) => c.column),
    all: async (db, q) => (await db.all(q)).map((r) => dec(r, db.kind)),
    one: async (db, q) => {
      const r = await db.one(q);
      return r ? dec(r, db.kind) : null;
    },
  };
}

/** `INSERT INTO t (cols) VALUES (vals)`, without a conflict clause. */
export const insertInto = <R>(db: Db, t: Table<R>, values: Partial<R>): Sql =>
  sql`INSERT INTO ${t.ref} ${t.values(values, db.kind)}`;

/** `col = val, …` for the defined fields of `patch`. Nothing to set: a no-op on `noop`. */
export function assign<R>(db: Db, t: Table<R>, patch: Partial<R>, noop: string): Sql {
  const set = t.set(patch, db.kind);
  return set.length ? sql.join(set) : sql`${sql.id(noop)} = ${sql.id(noop)}`;
}
