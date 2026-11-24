import type { Codec } from "../codec.js";
import type { Db } from "../db.js";
import { Sql, sql } from "../sql.js";
import type { Dialect } from "../sql.js";

/**
 * Row mapping for repositories written in raw SQL. A table spec names, per field of the row
 * type, its column and (when the value needs one) its codec. From it: decoding a `SELECT *` /
 * `RETURNING *` row, the column and value lists of an INSERT, and the assignments of an UPDATE.
 * `undefined` fields are left out (a partial patch never writes NULL over a field it did not name),
 * and so are keys that are not fields of the row.
 */

type Col<T> = string | readonly [column: string, codec: Codec<T>];
export type Spec<R> = { readonly [K in keyof R]-?: Col<R[K]> };

/** A number on both backends: Postgres returns `bigint` and `count(*)` as text. */
export const num: Codec<number> = {
  enc: (v) => v,
  dec: (v) => Number(v),
};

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
  const defined = (obj: Partial<R>, d: Dialect): { column: Sql; value: unknown }[] =>
    Object.entries(obj as Record<string, unknown>).flatMap(([field, v]) => {
      const c = byField.get(field);
      if (!c || v === undefined) return [];
      return [{ column: sql`${sql.id(c.column)}`, value: c.codec ? c.codec.enc(v, d) : v }];
    });
  const dec = (row: Record<string, unknown>, d: Dialect): R => {
    const out: Record<string, unknown> = {};
    for (const c of cols) {
      const v = row[c.column];
      out[c.field] = c.codec ? c.codec.dec(v, d) : v;
    }
    return out as R;
  };
  return {
    ref,
    dec,
    values: (values, d, exprs = {}) => {
      const pairs = [
        ...defined(values, d),
        ...Object.entries(exprs).map(([c, e]) => ({ column: sql`${sql.id(c)}`, value: e })),
      ];
      return sql`(${sql.join(pairs.map((p) => p.column))}) VALUES ${sql.in(pairs.map((p) => p.value))}`;
    },
    set: (patch, d) => defined(patch, d).map((p) => sql`${p.column} = ${p.value}`),
    all: async (db, q) => (await db.all(q)).map((r) => dec(r, db.kind)),
    one: async (db, q) => {
      const r = await db.one(q);
      return r ? dec(r, db.kind) : null;
    },
  };
}

/** `WHERE a AND b …` over the given conditions, skipping `undefined`; empty when none is left. */
export function where(...conds: (Sql | undefined | false)[]): Sql {
  const parts = conds.filter((c): c is Sql => c instanceof Sql);
  return parts.length === 0 ? sql`` : sql`WHERE ${sql.join(parts, sql` AND `)}`;
}

let last = 0;

/**
 * The app clock for rows: never earlier than the previous call in this process, so two rows
 * written back to back keep their order on a `created_at` sort (the column has millisecond
 * precision on SQLite, and a JS `Date` has nothing finer).
 */
export function now(): Date {
  last = Math.max(Date.now(), last + 1);
  return new Date(last);
}
