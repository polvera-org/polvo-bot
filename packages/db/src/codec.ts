import type { Dialect } from "./sql.js";

/**
 * How a value crosses the boundary between the app and one backend. Postgres keeps its native
 * types (`timestamptz`, `boolean`, `jsonb`, `text[]`); SQLite stores timestamps as fixed-width
 * ISO-8601 UTC text with milliseconds (lexical order is time order), booleans as 0/1, JSON and
 * arrays as JSON text. Repositories encode every parameter and decode every column through these.
 */
export interface Codec<T> {
  enc(v: T, d: Dialect): unknown;
  dec(v: unknown, d: Dialect): T;
}

/** `null` passes through both ways. */
export function nullable<T>(c: Codec<T>): Codec<T | null> {
  return {
    enc: (v, d) => (v === null ? null : c.enc(v, d)),
    dec: (v, d) => (v === null || v === undefined ? null : c.dec(v, d)),
  };
}

export const ts: Codec<Date> = {
  enc: (v, d) => (d === "pg" ? v : v.toISOString()),
  dec: (v) => (v instanceof Date ? v : new Date(v as string | number)),
};

export const bool: Codec<boolean> = {
  enc: (v, d) => (d === "pg" ? v : v ? 1 : 0),
  dec: (v) => v === true || v === 1 || v === 1n || v === "t",
};

/** JSON text on both: `pg` would turn a JS array into a Postgres array literal, not jsonb. */
export function json<T>(): Codec<T> {
  return {
    enc: (v) => JSON.stringify(v),
    // pg parses jsonb itself (a JSON string comes back as a JS string); only SQLite holds text.
    dec: (v, d) => (d === "sqlite" && typeof v === "string" ? (JSON.parse(v) as T) : (v as T)),
  };
}

/** `text[]` on Postgres (the driver converts), JSON text on SQLite. */
export const arr: Codec<string[]> = {
  enc: (v, d) => (d === "pg" ? v : JSON.stringify(v)),
  dec: (v) => (typeof v === "string" ? (JSON.parse(v) as string[]) : (v as string[])),
};
